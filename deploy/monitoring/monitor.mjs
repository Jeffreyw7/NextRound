import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { connect, exportAudit, retainAudit } from './audit-export.mjs';

export async function databaseSecret(path, allowLocal = false) {
  const value = (await readFile(path, 'utf8')).trim();
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_PROTOCOL');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(allowLocal && local) && url.searchParams.get('sslmode') !== 'verify-full') throw new Error('DATABASE_TLS_REQUIRED');
  return value;
}

export function authorized(request, token) {
  const provided = Buffer.from(request.headers.authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export async function collectHealth(client) {
  try {
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '2s'; SET LOCAL lock_timeout = '1s'");
    const query = await readFile(new URL('./password-reset-metrics.sql', import.meta.url), 'utf8');
    const result = await client.query(query);
    await client.query('COMMIT');
    return Object.fromEntries(result.rows
      .filter(row => !row.metric.startsWith('audit_') || row.metric === 'audit_retention_due')
      .map(row => [`campus_recovery_${row.metric}`, Number(row.value)]));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export function metricText(metrics) {
  return Object.entries(metrics).map(([name, value]) => {
    if (!/^campus_[a-z0-9_]+$/.test(name) || !Number.isFinite(value)) throw new Error('INVALID_METRIC');
    return `# TYPE ${name} gauge\n${name} ${value}\n`;
  }).join('');
}

async function withClient(dsn, action) {
  const client = await connect(dsn);
  try { return await action(client); }
  finally { await client.end().catch(() => {}); }
}

export async function startMonitor(env = process.env) {
  const local = env.ALLOW_LOCAL_DATABASE === 'true';
  const sourceId = env.AUDIT_SOURCE_ID;
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(sourceId ?? '')) throw new Error('INVALID_SOURCE_ID');
  const token = (await readFile(env.METRICS_TOKEN_FILE, 'utf8')).trim();
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw new Error('INVALID_METRICS_TOKEN');
  const [monitorDsn, sourceDsn, sinkDsn] = await Promise.all([
    databaseSecret(env.MONITOR_DATABASE_URL_FILE, local),
    databaseSecret(env.AUDIT_SOURCE_URL_FILE, local),
    databaseSecret(env.AUDIT_SINK_URL_FILE, local),
  ]);
  const metrics = {
    campus_monitor_scrape_success: 0, campus_monitor_last_success_seconds: 0,
    campus_audit_export_success: 0, campus_audit_snapshot_completed_seconds: 0,
    campus_audit_snapshot_missing: 1, campus_audit_snapshot_expired_events: 0,
  };
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'GET' || request.url !== '/metrics') { response.writeHead(404).end(); return; }
    if (!authorized(request, token)) { response.writeHead(401).end(); return; }
    response.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    response.end(metricText(metrics));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(env.METRICS_PORT ?? 9400), env.METRICS_BIND ?? '127.0.0.1', resolve);
  });
  let stopped = false;
  let timer;
  let nextExport = 0;
  let running;
  async function tick() {
    try {
      Object.assign(metrics, await withClient(monitorDsn, collectHealth), {
        campus_monitor_scrape_success: 1, campus_monitor_last_success_seconds: Date.now() / 1000,
      });
    } catch {
      metrics.campus_monitor_scrape_success = 0;
      console.error('Private monitoring failed category=SOURCE_QUERY');
    }
    if (Date.now() >= nextExport) {
      try {
        await withClient(sinkDsn, async sink => {
          const checkpoint = (await sink.query(`SELECT EXTRACT(EPOCH FROM completed_at)::float8 AS completed,
            expired FROM audit_archive.checkpoints WHERE source_id=$1`, [sourceId])).rows[0];
          if (checkpoint) Object.assign(metrics, {
            campus_audit_snapshot_missing: 0, campus_audit_snapshot_completed_seconds: checkpoint.completed,
            campus_audit_snapshot_expired_events: Number(checkpoint.expired),
          });
          metrics.campus_audit_sink_retention_due = Number((await sink.query(`SELECT count(*) AS n
            FROM audit_archive.events WHERE occurred_at < clock_timestamp() - INTERVAL '30 days'`)).rows[0].n);
        });
        const result = await withClient(sourceDsn, source => withClient(sinkDsn, sink => exportAudit(source, sink, sourceId)));
        Object.assign(metrics, {
          campus_audit_export_success: 1, campus_audit_snapshot_missing: 0,
          campus_audit_snapshot_completed_seconds: result.completedSeconds,
          campus_audit_snapshot_scanned_events: result.scanned,
          campus_audit_snapshot_inserted_events: result.inserted,
          campus_audit_snapshot_expired_events: result.expired,
        });
      } catch {
        metrics.campus_audit_export_success = 0;
        console.error('Private audit export failed category=EXPORT_TRANSACTION');
      }
      nextExport = Date.now() + 60000;
    }
    if (!stopped) timer = setTimeout(() => { running = tick(); }, 15000);
  }
  running = tick();
  return {
    server, metrics,
    async close() {
      stopped = true;
      clearTimeout(timer);
      await running;
      await new Promise(resolve => server.close(resolve));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.includes('--retain')) {
      const dsn = await databaseSecret(process.env.AUDIT_RETENTION_URL_FILE, process.env.ALLOW_LOCAL_DATABASE === 'true');
      const removed = await withClient(dsn, retainAudit);
      console.log(`Audit retention removed=${removed}`);
    } else {
      const monitor = await startMonitor();
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => monitor.close().then(() => process.exit(0)));
    }
  } catch {
    console.error('Monitoring process failed category=CONFIGURATION_OR_DATABASE');
    process.exitCode = 1;
  }
}
