import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createSmtpServer } from 'node:net';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, writeFile, readFile, open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import path from 'node:path';

const configured = process.env.PROMETHEUS_BIN && process.env.ALERTMANAGER_BIN;
const integration = configured ? test : test.skip;
async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}
async function unusedPort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function until(action, milliseconds = 90000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await action().catch(() => false)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Alert delivery deadline elapsed');
}

integration('real Prometheus rule sends firing and resolved emails after temporary SMTP rejection', { timeout: 180000 }, async () => {
  const output = new URL('../../test-results/', import.meta.url);
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(path.join(fileURLToPath(output), 'alert-delivery-'));
  const processes = [], logs = [], receipts = [];
  let backlog = 45, rejected = false, authenticatedScrapes = 0;
  const fixture = createServer((request, response) => {
    if (request.url === '/actuator/prometheus') {
      if (request.headers.authorization !== 'Bearer synthetic-metrics-token'
          || request.headers['x-campus-origin-key'] !== 'synthetic-origin-key') { response.writeHead(403).end(); return; }
      authenticatedScrapes++;
    }
    response.setHeader('Content-Type', 'text/plain; version=0.0.4');
    if (request.url !== '/metrics' || request.headers.authorization !== 'Bearer synthetic-collector-token') {
      response.end();
      return;
    }
    response.end(`campus_recovery_intake_oldest_seconds ${backlog}\n`
      + 'campus_recovery_intake_pending 2\ncampus_recovery_eligible_link_pending 3\ncampus_recovery_notice_pending 4\n'
      + 'campus_audit_snapshot_missing 0\ncampus_audit_export_success 1\ncampus_audit_snapshot_scanned_events 17\n'
      + 'campus_audit_snapshot_expired_events 0\ncampus_audit_sink_retention_due 0\n');
  });
  const recipient = 'on-call@example.invalid';
  const receiver = createSmtpServer(socket => {
    let inMessage = false;
    let subject;
    let envelopeTo;
    socket.write('220 localhost ESMTP\r\n');
    createInterface({ input: socket, crlfDelay: Infinity }).on('line', line => {
      if (inMessage) {
        if (line.startsWith('Subject: ')) subject = line.slice(9);
        if (line !== '.') return;
        inMessage = false;
        receipts.push({ subject, envelopeTo });
      } else if (line.startsWith('RCPT TO:')) {
        envelopeTo = line.slice(8).trim();
        if (!rejected) {
          rejected = true;
          socket.write('451 temporary failure\r\n');
          return;
        }
      } else if (line === 'DATA') {
        inMessage = true;
        socket.write('354 end with dot\r\n');
        return;
      } else if (line === 'QUIT') {
        socket.end('221 bye\r\n');
        return;
      }
      socket.write('250 OK\r\n');
    });
  });
  async function run(binary, args) {
    const log = await open(path.join(directory, `${path.basename(binary)}.log`), 'w');
    logs.push(log);
    const process = spawn(binary, args, { cwd: directory, windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
    processes.push(process);
    process.on('error', () => {});
  }
  try {
    const fixturePort = await listen(fixture), receiverPort = await listen(receiver);
    const prometheusPort = await unusedPort(), alertmanagerPort = await unusedPort();
    await mkdir(path.join(directory, 'secrets'));
    await writeFile(path.join(directory, 'secrets/on-call.tmpl'), `{{ define "campus.on-call" }}${recipient}{{ end }}`);
    await writeFile(path.join(directory, 'secrets/app-metrics-token'), 'synthetic-metrics-token');
    await writeFile(path.join(directory, 'secrets/collector-metrics-token'), 'synthetic-collector-token');
    await writeFile(path.join(directory, 'secrets/app-origin-key'), 'synthetic-origin-key');
    const shipped = await readFile(new URL('./alertmanager.yml', import.meta.url), 'utf8');
    assert.match(shipped, /require_tls: true/);
    assert.match(shipped, /auth_password_file: secrets\/mailtrap-smtp-password/);
    const alertmanager = shipped
      .replace('live.smtp.mailtrap.io:2525', `127.0.0.1:${receiverPort}`)
      .replace('require_tls: true', 'require_tls: false')
      .replace(/^ +auth_(username|password_file):.*$/gm, '')
      .replace('group_wait: 10s', 'group_wait: 1s').replace('group_interval: 1m', 'group_interval: 1s');
    await writeFile(path.join(directory, 'alertmanager.yml'), alertmanager);
    await writeFile(path.join(directory, 'alerts.yml'), await readFile(new URL('./alerts.yml', import.meta.url)));
    const prometheus = (await readFile(new URL('./prometheus.yml', import.meta.url), 'utf8'))
      .replace('scrape_interval: 15s', 'scrape_interval: 1s').replace('evaluation_interval: 15s', 'evaluation_interval: 1s')
      .replaceAll('127.0.0.1:9093', `127.0.0.1:${alertmanagerPort}`)
      .replaceAll(/127\.0\.0\.1:(8080|9400|9401)/g, `127.0.0.1:${fixturePort}`);
    await writeFile(path.join(directory, 'prometheus.yml'), prometheus);
    await run(process.env.ALERTMANAGER_BIN, ['--config.file=alertmanager.yml', '--storage.path=alert-state',
      `--web.listen-address=127.0.0.1:${alertmanagerPort}`, '--cluster.listen-address=']);
    await run(process.env.PROMETHEUS_BIN, ['--config.file=prometheus.yml', '--storage.tsdb.path=prom-state',
      `--web.listen-address=127.0.0.1:${prometheusPort}`, '--storage.tsdb.retention.time=1h']);
    const observed = status => receipts.some(receipt => receipt.envelopeTo === `<${recipient}>`
      && receipt.subject === `[${status}] CampusRecoveryBacklog (staging)`);
    await until(async () => observed('firing'));
    assert.equal(rejected, true);
    assert.ok(authenticatedScrapes > 0, 'The shipped scrape configuration must send both metrics and origin credentials');
    const dashboard = JSON.parse(await readFile(new URL('./grafana/dashboards/recovery.json', import.meta.url), 'utf8'));
    for (const [panelId, expected] of [
      [1, { campus_recovery_intake_pending: 2, campus_recovery_eligible_link_pending: 3, campus_recovery_notice_pending: 4 }],
      [10, { campus_audit_snapshot_missing: 0, campus_audit_export_success: 1, campus_audit_snapshot_scanned_events: 17,
        campus_audit_snapshot_expired_events: 0, campus_audit_sink_retention_due: 0 }],
    ]) {
      const results = [];
      for (const target of dashboard.panels.find(panel => panel.id === panelId).targets) {
        const result = await fetch(`http://127.0.0.1:${prometheusPort}/api/v1/query?query=${encodeURIComponent(target.expr)}`).then(r => r.json());
        assert.equal(result.status, 'success');
        results.push(...result.data.result);
      }
      assert.deepEqual(Object.fromEntries(results.map(result => [result.metric.__name__, Number(result.value[1])])), expected);
    }
    backlog = 0;
    await until(async () => observed('resolved'));
    const failed = await fetch(`http://127.0.0.1:${alertmanagerPort}/metrics`).then(r => r.text());
    const deliveryMetrics = failed.split('\n').filter(line => line.startsWith('alertmanager_notification'));
    await writeFile(path.join(directory, 'delivery-metrics.txt'), deliveryMetrics.join('\n'));
    assert.ok(deliveryMetrics.some(line => /^alertmanager_notification_requests_failed_total\{integration="email"\} [1-9]/.test(line)),
      'A failed email attempt must increment the request-failure counter');
    await writeFile(path.join(directory, 'receipts.json'), JSON.stringify(receipts, null, 2));
    console.log(`Local firing/recovery evidence: ${directory}`);
  } finally {
    for (const process of processes) {
      const ended = new Promise(resolve => process.once('exit', resolve));
      if (process.exitCode === null) { process.kill(); await ended; }
    }
    await Promise.all(logs.map(log => log.close()));
    await Promise.all([fixture, receiver].map(server => new Promise(resolve => server.close(resolve))));
  }
});
