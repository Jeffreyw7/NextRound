import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';

const site = 'https://campus.example.test';
const env = { ORIGIN_KEY: 'fixture-for-the-in-memory-origin-test' };
const preview = '/api/application-imports/preview';
const commit = '/api/application-imports/fixture/commit';

function receipts(log) {
  return log.mock.calls.map(call => call.arguments[0]).filter(value => value.event === 'campus.ingress');
}

function metrics(log) {
  return log.mock.calls.map(call => call.arguments[0]).filter(value => typeof value === 'string').map(JSON.parse);
}

test('forwards browser multipart bytes and server-owned forwarding headers to the fixed origin', async t => {
  const data = new FormData();
  data.set('file', new Blob(['company,role\r\nExample,Intern\r\n']), 'example.csv');
  const request = new Request(site + preview, { method: 'POST', body: data, headers: {
    'cf-connecting-ip': '192.0.2.1', 'x-forwarded-host': 'fixture.invalid',
    'x-campus-origin-key': 'fixture', 'x-csrf-token': 'fixture-csrf',
  } });
  const original = new Uint8Array(await request.clone().arrayBuffer());
  const log = t.mock.method(console, 'info', () => {});
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://campus-internship-tracker-staging.onrender.com');
    assert.equal(url.pathname, preview);
    assert.equal(init.headers.get('x-forwarded-host'), 'campus.example.test');
    assert.equal(init.headers.get('x-forwarded-for'), '192.0.2.1');
    assert.equal(init.headers.get('x-forwarded-proto'), 'https');
    assert.equal(init.headers.get('x-campus-origin-key'), env.ORIGIN_KEY);
    assert.equal(init.headers.get('x-csrf-token'), 'fixture-csrf');
    assert.equal(init.headers.get('content-type'), request.headers.get('content-type'));
    assert.deepEqual(init.body, original);
    assert.equal(init.redirect, 'manual');
    return new Response(null, { status: 201, headers: { 'rndr-id': 'abc12345-1234-1234' } });
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 201);
  const receipt = log.mock.calls[0].arguments[0];
  assert.equal(receipt.id, response.headers.get('x-campus-ingress-id'));
  assert.equal(receipt.originId, 'abc12345-1234-1234');
});

test('the edge rejects a body over each route cap before contacting the origin', async t => {
  const origin = t.mock.method(globalThis, 'fetch');
  const log = t.mock.method(console, 'info', () => {});
  for (const [path, bytes] of [[preview, 3 * 1024 * 1024], [commit, 4096], ['/api/auth/password-reset/request', 4096]]) {
    const response = await worker.fetch(new Request(site + path, {
      method: 'POST', body: new Uint8Array(bytes + 1),
    }), env);
    assert.equal(response.status, 413);
    assert.equal(receipts(log).at(-1).originAttempted, false);
    assert.equal(receipts(log).at(-1).activeAfterRelease, 0);
    assert.equal(metrics(log).at(-1).status, 413);
  }
  assert.equal(origin.mock.callCount(), 0);
});

test('each import deadline expires from admission and releases capacity for the next upload', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const origin = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const log = t.mock.method(console, 'info', () => {});
  for (const path of [preview, commit]) {
    let source;
    const body = new ReadableStream({ start(controller) { source = controller; } });
    const request = new Request(site + path, { method: 'POST', body, duplex: 'half' });
    const pending = worker.fetch(request, env);
    t.mock.timers.tick(29_000);
    if (path === commit) source.enqueue(new Uint8Array([1]));
    await Promise.resolve();
    t.mock.timers.tick(1000);
    const releaseDelay = path === commit ? 1 : 0;
    t.mock.timers.tick(releaseDelay);
    assert.equal((await pending).status, 408);
    const expired = receipts(log).at(-1);
    assert.equal(expired.expiredAt - expired.started, 30_000);
    assert.equal(expired.released - expired.expiredAt, releaseDelay);
    assert.equal(expired.originAttempted, false);
    assert.equal(expired.activeAfterRelease, 0);
    assert.equal(metrics(log).at(-1).timed_out, 1);
    assert.equal(metrics(log).at(-1).status, 408);
    assert.equal(metrics(log).at(-1).duration_seconds, (30_000 + releaseDelay) / 1000);
    assert.equal(metrics(log).at(-1).active_permits, 0);
    assert.equal((await worker.fetch(new Request(site + path, { method: 'POST', body: '{}' }), env)).status, 201);
    assert.equal(receipts(log).at(-1).admitted, expired.released);
  }
  assert.equal(origin.mock.callCount(), 2);
});

test('every request emits only fixed route labels and aggregate metric fields', async t => {
  const log = t.mock.method(console, 'info', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));
  const cases = [
    ['/api/auth/password-reset/secret-token?password=secret-password', 'reset'],
    [preview + '?email=private@example.test', 'preview'],
    ['/api/application-imports/private-correlation-id/commit', 'confirmation'],
    ['/api/private-account-id?token=private-token', 'api'],
    ['/private-document?token=private-token', 'other'],
  ];
  for (const [path, route] of cases) {
    const response = await worker.fetch(new Request(site + path, { headers: {
      cookie: 'private-cookie', authorization: 'private-auth', 'cf-connecting-ip': '192.0.2.1',
    } }), env);
    assert.equal(response.status, 204);
    assert.deepEqual(Object.keys(metrics(log).at(-1)).sort(), [
      'active_permits', 'capacity_rejected', 'duration_seconds', 'event', 'failed', 'route', 'status', 'timed_out',
    ]);
    assert.deepEqual(metrics(log).at(-1), {
      event: 'campus.metrics', route, duration_seconds: metrics(log).at(-1).duration_seconds,
      status: 204, active_permits: 0, capacity_rejected: 0, timed_out: 0, failed: 0,
    });
    assert.ok(Number.isFinite(metrics(log).at(-1).duration_seconds));
    assert.ok(metrics(log).at(-1).duration_seconds >= 0);
  }
  assert.equal(metrics(log).length, cases.length);
  assert.equal(receipts(log).length, 0);
  assert.doesNotMatch(JSON.stringify(metrics(log)), /secret|private|192\.0\.2\.1|example\.test|https?:|\?/);
});

test('redirects, invalid paths and missing configuration remain observable without admission', async t => {
  const log = t.mock.method(console, 'info', () => {});
  const origin = t.mock.method(globalThis, 'fetch');
  for (const [url, options, configuration, status, route] of [
    ['http://campus.example.test/api/auth/password-reset/request', {}, env, 301, 'reset'],
    [site + preview, { method: 'POST' }, {}, 503, 'preview'],
    [site + '/api/%ZZ', { method: 'POST' }, env, 400, 'other'],
  ]) {
    assert.equal((await worker.fetch(new Request(url, options), configuration)).status, status);
    assert.equal(metrics(log).at(-1).status, status);
    assert.equal(metrics(log).at(-1).route, route);
    assert.equal(metrics(log).at(-1).failed, Number(status >= 500));
    assert.equal(metrics(log).at(-1).capacity_rejected, 0);
  }
  assert.equal(metrics(log).length, 3);
  assert.equal(receipts(log).length, 0);
  assert.equal(origin.mock.callCount(), 0);
});

test('capacity rejection records occupied permits and subsequent completion records release', async t => {
  const log = t.mock.method(console, 'info', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const sources = [];
  const pending = Array.from({ length: 4 }, () => worker.fetch(new Request(site + preview, {
    method: 'POST', duplex: 'half', body: new ReadableStream({ start(source) { sources.push(source); } }),
  }), env));
  try {
    assert.equal((await worker.fetch(new Request(site + commit, { method: 'POST', body: '{}' }), env)).status, 503);
    assert.deepEqual(metrics(log).at(-1), {
      event: 'campus.metrics', route: 'confirmation', duration_seconds: metrics(log).at(-1).duration_seconds,
      status: 503, active_permits: 4, capacity_rejected: 1, timed_out: 0, failed: 1,
    });
  } finally {
    for (const source of sources) source.close();
    for (const response of await Promise.all(pending)) assert.equal(response.status, 201);
  }
  assert.equal(metrics(log).length, 5);
  assert.equal(metrics(log).at(-1).active_permits, 0);
});

test('upstream failures are counted while preserving response and exception behavior', async t => {
  const log = t.mock.method(console, 'info', () => {});
  const origin = t.mock.method(globalThis, 'fetch', async () => new Response('unavailable', { status: 504 }));
  const response = await worker.fetch(new Request(site + '/api/health'), env);
  assert.equal(response.status, 504);
  assert.equal(await response.text(), 'unavailable');
  assert.equal(metrics(log).at(-1).failed, 1);
  assert.equal(metrics(log).at(-1).timed_out, 1);
  const failure = new Error('private-upstream-token');
  origin.mock.mockImplementation(async () => { throw failure; });
  await assert.rejects(worker.fetch(new Request(site + '/api/health'), env), error => error === failure);
  assert.equal(metrics(log).at(-1).status, 0);
  assert.equal(metrics(log).at(-1).failed, 1);
  assert.equal((await worker.fetch(new Request(site + preview, { method: 'POST', body: '{}' }), env)).status, 502);
  assert.equal(metrics(log).at(-1).status, 502);
  assert.equal(metrics(log).at(-1).failed, 1);
  assert.equal(metrics(log).at(-1).active_permits, 0);
  assert.equal(metrics(log).length, 3);
  assert.doesNotMatch(JSON.stringify(metrics(log)), /private-upstream-token/);
});
