# Private recovery monitoring and audit export

JEF-18 covers local monitoring during a demo or test session. Jeffrey Wang owns the local checks. Nothing runs after the test exits. Hosted monitoring remains a separate release check.

## Run locally

Use Node 22.18 or later and installed PostgreSQL, Prometheus and Alertmanager binaries. From the repository root in PowerShell, with the binaries on PATH, run

```powershell
$env:PG_TEST_BIN = Split-Path (Get-Command initdb.exe -ErrorAction Stop).Source
$env:PROMETHEUS_BIN = (Get-Command prometheus.exe -ErrorAction Stop).Source
$env:ALERTMANAGER_BIN = (Get-Command alertmanager.exe -ErrorAction Stop).Source
npm.cmd ci --prefix deploy/monitoring --ignore-scripts
promtool test rules deploy/monitoring/alerts.test.yml
npm.cmd test --prefix deploy/monitoring
```

Expect zero failures and zero skips. The tests use temporary PostgreSQL databases, simulated application and edge traffic, and a local mail receiver. They leave the app's H2 file alone. Check the printed evidence folder for `receipts.json` with both firing and resolved messages. No Mailtrap account or cloud service is needed. Receipts and logs stay under ignored `test-results/` until the operator removes them. Local test data is synthetic.

The remaining sections describe the individual services and optional staging setup.

## Ownership and access

Jeffrey Wang owns staging operations, monitoring, mail, database administration, retention, incident response, and support. Use his Mailtrap signup Gmail address for staging email alerts. JEF-17 verified delivery to that inbox and confirmed receipt through the human support link in `HELP_DESTINATION`. Render Free hosts the application and sleeps after 15 idle minutes. The project still needs a host for continuous monitoring and an independent escalation contact. [NextRound staging decisions](https://linear.app/jeffreywang/document/06-decisions-risks-and-resource-index-df156e3277e4) · [JEF-17 delivery evidence](https://linear.app/jeffreywang/issue/JEF-17/verify-external-verification-and-recovery-email-delivery)

| Identity or component | Access |
| --- | --- |
| `campus_monitor` | Source metadata-column SELECT used by the health query; eligibility joins require email metadata, but only aggregate numbers leave the collector. No audit pseudonyms, credentials, encrypted payloads, control writes or DDL. |
| `campus_audit_reader` | SELECT on the six audit columns only. No account, token or outbox access. |
| `campus_audit_writer` | SELECT/INSERT on sink events; SELECT/INSERT/UPDATE on sink checkpoints. No event UPDATE/DELETE or DDL. |
| `campus_audit_retention` | Sink event DELETE plus SELECT of source ID, event ID and original timestamp. No audit subject reads. |
| Web application | Existing runtime grants. No collector, sink or retention credentials. |
| Prometheus | Application and collector metrics bearer tokens. No database credentials. |
| Grafana viewers | Private authenticated dashboard access. No anonymous sharing; keep administration separate from viewers. |

Create these four database roles once as `LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, with independent random passwords supplied through the provider's secret controls or interactive `psql \password`. Do not put passwords in shell history or SQL files. Grant CONNECT only to the relevant database and revoke public schema creation/default public grants before applying the scripts. These roles must not own a database/schema/table or have memberships. Use a separate sink database and schema-owning administrator. As source schema owner, run `deploy/monitoring/source-grants.sql`; as sink owner, run `deploy/monitoring/audit-sink.sql` once. Reapply source grants after migrations that touch the referenced tables, then repeat the denial checks. The sink schema is independently provisioned and is not an application Flyway migration.

## Start the collectors

Use Node >=22.18. Run `npm ci --prefix deploy/monitoring --ignore-scripts` from the repository root. Store secrets outside Git with owner-only filesystem access. `deploy/monitoring/secrets/` is ignored. Every URL file contains one PostgreSQL URL; percent-encode credentials. Non-loopback URLs must specify `sslmode=verify-full`; add a trusted `sslrootcert` when the provider requires it. The test-only `ALLOW_LOCAL_DATABASE=true` permits unencrypted **loopback** connections, never remote cleartext.

Set the following environment variables for `node deploy/monitoring/monitor.mjs`:

| Variable | Value |
| --- | --- |
| `AUDIT_SOURCE_ID` | Stable operator-assigned lowercase identifier, e.g. `staging-primary-v1`. Never share it between unrelated sources. |
| `MONITOR_DATABASE_URL_FILE` | Source URL using `campus_monitor`. |
| `AUDIT_SOURCE_URL_FILE` | Source URL using `campus_audit_reader`. |
| `AUDIT_SINK_URL_FILE` | Separate sink URL using `campus_audit_writer`. |
| `METRICS_TOKEN_FILE` | Random 32-byte base64url bearer token (43 characters), distinct from application token. |
| `METRICS_BIND`, `METRICS_PORT` | Defaults `127.0.0.1`, `9400`. Keep the listener private. |

Supervise and restart the process on the selected host. Source health is polled every 15 seconds after the previous tick completes; a full export runs every 60 seconds after its previous completion. An export has a 60-second work deadline, bounded connection/statement waits, and no overlapping local runs. Slow scans make the health freshness alert fire. `/metrics` reads memory only, requires its own bearer token, rejects mutations, and emits no audit records. SQL/export failures produce fixed categories without exception/connection text. Freshness recovers only after a successful poll; durable checkpoint state is reread from the sink on restart.

Set `MONITORING_TOKEN` on the application to a separate random 32-byte base64url token. Only `GET /actuator/prometheus` is enabled. Missing configuration returns 404; missing/wrong credentials return 401; normal signed-in sessions grant no access. Other actuator routes/methods return 404. No scrape performs a database query. Keep access inside a private network or verified HTTPS; never forward the bearer token to an untrusted host. The existing staging Worker forwards Authorization, and its origin key requirement remains in force. Hosted endpoint access must be rechecked after deployment.

From `deploy/staging-ingress`, feed the authenticated, unsampled staging tail to the edge collector:

```sh
wrangler tail --format json | node ../monitoring/edge-metrics.mjs
```

The collector accepts multiline provider envelopes and extracts only strict `campus.metrics` records. It binds exclusively to loopback port 9401. It discards all other content without logging or persisting it, bounds a JSON frame to 1 MiB, and reports a disconnected stream on EOF/error/oversize. Supervise the entire pipeline. A connected stream does not establish complete delivery: Wrangler tails may disconnect or be sampled under load. Record the deployed provider's retention/sampling and an end-to-end canary before relying on hosted edge SLOs; an idle stream has no proof of freshness. Use a durable provider log delivery integration for production-equivalent coverage. Do not persist the raw tail, which can contain request metadata outside our metric records.

## Dashboards and alerts

The checked-in Prometheus config assumes all components run on one private host: application 8080, collector 9400, edge collector 9401, Alertmanager 9093. Adjust only the selected private targets; remote application scrapes require `scheme: https` and certificate verification. From `deploy/monitoring`, create these owner-only files:

- `secrets/app-metrics-token` and `secrets/collector-metrics-token` with their respective bearer tokens.
- `secrets/app-origin-key` with the application's `STAGING_ORIGIN_KEY` for direct scrapes. For local applications where that gate is disabled, put the literal `local-origin-gate-disabled` in this file; the application ignores the header. For a hosted scrape through the trusted Worker, set the app job's target to the canonical Worker hostname with `scheme: https` and remove this `http_headers` block: the Worker supplies the origin credential itself. Do not disclose the origin key to unrelated proxies.
- `secrets/on-call.tmpl` with one line, `{{ define "campus.on-call" }}OPERATOR_ADDRESS{{ end }}`. Replace `OPERATOR_ADDRESS` with the exact Mailtrap signup address. The demo sender accepts only that address.
- `secrets/mailtrap-smtp-password` with a current Mailtrap live SMTP credential for `hello@demomailtrap.co`. Alertmanager connects to `live.smtp.mailtrap.io:2525` using STARTTLS. The application uses separate sandbox SMTP settings.

Start the verified binaries from that directory, under a service supervisor:

```sh
promtool check config prometheus.yml
promtool test rules alerts.test.yml
amtool check-config alertmanager.yml
prometheus --config.file=prometheus.yml --web.listen-address=127.0.0.1:9090 --storage.tsdb.path=state/prometheus --storage.tsdb.retention.time=15d
alertmanager --config.file=alertmanager.yml --web.listen-address=127.0.0.1:9093 --cluster.listen-address= --storage.path=state/alertmanager --data.retention=120h
```

Prometheus and Alertmanager have private loopback listeners; do not expose their unauthenticated administrative APIs publicly. Access via an authenticated tunnel or authenticated private proxy. Configure Grafana using `deploy/monitoring/grafana/grafana.ini`, provision its datasource/dashboard files, and mount the dashboard JSON at `/etc/grafana/dashboards`. Set the administrator secret externally. The provisioning URLs assume the same network namespace; change loopback addresses deliberately when containers are used. The JSON can also be imported against datasource UID `campus-prometheus`. As a Viewer, open the recovery dashboard and query its Prometheus datasource. Verify that anonymous access returns 401 and the Viewer gets 403 when attempting to create a dashboard in the folder or read administrator settings.

The dashboard covers recovery/mail backlog and age; application/edge p95 latency and errors; active/rejected permits; JDBC, pool, upload and edge timeouts; worker health; audit snapshot age/expiry; monitoring availability; and alert delivery. Initial latency/error thresholds are investigation budgets, not established production SLOs. Tune only after JEF-19's representative load evidence. Disabled recovery alone does not alert. Retained terminal failures keep alerting until the incident is acknowledged and the retention policy clears them.

JDBC metrics include Spring-translated query timeouts/cancellations and PostgreSQL `55P03` lock-unavailable failures (including lock timeouts and NOWAIT). They do not count JPA-only exceptions or transaction deadlines before a SQL exception. Hikari pool acquisition timeouts are separate. Edge latency ends at response headers; edge active permits describe the last observed isolate after release, not global concurrency. Labels contain only fixed route/status classes, worker/pool names and framework route templates, never account, email, address, URL query or audit identifiers.

## Durable checkpoint contract

`exportAudit(source,sink,sourceId)` opens a fresh repeatable-read read-only source snapshot on every run. A server cursor scans all retained audit rows ordered by `(occurred_at,id)`, including timestamp ties. The cursor is never a cross-run lower bound. A transaction that commits after that snapshot is copied by a later scan while its row remains retained. The sink deduplicates `(source_id,id)` and rejects any nonidentical duplicate; its unique completion key also prevents inconsistent duplicates.

All newly copied rows and the completed-snapshot checkpoint commit in one sink transaction. Source failure, deadline, collision, permission error, or checkpoint failure rolls back the batch. A lost commit acknowledgement is resolved by replay. A transaction advisory lock serializes export and sink retention. The exporter requires sink `fsync=on` and sets `synchronous_commit=on`. PostgreSQL restart tests establish local persistence, not a managed provider's failover/backup durability; JEF-21 must provide that evidence.

`source_snapshot_started_at`/`source_snapshot` identify the scanned visibility snapshot; `completed_at` is the sink's completion time. Neither is an event-time completeness frontier. `campus_audit_snapshot_completed_seconds` drives the five-minute freshness alert. **Never pass it as `audit_exported_through` to the legacy manual SQL report.** That optional report parameter still requires independent proof of all events through its timestamp. The automated collector deliberately omits the legacy frontier/missing/unexported metrics and publishes snapshot-specific metrics instead.

No polling exporter can recover a row already deleted before observation. Independent 30-day source retention is preserved; a transaction that commits with an already-expired event timestamp may be deleted before any scan. The exporter counts expired-on-arrival rows without copying their payloads, and alerts. A successful snapshot does not assert historical completeness. Lossless capture across retention gaps requires a separately approved CDC or retention-acknowledgement design. After restore/failover, keep recovery closed, reconcile source identity/checkpoints against backup evidence, and assign a new source ID if continuity cannot be established.

## Retention

| Data | Policy and operator action |
| --- | --- |
| Source audit | Existing separate retention role purges by original `occurred_at` after 30 days; see [Password Reset](PASSWORD-RESET.md#retention-rollback-and-restore). |
| Sink audit | At most the same 30-day event-age policy, never extended on replay. Run `AUDIT_RETENTION_URL_FILE=<restricted-retention-url-file> node deploy/monitoring/monitor.mjs --retain` every minute; each invocation deletes at most 1,000 rows and uses the export lock. Scale cadence if the due gauge stays nonzero. |
| Checkpoints | One overwritten row per source, containing snapshot metadata/counts only. Remove obsolete source checkpoints during reviewed source retirement. |
| Metrics | Prometheus 15 days. No raw request/audit payload labels. |
| Alertmanager state | 120 hours of notification/silence state. JEF-17 recorded three days of Mailtrap sending logs. Record the operator inbox retention policy before hosted activation. |
| Edge collector | Memory only; no raw tail retention. Restart resets counters. |
| Audit backups/WAL | Storage provider must purge/expire backups and archived WAL within the approved audit policy. Row DELETE alone is not proof of physical media or backup erasure. Record encryption, access, backup retention and restore/failover evidence before activation. |

## Incident response

Jeffrey checks private monitoring/receiver health first, then source backlog and worker/permit/timeout panels. Keep recovery disabled or operator-paused when audit export or recovery safety alerts fire. Do not bypass admission, widen roles, delete application databases, or disable retention to clear an alert. Repair credentials/network/capacity, rerun the complete export, and verify checkpoint freshness and recovered notifications. Investigate expired-on-arrival events as a potential historical gap, even after the freshness alert resolves. If notification delivery fails, use the separately recorded escalation channel; the failing channel cannot alert about its own total outage.

## Hosted release checks

Before enabling hosted recovery, record the deployed revision and image/config digests, private dashboard URL and viewer-role denial receipts, real receiver firing/recovery receipts, application/SQL permission denials, source/sink identity and backup policy, exporter restart/replay/late-commit evidence, retention job evidence, unsampled edge feed/canary evidence, and Jeffrey's acceptance. Record hosted provider limitations separately from local checks. [Readiness record](PASSWORD-RESET-READINESS.md)
