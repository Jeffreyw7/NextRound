# Password Reset release evidence

**Public activation remains on hold.** JEF-14 selected a Render Free service for staging. Public registration and password recovery are disabled there.

## Staging ingress review

On November 21, 2026, staging revision `b607664f507fb094abd0f041b42ca1aa6d55c2aa` passed the HTTPS redirect, TLS 1.3, one-year HSTS, session cookie and API cache checks. HSTS was present on `/` and `/api/auth/csrf` (200) and anonymous `/api/auth/me` (401). The deployment identified Tomcat on port 10000. Render's routing policy excludes direct public access to that listener. [Image build](https://github.com/Jeffreyw7/Internship-Tracker-Demo/actions/runs/44983048409) · [Render port routing](https://render.com/docs/web-services#port-binding)

On November 22, 2026, the project owner waived the six-second public password-reset cutoff for JEF-16. In the earlier hosted check, the client finished sending at 7.21 seconds and received HTTP 400 from application validation at 7.26 seconds. The reset filter still limits body size and read time. CSV preview and confirmation retain their 30-second absolute upload deadline, five-second blocked-read allowance and proxy byte limits. [Reset filter](../backend/src/main/java/com/campus/tracker/auth/reset/ResetInputFilter.java) · [Import contract](API.md#csv-imports)

The November 22 anonymous GET check negotiated TLS 1.3 and observed HSTS on the same 200, 200 and 401 responses. Both API responses carried `Cache-Control: no-store` and `CF-Cache-Status: DYNAMIC`, with no `Age` header. The CSRF session cookie carried `Secure`, `HttpOnly` and `SameSite=Lax`. [Hosted evidence](https://linear.app/jeffreywang/document/jef-16-staging-ingress-evidence-2570b21f0837)

A health GET took 62.18 seconds before returning 200. The probe allows up to 90 seconds per GET to accommodate a Free service starting after idle. Operators can set a shorter client timeout with `--deadline-ms`. [Render Free service spin-up](https://render.com/docs/free#spinning-down-on-idle)

On November 22 at 22:48 UTC, Render deployed staging revision `6148782` with the Worker URL as `PUBLIC_ORIGIN` and registration disabled. The Worker’s `ORIGIN_KEY` and Render’s `STAGING_ORIGIN_KEY` share a random 32-byte key encoded as hex. The active Worker version `ba0d63d1-6d6a-431b-9750-d45dd9528b81` has the same script fingerprint as the upload tagged `c360b6e`. All 17 HTTPS checks passed on the new URL. Anonymous `/api/auth/me` returned 401 through the Worker and 403 directly on Render. The origin permits health GET and HEAD for Render. [Public staging](https://campus-tracker-staging-ingress.campus-internship-tracker.workers.dev) · [Render deployment](https://dashboard.render.com/web/srv-dbv7eem7bikc73fq4kt0/deploys/dep-dc1n1c2jnfac73976e30)

Signed-in Chrome sent a 47-byte CSV over HTTP/3. The public Worker recorded 488 bytes against the 3,145,728-byte preview cap (201) and 136 bytes against the 4,096-byte confirmation cap (200). Both Render connector records show HTTP/1.1, HTTPS forwarding metadata and no caller `Forwarded` field. The only row was skipped. A reset request used all 4,096 allowed bytes and reached application field validation (400). The same Worker instance admitted confirmation 46 ms after releasing the successful preview. [Worker policy](../deploy/staging-ingress/worker.mjs) · [Matched browser, Worker and connector receipts](https://linear.app/jeffreywang/document/jef-16-staging-ingress-evidence-2570b21f0837)

A temporary Cloudflare preview in EWR ran the same Worker source with native timers, in-memory request bodies and a synthetic upstream. A stalled import preview returned 408 at 30.000 seconds. Import confirmation received input at 15.000 seconds and returned 408 at 30.000 seconds from the start. Both released their slot before forwarding, returned the active count to zero and admitted the next handler call on the same instance at 30.000 seconds. The Worker forwarded bodies at the byte caps and returned 413 before forwarding one byte over each cap for import preview, import confirmation and both reset routes. Public staging receipts through 23:53:15 UTC on November 22 cover three requests. JEF-16 still needs a timeout and the following admission through the public URL for each import route. [Timing and byte receipts](https://linear.app/jeffreywang/document/jef-16-staging-ingress-evidence-2570b21f0837)

## Executed checks

### JEF-18 local acceptance, December 15, 2026

JEF-18 covers [local sessions](MONITORING.md#run-locally). At revision `5c5457ba9684fa330fb48bc1a309b0ce16c0771a` with local test and documentation changes, all 14 monitoring tests and three Prometheus rule scenarios passed. Grafana loaded 14 panels. Anonymous access returned 401 and Viewer writes and admin requests returned 403.

A separate drill used the bundled Java app with temporary H2, a disposable PostgreSQL source and sink, and simulated edge traffic. Prometheus scraped the authenticated app. Missing and invalid tokens returned 401. Stopping the collector triggered a local email at 06:39:55 UTC. After restart the local receiver got the recovery email at 06:40:55 without replay. Both audit events reached the sink. Scrapes and evaluations ran every second, with the configured 10-second notification wait and one-minute group interval. Hosted release checks remain open.

### JEF-18 operator email and dashboard access, December 2, 2026

The staging email receiver is Jeffrey Wang's Mailtrap signup Gmail inbox. JEF-17 confirmed delivery there and verified the deployed human support link. Render Free hosts the application and can sleep after 15 idle minutes. The project decision index records the recipient, services, operator, and outstanding collector host for other JEF issues. [NextRound staging decisions](https://linear.app/jeffreywang/document/06-decisions-risks-and-resource-index-df156e3277e4) · [JEF-17](https://linear.app/jeffreywang/issue/JEF-17/verify-external-verification-and-recovery-email-delivery)

- The local Prometheus rule fired for a synthetic recovery backlog. Alertmanager retried after SMTP 451 and delivered both `[firing]` and `[resolved]` to the loopback mail receiver. All 14 monitoring and export tests passed with PostgreSQL 18.6, Prometheus 3.16.0 and Alertmanager 0.35.1. All seven Worker tests and both Prometheus rule fixtures passed. `amtool` loaded the shipping email configuration with a fixture recipient and password file.
- Grafana OSS 13.3.2 provisioned the 14-panel dashboard. A disposable Viewer opened it in Chrome. The backlog panel displayed all three seeded series, and its range query returned 2 intake requests, 3 eligible links, and 4 password-change notices. Anonymous dashboard and datasource requests returned 401. Attempts by the Viewer to create a dashboard in the folder and read admin settings returned 403.
- A live authentication-only check on `live.smtp.mailtrap.io:2525` verified the server certificate with TLS 1.3. Mailtrap rejected the temporary JEF-17 credential with SMTP 535. This check sent zero messages. The operator inbox still needs firing and resolved receipts from the deployed alert route.

See JEF-18 for the checked revision. Hosted monitoring still needs a continuous host within the US$0 budget, a current live SMTP credential, deployed source and sink roles, sink backup and retention evidence, and edge-feed coverage. Jeffrey owns these checks. [JEF-18](https://linear.app/jeffreywang/issue/JEF-18/connect-monitoring-alert-delivery-and-durable-recovery-audit-export)

### JEF-18 monitoring implementation — December 1, 2026

Checked base revision `78ef927ac9b3685c93e98593b569dbd3841e86dd` plus the uncommitted JEF-18 candidate on `jeffreywz2016/jef-18-connect-monitoring-alert-delivery-and`. [Monitoring configuration, access, ownership and retention](MONITORING.md) records the new application/edge instrumentation, private collector, Prometheus/Alertmanager wiring, Grafana dashboard and separate PostgreSQL audit sink.

The local monitoring suite passed 14 tests without skips on Node 25.2.0 and disposable PostgreSQL 18.6 clusters. It proved timestamp ties across cursor batches, a commit invisible to the first snapshot and captured by the next, deduplicated replay, rollback on source/checkpoint failure, lost-commit-acknowledgement replay, database restart persistence, conflicting-record rejection, concurrent-export exclusion, event-age retention, and restricted source/sink/HTTP permissions. It also tested bounded private edge-log ingestion and fixed metric labels. This is PostgreSQL 18 local evidence; it does not establish Neon PostgreSQL 17 failover behavior.

Prometheus 3.16.0 and Alertmanager 0.35.1 ran on temporary loopback ports. A seeded backlog activated the actual `CampusRecoveryBacklog` rule, the receiver deliberately returned 503, the retry delivered the firing notification, and clearing the backlog delivered a resolved notification. The drill used accelerated scrape/evaluation and notification grouping intervals, with the production rule expression and 30-second pending interval unchanged. All 11 rule definitions and two firing/recovery rule fixtures passed `promtool`; `amtool` accepted the webhook configuration. This proves local delivery, not receipt by Jeffrey's real on-call destination.

Application telemetry focused checks passed: 37 tests, followed by four JDBC classifier tests after adding the separate `55P03` lock-unavailable category. They include live HTTP rejection of missing/wrong tokens and ordinary sessions, absence of database borrowing during scraping, HTTP error/timeout histograms, a real stalled upload, and released permits.

| Final local check | Observed result |
| --- | --- |
| `npm run build` from repository root | TypeScript and Vite production build passed. |
| Maven `-Pwith-ui,postgres-it -Dit.test=PostgresMonitoringIT -Dpostgres.test.bin=<PG18-bin> verify` from `backend/` | 235 unit/H2 tests and one real PostgreSQL restricted-report integration test passed, zero failures/errors/skips; bundled UI packaging passed. Maven 3.9.11, JDK 21.0.12.1, Java 17 source target. |
| Maven `-Pwith-ui -Dtest=MonitoringOriginHttpTest,MonitoringHttpTest,MonitoringDisabledHttpTest,MonitoringFiltersTest,StagingOriginIntegrationTest package` after the origin-gate repair | Nine focused tests passed without skips; rebuilt final JAR. The unchanged suite evidence above is retained; this run specifically rechecked the security repair and rebuilt all source. |
| `npm run test:smoke` against the final JAR | Real HTTP/assets, SMTP verification/reset link/notice, stalled uploads, session/credential revocation, single use, preserved application/theme data, imports, CSRF and application/import JVM restart recovery passed. |
| `npm test --prefix deploy/monitoring` with all three binary variables | 14 tests passed without skips. After dashboard/credential configuration repairs, the live Prometheus/Alertmanager test passed again, asserting simultaneous dashboard values and both scrape credentials from the shipped configuration. |
| `node --test deploy/staging-ingress/worker.test.mjs` | Seven passed, zero skips. |
| Prometheus/Alertmanager configuration | Prometheus config syntax, 11 alert rules, two rule fixtures, and Alertmanager config passed. Actual loopback delivery/recovery receipts were retained. |
| Diff hygiene | `git diff --check` passed; Git noted only the existing checkout's LF/CRLF conversion policy. |

Local logs are in ignored `test-results/backend-verify.log`, `backend-origin-repair.log`, `monitoring-tests.log`, `alert-dashboard-repair.log`, and `http-smoke.log`; synthetic webhook receipts are under `test-results/alert-delivery-xImAkv/`. The downloaded Windows test tools matched official release checksums: Prometheus `89c03c2f24400fb58668440b6d7226f68564acda27d657e77acfbda42be32cb3`; Alertmanager `89deab50f465f3d7eb79f392d87493ac1972c6ffdefe617c0699458af933cfcf`. These artifacts are local evidence, not committed credentials or a hosted deployment record.

Independent generic helper `candidate_review` used the Simplicit critic profile and cleared its findings after repair: the metrics chain now preserves the configured staging origin gate, direct scrapes supply the origin credential, and dashboard series use separate queries. Its final narrow check also accepted the Docker context exclusions for operational secrets/state. Independent generic helper `comment_review` ran the Comment Sicko brief with inherited settings (no native reviewer roles were loaded): proposed comment deletions **0**, actual deletions **0**, restored comments **0**, `MUST KILL` findings **0**, accepted comment-driven fixes/encodings **0**. It preserved the operator checkpoint contract, dependency timeout contract, admission invariants and metric protocol metadata; no unresolved comment constraint remained. Helpers finished; the host provides no record-deletion action.

Not run: Docker image/Compose rollout (Docker unavailable), Grafana rendering/viewer-role checks, hosted alert/provider/sink checks, and PostgreSQL 17/JDK 17 runtime checks in this session. No frontend source changed, so the frontend test suite was not rerun; the frontend was rebuilt for the final bundled smoke test. These limits remain distinct from passing local checks.

**Hosted monitoring remains open:** select an always-running host within the approved $0 budget and a private alert receiver/escalation channel; deploy the reviewed revision; verify Grafana viewer permissions and rendering, actual alert firing/recovery, provider edge-feed completeness, sink backup/retention and managed durability. No hosted service, provider credential, recovery activation or real notification was changed by this local implementation. A snapshot completion timestamp is not an event-time completeness frontier; do not feed it into the legacy report's `audit_exported_through` parameter. Rows deleted before observation remain outside a polling exporter's guarantee.

### Earlier application evidence

The local checks below were recorded on October 29, 2026.

| Check | Evidence and scope |
| --- | --- |
| Frontend | 64 Node/API/mounted-DOM tests pass; TypeScript and Vite production build pass. Three new regressions cover the reset-view reload hint, dismissal/completion cleanup and verification-link precedence. |
| Backend | Final complete unit/H2 suite: 129 passed, no failures/errors/skips. All five PostgreSQL 17 scenarios pass across the migration/monitoring run and corrected restore rerun. |
| Deployment probe | The October probe passed five fake-server checks, including deadline failures, capacity rejection and a cutoff before the late byte. Its arguments rejected remote cleartext origins and embedded credentials. |
| PostgreSQL 17 | Fresh, legacy and V3 upgrade scenarios pass on portable PostgreSQL 17.11, including restricted roles, HTTP recovery and primary-clock expiry after row-lock waits. |
| Private monitoring | Actual report executes on PostgreSQL 17 under a role restricted to metadata-column SELECT. Seeded backlog/notice alerts, consumed-link exclusion, missing/known/future export checkpoints and denied secret reads/control writes pass. |
| Restore and restart | A pre-reset logical backup is restored into a separate isolated database. The drill demonstrates resurrected old credentials and an active spent link offline, rejects incorrect reconciliation arguments, reconciles, rejects old credentials/links, then completes fresh mailbox recovery. A clean database restart preserves the completed reset, audit and notice. |
| Real browser | Codex in-app browser displays labeled fields, scrubs fragments, enforces required input and requires explicit sign-out for signed-in visitors. At 375×812 the form fits without horizontal clipping. Reload now shows reopen-email guidance with no secret restored. Dismissal followed by reload stays at sign-in. Login in another tab updates the first tab; cross-tab logout restores the anonymous recovery form. |
| HTTP/SMTP | Rebuilt bundled app passes loopback SMTP reset-link/notice delivery, slow-body 408, single use, credential/session revocation, preserved data/theme and file-H2 JVM restart. Browser fixtures use synthetic verified accounts and expire after 15 minutes or an explicit stop file. |
| Local transport | `/` and CSRF responses pass no-store/referrer checks; session cookie has HttpOnly and SameSite=Lax. Stalled body: about 5.0 seconds; a byte at 4 seconds followed by a stall: about 9.0 seconds, both HTTP 408 within an 11-second measurement budget. HTTP does not establish hosted TLS/HSTS/Secure-cookie behavior. |
| Local capacity | Four admitted known/unknown/suppressed intake samples: maximum 27.4 ms. One completion: 281.2 ms. A 24-request same-IP burst at concurrency eight returns one 202 and 23 throttled 429 responses with Retry-After. Generic responses and log redaction pass. These small H2/loopback samples do not establish production percentiles or SLOs. |

PostgreSQL binaries came from [EDB's official distribution](https://www.enterprisedb.com/download-postgresql-binaries), linked by [PostgreSQL's Windows download page](https://www.postgresql.org/download/windows/). Archive: `postgresql-17.11-5-windows-x64-binaries.zip`; measured SHA-256 `80379b2c04d51c30225532e0ae04509899141e9957ed096fe749d7fd9df8f82f`. Binaries, databases and logs remain ignored test outputs. This is a recorded local digest, not a claim of a vendor-signature check.

## Fixes exposed by verification

- Docker's frontend stage now copies and runs the frontend tests before building. Docker context rules exclude root and nested `.env` variants while retaining `.env.example`.
- A token-free boolean in history state preserves reopen-email guidance after refreshing a scrubbed reset link. Tokens/passwords remain in memory only. Dismissal and completion clear the hint; a new verification link takes precedence.
- PostgreSQL 17 treated `\quit 3` as a successful exit. Reconciliation guards now raise SQL exceptions under `ON_ERROR_STOP`, so missing or incorrect target/confirmation returns failure before mutations.
- The H2 expired-link health fixture now places both creation and expiry in the past while preserving the schema's positive lifetime constraint. It avoids comparing independent H2/JVM clock samples at the current instant.
- The October load probe accepted repeated `no-store` directives. Its companion edge probe checked whether the late byte was actually written before reporting a deadline result.

## Checks requiring the deployment

| Gate | Missing evidence needed before activation |
| --- | --- |
| Docker/Compose rollout | Execute image build, startup, migration-failure gating, runtime identity and persistent-volume restart on a Docker host. Docker is absent from this environment. Existing Compose is explicitly local development configuration. |
| HTTPS and trusted edge | The public Worker, protected Render origin, forwarding policy and byte limits are verified. The private Cloudflare run measured expiry and slot recovery for both import routes. Their public ingress timeout receipts remain open. [Staging ingress review](#staging-ingress-review) |
| SMTP/provider | Authorized test mailbox and configured provider/sender domain: SPF/DKIM/DMARC, link tracking disabled, actual inbox delivery, bounce handling, supported clients/scanners and recovery/support destinations. Loopback acceptance proves no external delivery. |
| Sustained SLO/load | Section 12 of the design requires at least 30 minutes with managed PostgreSQL, representative workspace/login traffic, distributed legitimate IP/address budgets, boundary bursts and production-equivalent resources. Run the separate campus/shared-NAT and daily mail-ceiling cases. |
| Monitoring and audit export | JEF-18 supplies instrumentation, collector/exporter, dashboards and alert configuration with local delivery/recovery and PostgreSQL replay/permission evidence. Deploy them to the approved always-running host and restricted sink, verify real on-call delivery/recovery, dashboard access, retention, backup/durability and provider edge-feed completeness. See [monitoring runbook](MONITORING.md) and the JEF-18 local record above. |
| Managed durability/failover | Verify the deployed primary's acknowledged-commit durability, failover fencing and backup/session-store procedures. Local logical restore and clean restart do not establish crash or managed failover behavior. |
| Operational sign-off | Real on-call/provider/database owners, maintained password blocklist, support ownership-proof process, secret rotation evidence and engineering/operator approval. |

Keep recovery disabled until these gates have recorded evidence. The scripts do not enable hosted recovery or apply reconciliation automatically.

## Reproduce

From the repository root:

```powershell
npm.cmd test
npm.cmd run build
node --test deploy/probe-edge.test.mjs
node tests/reset-readiness-load.mjs
npm.cmd run test:smoke
# Optional interactive fixture; stop by creating backend/target/browser-readiness.stop.
node tests/http_smoke.mjs --hold-browser
# Anonymous HTTPS, cookie and cache checks on staging.
node deploy/probe-edge.mjs --origin https://<staging-host>
```

From `backend/`, use Maven with `-Pwith-ui,postgres-it -Dpostgres.test.bin=<portable-PG17-bin> verify`. This session used cached Maven 3.9.11 with explicit local repository and user-home arguments. Integration tests always initialize disposable clusters; there is no parameter for an existing operator database.

Private monitoring report:

```sh
psql -X -v ON_ERROR_STOP=1 -f deploy/monitoring/password-reset-health.sql
```

Use a dedicated monitoring identity with only the metadata-column grants exercised in `PostgresMonitoringIT`. A missing checkpoint reports `audit_checkpoint_missing=1` and null lag. Set `audit_exported_through` only after a durable sink proves complete coverage through that timestamp, including ties and late commits; merely scanning currently visible rows is insufficient.

Offline reconciliation, **only after traffic/workers are isolated and every session store is cleared**:

```sh
psql -X -v ON_ERROR_STOP=1 -d <isolated-restored-db> \
  -v restore_database=<isolated-restored-db> \
  -v restore_confirmation=ISOLATED_RESTORE_OFFLINE \
  -f deploy/postgres/reconcile-restored-auth.sql
```

This intentionally blocks **all restored passwords**, revokes both challenge families and erases queued payloads. It preserves audit/counters/application data and leaves recovery disabled. Arrange controlled fresh recovery and validate infrastructure before reopening access. External session stores require separate clearing; advancing an epoch restored from an older backup cannot independently invalidate every post-backup principal.
