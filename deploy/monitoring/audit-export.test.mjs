import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile, open } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { connect, exportAudit, retainAudit, LOCK } from './audit-export.mjs';
import { collectHealth, startMonitor } from './monitor.mjs';

const binaries = process.env.PG_TEST_BIN;
const integration = binaries ? test : test.skip;
let directory, port, started, admin, source, sink, writer, reader, monitor, retention;
const password = 'isolated-jef18-test-password';
const clients = [];
const dsn = (database, role = 'test_admin') => `postgresql://${role}:${password}@127.0.0.1:${port}/${database}`;
async function client(database, role) { const c = await connect(dsn(database, role)); clients.push(c); return c; }
async function sqlFile(relative) { return (await readFile(new URL(relative, import.meta.url), 'utf8')).replace(/^\\.*$/gm, ''); }
async function command(name, args) {
  const log = await open(path.join(directory, `${name}-${randomUUID()}.log`), 'w');
  try {
    const process = spawn(path.join(binaries, name + (globalThis.process.platform === 'win32' ? '.exe' : '')), args,
      { stdio: ['ignore', log.fd, log.fd], windowsHide: true });
    const result = await new Promise((resolve, reject) => {
      process.once('error', reject);
      process.once('exit', resolve);
    });
    assert.equal(result, 0, `${name} failed; isolated test logs: ${directory}`);
  } finally { await log.close(); }
}

before(async () => {
  if (!binaries) return;
  const output = new URL('../../test-results/', import.meta.url);
  await mkdir(output, { recursive: true });
  directory = await mkdtemp(path.join(fileURLToPath(output), 'campus-monitoring-'));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  await writeFile(path.join(directory, 'password.txt'), password, { mode: 0o600 });
  await command('initdb', ['-D', path.join(directory, 'data'), '-U', 'test_admin', '--auth=scram-sha-256',
    `--pwfile=${path.join(directory, 'password.txt')}`, '--encoding=UTF8', '--locale=C']);
  await command('pg_ctl', ['-D', path.join(directory, 'data'), '-l', path.join(directory, 'server.log'),
    '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start']);
  started = true;
  admin = await client('postgres');
  await admin.query('CREATE DATABASE source');
  await admin.query('CREATE DATABASE sink');
  for (const role of ['campus_monitor','campus_audit_reader','campus_audit_writer','campus_audit_retention']) {
    await admin.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
  }
  source = await client('source');
  const migrationDirectory = new URL('../../backend/src/main/resources/db/migration/', import.meta.url);
  const migrations = (await readdir(migrationDirectory)).filter(name => /^V\d+__.*\.sql$/.test(name)).sort((a, b) =>
    Number(a.match(/^V(\d+)/)[1]) - Number(b.match(/^V(\d+)/)[1]));
  for (const migration of migrations) await source.query(await readFile(new URL(migration, migrationDirectory), 'utf8'));
  await source.query('REVOKE ALL ON SCHEMA public FROM PUBLIC; REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC');
  await source.query(await sqlFile('./source-grants.sql'));
  sink = await client('sink');
  await sink.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
  await sink.query(await sqlFile('./audit-sink.sql'));
  reader = await client('source', 'campus_audit_reader');
  monitor = await client('source', 'campus_monitor');
  writer = await client('sink', 'campus_audit_writer');
  retention = await client('sink', 'campus_audit_retention');
}, { timeout: 60000 });

after(async () => {
  await Promise.allSettled(clients.map(c => c.end()));
  if (started) await command('pg_ctl', ['-D', path.join(directory, 'data'), '-m', 'fast', '-w', 'stop']);
});

async function event(connection, occurredAt, id = randomUUID()) {
  const completion = randomUUID();
  await connection.query(`INSERT INTO public.auth_security_events VALUES($1,$2,'PASSWORD_RESET_COMPLETED',$3,'test-key:opaque',$4)`,
    [id, completion, occurredAt, randomUUID()]);
  return id;
}

integration('complete snapshots handle tied pages, late commit, replay, rollback and durable restart', async () => {
  const tied = (await source.query("SELECT (clock_timestamp() - interval '1 hour')::text AS time")).rows[0].time;
  const late = await client('source');
  await late.query('BEGIN');
  const lateId = await event(late, tied);
  for (let i = 0; i < 5; i++) await event(source, tied);
  let result = await exportAudit(reader, writer, 'test-source', { batchSize: 2 });
  assert.equal(result.scanned, 5);
  assert.equal(result.inserted, 5);
  assert.equal((await sink.query('SELECT count(*)::int AS n FROM audit_archive.events')).rows[0].n, 5);
  await late.query('COMMIT');
  result = await exportAudit(reader, writer, 'test-source', { batchSize: 2 });
  assert.equal(result.scanned, 6);
  assert.equal(result.inserted, 1);
  assert.equal((await sink.query('SELECT count(*)::int AS n FROM audit_archive.events WHERE id=$1', [lateId])).rows[0].n, 1);
  result = await exportAudit(reader, writer, 'test-source');
  assert.equal(result.inserted, 0);
  const checkpoint = (await sink.query('SELECT completed_at::text FROM audit_archive.checkpoints')).rows[0].completed_at;
  const newId = await event(source, tied);
  await sink.query('REVOKE UPDATE ON audit_archive.checkpoints FROM campus_audit_writer');
  await assert.rejects(exportAudit(reader, writer, 'test-source'), error => error.code === '42501');
  await sink.query('GRANT UPDATE ON audit_archive.checkpoints TO campus_audit_writer');
  assert.equal((await sink.query('SELECT count(*)::int AS n FROM audit_archive.events WHERE id=$1', [newId])).rows[0].n, 0);
  assert.equal((await sink.query('SELECT completed_at::text FROM audit_archive.checkpoints')).rows[0].completed_at, checkpoint);
  assert.equal((await exportAudit(reader, writer, 'test-source')).inserted, 1);
  await Promise.all(clients.map(c => c.end()));
  clients.length = 0;
  await command('pg_ctl', ['-D', path.join(directory, 'data'), '-m', 'fast', '-w', 'restart']);
  source = await client('source'); sink = await client('sink');
  reader = await client('source', 'campus_audit_reader'); writer = await client('sink', 'campus_audit_writer');
  monitor = await client('source', 'campus_monitor'); retention = await client('sink', 'campus_audit_retention');
  assert.equal((await exportAudit(reader, writer, 'test-source')).inserted, 0);
  assert.equal((await sink.query('SELECT count(*)::int AS n FROM audit_archive.events')).rows[0].n, 7);
});

integration('collisions, concurrent exporters and deadlines do not advance a checkpoint', async () => {
  const id = (await source.query('SELECT id FROM auth_security_events LIMIT 1')).rows[0].id;
  const before = (await sink.query('SELECT completed_at::text FROM audit_archive.checkpoints')).rows[0].completed_at;
  await sink.query("UPDATE audit_archive.events SET account_subject='changed' WHERE id=$1", [id]);
  await assert.rejects(exportAudit(reader, writer, 'test-source'), /AUDIT_ID_COLLISION/);
  await sink.query("UPDATE audit_archive.events SET account_subject='test-key:opaque' WHERE id=$1", [id]);
  await sink.query('BEGIN'); await sink.query(LOCK);
  await assert.rejects(exportAudit(reader, writer, 'test-source'), /EXPORT_BUSY/);
  await sink.query('ROLLBACK');
  await assert.rejects(exportAudit(reader, writer, 'test-source', { deadlineMs: 0 }), /EXPORT_DEADLINE/);
  assert.equal((await sink.query('SELECT completed_at::text FROM audit_archive.checkpoints')).rows[0].completed_at, before);
});

integration('lost commit acknowledgement replays safely and a source read failure rolls back sink rows', async () => {
  const time = (await source.query('SELECT clock_timestamp()::text AS time')).rows[0].time;
  const id = await event(source, time);
  const lostAcknowledgement = {
    async query(sql, values) {
      const result = await writer.query(sql, values);
      if (sql === 'COMMIT') throw new Error('COMMIT_ACK_LOST');
      return result;
    },
  };
  await assert.rejects(exportAudit(reader, lostAcknowledgement, 'test-source'), /COMMIT_ACK_LOST/);
  assert.equal((await exportAudit(reader, writer, 'test-source')).inserted, 0);
  const timestamps = (await sink.query('SELECT occurred_at::text AS time FROM audit_archive.events WHERE id=$1', [id])).rows[0];
  assert.equal(new Date(timestamps.time).getTime(), new Date(time).getTime());
  const sourceTime = (await source.query('SELECT occurred_at::text AS time FROM auth_security_events WHERE id=$1', [id])).rows[0].time;
  assert.equal(timestamps.time, sourceTime);
  const failedId = await event(source, time);
  let fetches = 0;
  const failingSource = {
    async query(sql, values) {
      if (sql.startsWith('FETCH') && ++fetches === 2) throw new Error('SOURCE_LOST');
      return reader.query(sql, values);
    },
  };
  await assert.rejects(exportAudit(failingSource, writer, 'test-source', { batchSize: 100 }), /SOURCE_LOST/);
  assert.equal((await sink.query('SELECT count(*)::int AS n FROM audit_archive.events WHERE id=$1', [failedId])).rows[0].n, 0);
});

integration('retention uses event age, never reintroduces expired payloads, and records empty snapshots', async () => {
  const old = (await source.query("SELECT (clock_timestamp()-interval '31 days')::text AS time")).rows[0].time;
  const id = await event(source, old);
  let result = await exportAudit(reader, writer, 'test-source');
  assert.equal(result.expired, 1);
  assert.equal((await sink.query('SELECT count(*)::int AS n FROM audit_archive.events WHERE id=$1', [id])).rows[0].n, 0);
  await sink.query('UPDATE audit_archive.events SET occurred_at=$1 WHERE id=(SELECT id FROM audit_archive.events LIMIT 1)', [old]);
  assert.equal(await retainAudit(retention), 1);
  await source.query('TRUNCATE auth_security_events');
  result = await exportAudit(reader, writer, 'empty-source');
  assert.equal(result.scanned, 0);
  assert.ok(result.completedSeconds > 0);
});

integration('actual monitor report and exporter roles deny secrets and mutation', async () => {
  await source.query('GRANT SELECT(password_hash) ON campus_users TO campus_monitor');
  await source.query(await sqlFile('./source-grants.sql'));
  const metrics = await collectHealth(monitor);
  assert.equal(metrics.campus_recovery_control_row_missing, 0);
  assert.equal(metrics.campus_recovery_intake_pending, 0);
  assert.ok(!Object.keys(metrics).some(name => name.includes('audit_unexported')));
  for (const query of ['SELECT payload FROM password_reset_requests','SELECT password_hash FROM campus_users',
    'SELECT account_subject FROM auth_security_events','UPDATE password_reset_control SET enabled=true']) {
    await assert.rejects(monitor.query(query), error => error.code === '42501');
  }
  for (const query of ['SELECT email FROM campus_users','DELETE FROM auth_security_events','CREATE TABLE public.forbidden(id int)']) {
    await assert.rejects(reader.query(query), error => error.code === '42501');
  }
  for (const query of ['DELETE FROM audit_archive.events','UPDATE audit_archive.events SET account_subject=\'bad\'',
    'CREATE TABLE audit_archive.forbidden(id int)']) {
    await assert.rejects(writer.query(query), error => error.code === '42501');
  }
  await assert.rejects(retention.query('SELECT account_subject FROM audit_archive.events'), error => error.code === '42501');
});

integration('private HTTP metrics reject missing/wrong credentials and never expose audit payloads', async () => {
  const token = 'a'.repeat(43);
  const secrets = {};
  for (const [key, value] of Object.entries({ METRICS_TOKEN_FILE: token,
    MONITOR_DATABASE_URL_FILE: dsn('source','campus_monitor'), AUDIT_SOURCE_URL_FILE: dsn('source','campus_audit_reader'),
    AUDIT_SINK_URL_FILE: dsn('sink','campus_audit_writer') })) {
    secrets[key] = path.join(directory, key);
    await writeFile(secrets[key], value, { mode: 0o600 });
  }
  const process = await startMonitor({ ...secrets, ALLOW_LOCAL_DATABASE: 'true', AUDIT_SOURCE_ID: 'test-source', METRICS_PORT: '0' });
  const url = `http://127.0.0.1:${process.server.address().port}/metrics`;
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer wrong' } })).status, 401);
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await response.text(), /test-key|opaque|postgresql|account_subject|password/i);
    assert.equal((await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status, 404);
  } finally { await process.close(); }
});
