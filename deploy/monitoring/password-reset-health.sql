-- Private PostgreSQL operator report; never expose through public /api/health.
-- Run with an operator/monitor identity that can SELECT the referenced tables:
-- psql -X -v ON_ERROR_STOP=1 -f deploy/monitoring/password-reset-health.sql
-- Optional: -v audit_exported_through='2026-10-29T12:00:00Z'
-- Supply that timestamp ONLY after a durable restricted sink confirms every event
-- through that instant, including timestamp ties. Export at least once, deduplicate
-- by event id, and persist the sink checkpoint. This report is NOT an exporter.
-- Missing checkpoint is an explicit release gap, never a zero-lag success.
-- Poll privately every 15s; metric names are fixed and no identity/payload is output.
-- Alert: intake >30s, eligible link >120s, any deadline-near/failed notice,
-- crypto failure or expired work; page on missing control/checkpoint or health pause.
-- Pick an export-lag budget well below the independent 30-day retention deadline.
-- Request latency/5xx, permits, DB timeouts and worker/cleanup heartbeats require
-- separate application/edge instrumentation; table state cannot prove those healthy.
\if :{?audit_exported_through}
\else
\set audit_exported_through ''
\endif
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '2s';
SET LOCAL lock_timeout = '1s';
SELECT set_config('campus.audit_exported_through', :'audit_exported_through', true);
\ir password-reset-metrics.sql
COMMIT;
