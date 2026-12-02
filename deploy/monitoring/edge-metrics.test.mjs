import assert from 'node:assert/strict';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { edgeMetrics, jsonStream, startEdgeMetrics } from './edge-metrics.mjs';

const event = overrides => ({
  event: 'campus.metrics', route: 'preview', duration_seconds: 0.25, status: 201,
  active_permits: 0, capacity_rejected: 0, timed_out: 0, failed: 0, ...overrides,
});

test('incrementally parses multiline Wrangler envelopes, escapes, Unicode and consecutive documents', () => {
  const received = [];
  const parser = jsonStream(value => received.push(value));
  const envelope = {
    event: { request: { url: 'https://private.test/secret?token=private', headers: { cookie: 'private' } } },
    logs: [{ message: ['unrelated { "value": "café 🍀" }', JSON.stringify(event())] }],
  };
  const input = Buffer.from(`Wrangler startup text {ignored}\n${JSON.stringify(envelope, null, 2)}\n${JSON.stringify(event({ route: 'api' }))}\n`);
  for (let index = 0; index < input.length; index++) parser.push(input.subarray(index, index + 1));
  parser.end();
  assert.deepEqual(received, [envelope, event({ route: 'api' })]);
  assert.equal(parser.bufferedBytes, 0);
});

test('ignores noise and malformed complete records and discards unfinished input at EOF', () => {
  const received = [];
  const parser = jsonStream(value => received.push(value));
  parser.push('private log line {"event":"campus.metrics"}\n{not-json}\nnull\n');
  parser.push(JSON.stringify(event()) + '\n{"unfinished":"private');
  parser.end();
  assert.deepEqual(received, [event()]);
  assert.equal(parser.bufferedBytes, 0);
  assert.throws(() => parser.push('{}'), /INPUT_CLOSED/);
});

test('bounds malformed JSON bytes, releases its buffer and refuses further input', () => {
  const parser = jsonStream(() => assert.fail('Incomplete JSON must not be consumed'), 128);
  parser.push('{"private":"' + 'a'.repeat(116));
  assert.equal(parser.bufferedBytes, 128);
  assert.throws(() => parser.push('é'), /INPUT_LIMIT/);
  assert.equal(parser.bufferedBytes, 0);
  assert.throws(() => parser.push(JSON.stringify(event())), /INPUT_CLOSED/);
  parser.end();
  assert.throws(() => jsonStream(() => {}, 0), /INVALID_INPUT_LIMIT/);
});

test('aggregates fixed-label counters and cumulative histogram buckets without retaining provider metadata', () => {
  const metrics = edgeMetrics(() => 123_000);
  const parser = jsonStream(metrics.consume);
  parser.push(JSON.stringify({
    event: { request: { url: 'https://private.test/private-path?token=private-token', headers: { cookie: 'private-cookie' } } },
    scriptName: 'private-worker', exceptions: [{ message: 'private-exception' }],
    logs: [{ message: [JSON.stringify(event()), 'private-message', { event: 'campus.metrics' }] }],
  }, null, 2));
  metrics.consume(event({ duration_seconds: 0.5, status: 204 }));
  metrics.consume(event({ route: 'confirmation', status: 503, capacity_rejected: 1, failed: 1, active_permits: 4 }));
  metrics.consume(event({ route: 'reset', status: 408, timed_out: 1, duration_seconds: 30 }));
  metrics.consume(event({ route: 'api', status: 0, failed: 1 }));
  metrics.setConnected(true);
  const output = metrics.render();
  assert.match(output, /campus_edge_requests_total\{route="preview",status_class="2xx"\} 2\n/);
  assert.match(output, /campus_edge_request_duration_seconds_bucket\{route="preview",status_class="2xx",le="0.1"\} 0\n/);
  assert.match(output, /campus_edge_request_duration_seconds_bucket\{route="preview",status_class="2xx",le="0.25"\} 1\n/);
  assert.match(output, /campus_edge_request_duration_seconds_bucket\{route="preview",status_class="2xx",le="0.5"\} 2\n/);
  assert.match(output, /campus_edge_request_duration_seconds_bucket\{route="preview",status_class="2xx",le="\+Inf"\} 2\n/);
  assert.match(output, /campus_edge_request_duration_seconds_sum\{route="preview",status_class="2xx"\} 0.75\n/);
  assert.match(output, /campus_edge_request_duration_seconds_count\{route="preview",status_class="2xx"\} 2\n/);
  assert.match(output, /campus_edge_capacity_rejections_total\{route="confirmation",status_class="5xx"\} 1\n/);
  assert.match(output, /campus_edge_timeouts_total\{route="reset",status_class="4xx"\} 1\n/);
  assert.match(output, /campus_edge_failures_total\{route="api",status_class="exception"\} 1\n/);
  assert.match(output, /campus_edge_last_event_timestamp_seconds 123\n/);
  assert.match(output, /campus_edge_stdin_connected 1\n/);
  assert.match(output, /not global occupancy/);
  assert.doesNotMatch(output, /private|https?:|cookie|scriptName|eventTimestamp|originId|correlation/);
});

test('invalid fields, non-string log messages and unrecognized nested records cannot create metric labels', () => {
  const metrics = edgeMetrics(() => 123_000);
  const before = metrics.render();
  for (const value of [
    null, 'private', {}, event({ route: '/private-account' }), event({ duration_seconds: -1 }),
    event({ duration_seconds: Infinity }), event({ duration_seconds: '0.1' }), event({ status: 700 }),
    event({ status: 200.5 }), event({ active_permits: 5 }), event({ capacity_rejected: 2 }),
    event({ failed: true }), event({ timed_out: '1' }), event({ private: 'secret' }),
    { logs: [{ message: [event()] }] }, { other: event() }, { logs: [{ message: JSON.stringify(event()) }] },
  ]) metrics.consume(value);
  assert.equal(metrics.render(), before);
});

test('loopback HTTP exposes only GET /metrics and observes EOF without printing incoming secrets', async t => {
  const info = t.mock.method(console, 'info', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const input = new PassThrough();
  const exporter = await startEdgeMetrics({ input, port: 0, now: () => 456_000 });
  t.after(() => exporter.close());
  assert.equal(exporter.server.address().address, '127.0.0.1');
  const url = `http://127.0.0.1:${exporter.server.address().port}`;
  for (const [path, method] of [['/', 'GET'], ['/metrics?secret=private', 'GET'], ['/metrics', 'POST'], ['/metrics', 'HEAD']]) {
    assert.equal((await fetch(url + path, { method })).status, 404);
  }
  input.write(JSON.stringify({ logs: [{ message: ['private-secret', JSON.stringify(event({ active_permits: 3 }))] }] }, null, 2));
  const response = await fetch(url + '/metrics');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-type'), /^text\/plain; version=0\.0\.4/);
  const body = await response.text();
  assert.match(body, /campus_edge_active_permits 3\n/);
  assert.match(body, /campus_edge_last_event_timestamp_seconds 456\n/);
  assert.match(body, /campus_edge_stdin_connected 1\n/);
  input.end();
  await setImmediate();
  assert.match(await (await fetch(url + '/metrics')).text(), /campus_edge_stdin_connected 0\n/);
  assert.equal(info.mock.callCount(), 0);
  assert.equal(error.mock.callCount(), 0);
});

test('oversized malformed streams and input errors disconnect without echoing content', async t => {
  const error = t.mock.method(console, 'error', () => {});
  const input = new PassThrough();
  const exporter = await startEdgeMetrics({ input, port: 0, maxBytes: 32 });
  t.after(() => exporter.close());
  input.write('{"private":"' + 'secret'.repeat(100));
  const url = `http://127.0.0.1:${exporter.server.address().port}/metrics`;
  assert.match(await (await fetch(url)).text(), /campus_edge_stdin_connected 0\n/);
  input.emit('error', new Error('private-input-error'));
  assert.match(await (await fetch(url)).text(), /campus_edge_stdin_connected 0\n/);
  assert.equal(error.mock.callCount(), 0);
});
