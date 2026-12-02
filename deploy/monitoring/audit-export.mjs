import pg from 'pg';

export const LOCK = 'SELECT pg_try_advisory_xact_lock(18018, 1) AS acquired';
const COLUMNS = 'id, completion_id, event_type, occurred_at::text, account_subject, correlation_id';

export async function connect(connectionString) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000, query_timeout: 6000 });
  await client.connect();
  client.on('error', () => {});
  return client;
}

export async function exportAudit(source, sink, sourceId, { batchSize = 256, deadlineMs = 60000 } = {}) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(sourceId)) throw new Error('INVALID_SOURCE_ID');
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) throw new Error('INVALID_BATCH_SIZE');
  const deadline = Date.now() + deadlineMs;
  let scanned = 0, inserted = 0, expired = 0;
  try {
    await sink.query('BEGIN');
    await sink.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '1s'; SET LOCAL synchronous_commit = on");
    const durability = await sink.query('SHOW fsync');
    if (durability.rows[0].fsync !== 'on') throw new Error('SINK_NOT_DURABLE');
    if (!(await sink.query(LOCK)).rows[0].acquired) throw new Error('EXPORT_BUSY');
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await source.query("SET LOCAL statement_timeout = '2s'; SET LOCAL lock_timeout = '1s'; SET LOCAL idle_in_transaction_session_timeout = '65s'");
    const snapshot = (await source.query('SELECT clock_timestamp()::text AS started, pg_current_snapshot()::text AS snapshot')).rows[0];
    await source.query(`DECLARE audit_rows NO SCROLL CURSOR FOR SELECT ${COLUMNS} FROM public.auth_security_events ORDER BY occurred_at, id`);
    while (true) {
      if (Date.now() >= deadline) throw new Error('EXPORT_DEADLINE');
      const batch = await source.query(`FETCH FORWARD ${batchSize} FROM audit_rows`);
      if (!batch.rows.length) break;
      for (const event of batch.rows) {
        if (Date.now() >= deadline) throw new Error('EXPORT_DEADLINE');
        scanned++;
        const values = [sourceId, event.id, event.completion_id, event.event_type, event.occurred_at,
          event.account_subject, event.correlation_id];
        const result = await sink.query(`
          INSERT INTO audit_archive.events(source_id,id,completion_id,event_type,occurred_at,account_subject,correlation_id)
          SELECT $1,$2,$3,$4,$5,$6,$7 WHERE $5::timestamptz >= clock_timestamp() - INTERVAL '30 days'
          ON CONFLICT (source_id,id) DO NOTHING RETURNING id`, values);
        if (result.rowCount) { inserted++; continue; }
        const match = (await sink.query(`
          SELECT EXISTS(SELECT 1 FROM audit_archive.events WHERE source_id=$1 AND id=$2
            AND completion_id=$3 AND event_type=$4 AND occurred_at=$5
            AND account_subject=$6 AND correlation_id=$7) AS identical,
            $5::timestamptz < clock_timestamp() - INTERVAL '30 days' AS expired`, values)).rows[0];
        if (match.expired) expired++;
        else if (!match.identical) throw new Error('AUDIT_ID_COLLISION');
      }
    }
    await source.query('COMMIT');
    const result = await sink.query(`
      INSERT INTO audit_archive.checkpoints(source_id,source_snapshot_started_at,source_snapshot,completed_at,scanned,inserted,expired,protocol)
      VALUES ($1,$2,$3,clock_timestamp(),$4,$5,$6,1)
      ON CONFLICT (source_id) DO UPDATE SET source_snapshot_started_at=EXCLUDED.source_snapshot_started_at,
        source_snapshot=EXCLUDED.source_snapshot,completed_at=EXCLUDED.completed_at,scanned=EXCLUDED.scanned,
        inserted=EXCLUDED.inserted,expired=EXCLUDED.expired,protocol=EXCLUDED.protocol
      RETURNING EXTRACT(EPOCH FROM completed_at)::float8 AS completed_seconds`,
      [sourceId, snapshot.started, snapshot.snapshot, scanned, inserted, expired]);
    if (Date.now() >= deadline) throw new Error('EXPORT_DEADLINE');
    await sink.query('COMMIT');
    return { scanned, inserted, expired, completedSeconds: result.rows[0].completed_seconds };
  } catch (error) {
    await Promise.allSettled([source.query('ROLLBACK'), sink.query('ROLLBACK')]);
    throw error;
  }
}

export async function retainAudit(sink) {
  try {
    await sink.query('BEGIN');
    await sink.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '1s'");
    if (!(await sink.query(LOCK)).rows[0].acquired) throw new Error('EXPORT_BUSY');
    const result = await sink.query(`DELETE FROM audit_archive.events WHERE (source_id,id) IN
      (SELECT source_id,id FROM audit_archive.events WHERE occurred_at < clock_timestamp() - INTERVAL '30 days'
       ORDER BY occurred_at LIMIT 1000)`);
    await sink.query('COMMIT');
    return result.rowCount;
  } catch (error) {
    await sink.query('ROLLBACK').catch(() => {});
    throw error;
  }
}
