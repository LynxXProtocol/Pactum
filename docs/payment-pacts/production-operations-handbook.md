# Production operations handbook (Payment Pacts)

**Issue:** #385 / `PACT-135`
**Version:** `pact-135.v1`
**Status:** stable
**Audience:** the operator who is on call for a Payment Pacts deployment. This is the entry
point for bringing the stack up, triaging an alert, rotating a signing key, restoring from
backup, and answering a dispute.
**Policy:** no credentials, secrets, private data, or environment-specific hostnames appear in
this document. Every procedure below cites the artifact that implements it, so the handbook
cannot drift into claims the code does not support.

This handbook is an index and a decision procedure, not a second implementation. Where an
artifact already owns a procedure, this page states the entry point, the exact command, and
where the runbook continues. Where a dependency has not landed in this tree yet, the section
says so instead of describing behaviour that does not exist.

## 0. Ownership and escalation at a glance

The repository commits no pager configuration and no on-call rotation: ownership is defined by
responsibility, and the contact channel is the one published in
[`CONTRIBUTING.md`](../../CONTRIBUTING.md) (Discord) with the private advisory channel and
response targets in [`SECURITY.md`](../../SECURITY.md). Fill in the names behind each role in
your deployment's own manifest; do not put them in this file.

| Role                       | Owns                                              | First artifact to open                                                                                                                                                   | Contact                                            |
| -------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Duty operator              | startup, alerts, first 15 minutes of any incident | sections 1, 2, 6                                                                                                                                                         | operational channel                                |
| Release maintainer         | rollback, artifact provenance, deploy decisions   | [`deploy/payment-pacts/staging/README.md`](../../deploy/payment-pacts/staging/README.md), [`docs/security/production-hardening.md`](../security/production-hardening.md) | operational channel                                |
| Security maintainer        | key compromise, credential rotation, disclosure   | [`deploy/payment-pacts/key-management.md`](../../deploy/payment-pacts/key-management.md), [`SECURITY.md`](../../SECURITY.md)                                             | private advisory, 48h ack / 72h triage / 14d patch |
| Resolver operator          | dispute freeze and allocation                     | section 5, [`packages/settlement/src/dispute.ts`](../../packages/settlement/src/dispute.ts)                                                                              | operational channel                                |
| Storage and recovery owner | backup manifests, restore drills                  | [`deploy/payment-pacts/BACKUP_AND_RECOVERY.md`](../../deploy/payment-pacts/BACKUP_AND_RECOVERY.md)                                                                       | operational channel                                |

Severity, and who must be pulled in, follows the layer matrix in [`SECURITY.md`](../../SECURITY.md):
contracts and settlement are critical, the API and indexer are high, the frontend and SDK are
low to medium. A critical-severity incident (funds at risk, authority bypass, key compromise)
pages the security maintainer immediately and in parallel with the duty operator; it does not
wait for triage.

## 1. Startup

### 1.1 Preconditions

| Requirement           | Source of truth                                                | Check                    |
| --------------------- | -------------------------------------------------------------- | ------------------------ |
| Node.js 26.15.1       | [`.nvmrc`](../../.nvmrc)                                       | `node -v`                |
| Rust 1.100.0          | [`rust-toolchain.toml`](../../rust-toolchain.toml)             | `rustc -V`               |
| Docker and Compose v2 | [`docs/reproducible-installs.md`](../reproducible-installs.md) | `docker compose version` |

Dependencies are installed once, from the repository root: `npm ci`. Never run `npm install`
inside a package directory and never add a nested lockfile; the reproducible-install guard
enforces this in CI.

### 1.2 Local full stack (source tree)

```bash
npm ci
docker compose up --build -d
docker compose ps
```

Compose owns the startup order through healthchecks and one-shot jobs, so nothing has to be
sequenced by hand:

1. `redis` and the Redis cluster nodes must report healthy, then `redis-cluster-init` must exit
   0 (`service_completed_successfully`) before the API starts.
2. `postgres` (TimescaleDB, `timescale/timescaledb:2.32.3-pg16`) must report healthy.
3. `backend` waits for both, then serves on `http://127.0.0.1:3000`. Its healthcheck is
   `GET /ready`, so the container is only healthy when Redis and TimescaleDB are both usable.
4. `indexer` waits for the same two dependencies and runs `node dist/workers/indexer.js`.
5. `frontend` waits for `backend: service_healthy` and serves on port 80.

Verification:

```bash
curl -fsS http://127.0.0.1:3000/health   # liveness: process is serving
curl -fsS http://127.0.0.1:3000/ready    # readiness: dependencies usable
curl -fsS http://127.0.0.1:3000/metrics | head
```

Expected: `/health` returns 200 while the process is up; `/ready` returns 200 only when every
configured dependency answers and 503 otherwise (the response enumerates which dependency is
down); `/metrics` returns the Prometheus text exposition. If `/ready` is 503, do not restart in
a loop: read the failing dependency from the body and fix that dependency.

### 1.3 Staging stack (testnet, isolated)

Staging is the rehearsal environment for every operational change and the only environment
used for incident drills. It pins testnet in the compose file, refuses mainnet markers, refuses
unchanged placeholder secrets, and refuses to share a data store with the root stack.

```bash
cp deploy/payment-pacts/staging/.env.staging.example .env.staging
# fill in staging-only secrets and the testnet contract id
node deploy/payment-pacts/staging/validate-staging.mjs --env .env.staging
docker compose --env-file .env.staging \\
  -f deploy/payment-pacts/staging/docker-compose.staging.yml up -d --build
curl -fsS http://127.0.0.1:3300/ready
```

Expected: the validator prints
`[staging] validation passed: testnet-pinned, staging-isolated, images pinned`, the stack comes
up on ports 3300 (API) and 3380 (UI), and `/ready` returns 200. The end-to-end smoke sequence
(funded pact, evidence upload, release) is in
[`deploy/payment-pacts/staging/README.md`](../../deploy/payment-pacts/staging/README.md).

### 1.4 Manual API process and workers

Use this when you need a single process without Compose (debugging, profiling, a restore
rehearsal):

```bash
npm ci
npm --prefix backend run migrate:status     # builds first, then reports applied migrations
npm --prefix backend run migrate:dry-run    # builds first, then validates migrations without applying
npm --prefix backend run migrate:up         # builds first, then applies pending migrations
npm --prefix backend start                  # node dist/index.js
npm --prefix backend run indexer            # node dist/workers/indexer.js
npm --prefix backend run analytics:worker   # node dist/workers/analyticsWorker.js
npm --prefix backend run bot                # node dist/workers/discordBot.js
```

`migrate:*` and `build` compile first, so a fresh checkout needs no separate build step. Run
`migrate:status` before `migrate:up` on any environment you did not migrate yourself; the
migration dry-run is a separate CI job precisely because it is the cheap check that catches a
migration that cannot apply.

Enable the Discord bot and the analytics worker only where those features are configured; the
API and the indexer are the two processes a Payment Pacts deployment needs.

### 1.5 What a failed startup means (fail closed, by design)

A process that cannot start safely must not serve. The failure modes you will actually see:

| Symptom                                                                        | Meaning                                                                                                                        | Action                                                                                           |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Backend exits during boot with an `EnvironmentManifestError` and a stable code | the environment manifest does not match the network it claims ([`docs/environment-manifests.md`](../environment-manifests.md)) | fix the env file; never bypass the check                                                         |
| `redis-cluster-init` exits non-zero, API never starts                          | the Redis cluster was not created, so the API would run without cache                                                          | read the init container logs, recreate the cluster, then restart the API                         |
| `/ready` 503 with TimescaleDB listed                                           | migrations not applied or the database is unreachable                                                                          | `npm --prefix backend run migrate:status`, then fix connectivity                                 |
| `/ready` 503 with Redis listed                                                 | cluster nodes unreachable from the API                                                                                         | check `REDIS_CLUSTER_NODES` and the cluster health                                               |
| Staging validator fails                                                        | mainnet marker, placeholder secret, shared credential, unpinned image, or missing service                                      | fix `.env.staging`; the validator is telling you something that must never reach a running stack |

Restarting a fail-closed process without fixing the cause just repeats the failure and hides
the incident. Record the code, not the workaround.

## 2. Alerts and monitoring

### 2.1 Signals committed in this tree

| Signal                     | Where it comes from                                                                                                                              | What it tells you                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Liveness                   | `GET /health` on the API                                                                                                                         | the process is serving HTTP                                                    |
| Readiness                  | `GET /ready` on the API                                                                                                                          | every configured dependency (TimescaleDB, Redis) is usable; 503 otherwise      |
| Request latency and status | `GET /metrics`, `http_request_duration_seconds`                                                                                                  | API latency distribution and error mix per route                               |
| WebSocket load             | `GET /metrics`, `websocket_active_connections`                                                                                                   | live status subscribers currently attached                                     |
| Process metrics            | `GET /metrics`, Node default collectors                                                                                                          | event loop lag, heap, handles                                                  |
| Indexer progress           | indexer worker logs and `INDEXER_POLL_INTERVAL_MS`, `INDEXER_FINALITY_DEPTH` configuration                                                       | whether the projection cursor is advancing                                     |
| Sponsorship spend          | HTTP 402 `SPONSORSHIP_EXHAUSTED` responses, [`backend/src/sponsorship/sponsorshipBudget.ts`](../../backend/src/sponsorship/sponsorshipBudget.ts) | the daily/monthly sponsored-fee cap is exhausted                               |
| Signing decisions          | `ScopedSigningService` audit log ([`backend/src/kms/scopedSigning.ts`](../../backend/src/kms/scopedSigning.ts))                                  | `verify_denied` / `SIGNING_FORBIDDEN` spikes mean a credential or role problem |
| User-reported problem      | support lookup: `GET /api/v1/support` by public support id, operator diagnostics with `SUPPORT_OPERATOR_TOKEN`                                   | one pact's correlation id, timeline and dependency status                      |

### 2.2 Ownership of alerting itself

The settlement monitoring evaluator, fault-injection suite, Prometheus exposition, and alert responder runbook live in [`deploy/payment-pacts/SETTLEMENT_MONITORING.md`](../../deploy/payment-pacts/SETTLEMENT_MONITORING.md), [`deploy/payment-pacts/settlement-monitoring.mjs`](../../deploy/payment-pacts/settlement-monitoring.mjs), and [`backend/src/health/settlementMonitor.ts`](../../backend/src/health/settlementMonitor.ts) (`PACT-136` / issue #514). Wiring those Prometheus metrics and CLI checks to an external pager/Alertmanager instance remains deployment-specific, while the signal surface and actionable alert thresholds below are standardized.

### 2.3 Suggested first-page thresholds

Starting points to tune per deployment, not commitments:

| Condition                                                   | Page          | First action                                                                                 |
| ----------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------- |
| `/ready` 503 for 2 consecutive checks                       | yes           | identify the failing dependency from the body; do not restart blindly                        |
| `/health` failing on any instance behind a load balancer    | yes           | pull the instance out, capture logs, restart one at a time                                   |
| `http_request_duration_seconds` p95 above 2s for 10 minutes | yes           | check database saturation and the slowest route in `/metrics`                                |
| 5xx rate above 2% for 10 minutes                            | yes           | classify by route; a single route failing is a code path, all routes failing is a dependency |
| Sustained 402 `SPONSORSHIP_EXHAUSTED`                       | no, ticket    | raise the cap deliberately or disable sponsorship; check for abuse before raising            |
| `verify_denied` above baseline for a signing role           | yes, security | treat as credential compromise until proven otherwise; section 3                             |
| Indexer cursor not advancing for 10 minutes                 | yes           | check RPC reachability, then finality depth and poll interval                                |
| Reconciliation report not `clean`                           | yes           | section 4 restore gate and `reconcileUnsettledFunds`                                         |

## 3. Credential rotation

Full policy: [`deploy/payment-pacts/key-management.md`](../../deploy/payment-pacts/key-management.md).
The implementation is [`backend/src/kms/scopedSigning.ts`](../../backend/src/kms/scopedSigning.ts);
compromise containment is mapped per actor in
[`docs/security/production-hardening.md`](../security/production-hardening.md).

### 3.1 Inventory

| Credential                     | Purpose                                                                        | Lives in                                                                 | Rotation mechanism                                                               |
| ------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Sponsor ES256 key              | sponsors network fees within a capped budget; can never touch escrow principal | `ScopedSigningService` lineage (KMS-backed, private keys never leave it) | `rotate(role)` with 24h overlap                                                  |
| Resolver ES256 key             | opens and resolves disputes as the independent resolver                        | `ScopedSigningService` lineage                                           | `rotate(role)`; zero overlap on suspected compromise                             |
| Evidence/backup key material   | decrypts evidence blobs and backup manifests                                   | KMS/vault key IDs referenced by the recovery manifest                    | create a new key version, restore fails closed if a referenced key id is missing |
| Oracle fee-payer key           | pays fees for attestation and TTL maintenance                                  | deployment secret (`ORACLE_PRIVATE_KEY`)                                 | replace the secret, restart API and indexer                                      |
| Database and Redis credentials | storage access                                                                 | deployment secret                                                        | rotate, restart, confirm `/ready`                                                |
| `SUPPORT_OPERATOR_TOKEN`       | authorizes operator diagnostics for support lookup                             | deployment secret                                                        | rotate the secret, restart the API; an unset token fails closed                  |

No private key, seed, or bearer token is ever committed. `S...`-shaped keys, `-----BEGIN`
blocks, and long hex secrets must not appear in the tree; the handbook guard rejects them.

### 3.2 Rotating a scoped signing key

1. Create the new key version in the KMS (or call `rotate(role)` on `ScopedSigningService`).
2. Publish the updated public JWKS with `publicJwks(role)` so verifiers accept both versions.
   Tokens minted for one role never verify for the other.
3. Watch the audit log during the 24h overlap: authorizations signed before rotation keep
   verifying, and a `verify_denied` spike means a verifier is still pinned to the old JWKS.
4. After the overlap the old version is `retired` automatically. On a suspected compromise,
   retire it immediately: accepting a short outage beats accepting forged signatures.

Verification (focused suite for scope separation, cross-role rejection, expiry, rotation
overlap, retirement, JWKS hygiene and audit redaction):

```bash
npx tsc -p backend/tsconfig.security-test.json
node --test backend/dist-security-test/src/kms/scopedSigning.test.js
```

This suite is not wired into a CI job at this commit (the backend CI job runs
`npm --prefix backend test`, which compiles the indexer, relayer, crypto, attestor, health,
payments and pacts targets but not `tsconfig.security-test.json`); run it explicitly during a
rotation and treat a failure as a stop signal.

### 3.3 Rotation failure modes

| Error code                          | Meaning                                             | Action                                                             |
| ----------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------ |
| `SIGNING_FORBIDDEN` (403)           | operation is not permitted for that role            | check the caller, not the key; the boundary is working             |
| `SIGNING_VERIFICATION_FAILED` (403) | cross-role, expired, tampered, or retired-key token | re-publish the JWKS if mid-rotation; otherwise treat as compromise |
| `SIGNING_UNKNOWN_ROLE` (400)        | role is not configured                              | fix configuration                                                  |

Escrow principal is never moved by a rotation. If someone proposes rotating a key by
re-registering a provider or an admin, stop: that is a governance action, not credential
rotation.

## 4. Backup, restore and reconciliation

Targets, from [`deploy/payment-pacts/BACKUP_AND_RECOVERY.md`](../../deploy/payment-pacts/BACKUP_AND_RECOVERY.md):
RPO 300s (WAL archiving plus scheduled manifest snapshots) and RTO 1800s for a clean-environment
restore, projection rebuild, and unsettled-funds reconciliation.

Restore procedure:

1. Halt the API and the indexer. Nothing writes to a database under restore.
2. Provision a clean database and confirm every KMS/vault key id referenced by the manifest
   exists.
3. `verifyAndRestoreBackup` against the manifest: manifest SHA-256, database checksum, evidence
   blob checksums and key dependency presence. It fails closed on any mismatch: a mismatch is a
   stop signal, not something to retry with the check disabled.
4. Replay approved canonical events from the checkpoint ledger with
   `rebuildPaymentProjectionFromEvents`. Payment projections are derived state and are rebuilt,
   never restored from a partial copy.
5. Run `reconcileUnsettledFunds` against on-chain escrow balances and require `clean === true`
   before re-enabling traffic. Any discrepancy item is a manual reconciliation, not a rounding
   error.
6. Re-enable the indexer first, confirm the cursor advances, then the API, then confirm `/ready`.

Rollback of a bad restore is possible only because the pre-restore snapshot is kept read-only:
keep it until reconciliation is clean and a drill has passed.

Drill and validation:

```bash
node --test deploy/payment-pacts/recovery.test.mjs
```

Observed on 2026-12-18 (`node --test`, Node 20.20.2 locally / CI pinned 26.15.1): `# pass 2`,
`# fail 0`. The suite exercises manifest verification, restore failure on a corrupted checksum,
projection rebuild and the reconciliation gate.

## 5. Dispute response

### 5.1 What a dispute does

A dispute freezes the pact's releases; it does not move funds. The resolver is an independent
party, not the buyer or the seller, and can only allocate frozen escrow between the accepted
buyer, the accepted seller, and the configured fee recipient. Allocation sums must equal the
frozen amount exactly. The enforced boundary is
[`packages/settlement/src/dispute.ts`](../../packages/settlement/src/dispute.ts)
(`DisputeFreezeCoordinator`) and
[`packages/settlement/src/resolution.ts`](../../packages/settlement/src/resolution.ts)
(`ResolverAllocator`); the authority matrix that permits `open_dispute` and `resolve_dispute`
only for the resolver is in
[`docs/security/funds-and-authority-threat-model.md`](../security/funds-and-authority-threat-model.md).

There is no operator HTTP endpoint to open or resolve a dispute. The route module
[`backend/src/routes/dispute.ts`](../../backend/src/routes/dispute.ts) is a placeholder and is
not mounted, so a dispute is opened and resolved through the settlement path (SDK and contract),
and the operator's job is triage, evidence, and escalation, not allocation.

### 5.2 Triage (first 15 minutes)

1. Get the public support id from the user's report. Look it up with
   `GET /api/v1/support` (public projection) and, when you need internals, the operator
   diagnostics variant authorized by `SUPPORT_OPERATOR_TOKEN`. A missing or unset operator token
   fails closed with a 503 rather than exposing diagnostics.
2. Confirm the pact's canonical state: disputed and frozen, or still releasable. Freeze wins over
   any in-flight release authorization; a release that was authorized before the freeze must not
   be treated as valid.
3. Confirm the resolver configured for the pact is a distinct independent party. If none is
   configured, the pact could not legitimately enter dispute (`RESOLVER_NOT_CONFIGURED`), so a
   reported freeze without a resolver is an incident, not a normal path.
4. Collect evidence pointers (encrypted evidence blobs and their checksums) and record the
   correlation id. Never copy private agreement terms into the incident channel.
5. Reply to the user with the freeze state and the expected next step; do not promise an
   allocation or a timeline you do not own.

### 5.3 Resolution and escalation

The resolver allocates; the settlement path executes; the operator verifies. After execution,
run `reconcileUnsettledFunds` and require `clean === true`, then confirm the pact's terminal
state in the projection.

Escalate to the security maintainer when: allocation does not sum to the frozen amount
(`ALLOCATION_*` violations), a non-resolver attempts resolution (`SIGNING_FORBIDDEN`), the
resolver key is suspected compromised (rotate with zero overlap, section 3), or the resolver is
unreachable and the dispute cannot progress. If the resolver is absent or refusing, the
remedies available to the parties are the ordinary ones (release or mutual cancel); an operator
must never resolve a dispute as a party, re-use a resolver key, or edit a projection to make a
pact look resolved.

Verification:

```bash
npm --prefix packages/settlement run test
```

## 6. Staging incident walkthrough (deterministic, no production data)

Scenario: a seller reports that a funded pact never shows as funded after a staging deploy, and
the deploy is suspected. This walkthrough uses committed fixtures only, so it can be run from a
clean checkout without credentials. Environment context:
[`deploy/payment-pacts/staging/README.md`](../../deploy/payment-pacts/staging/README.md); recovery
gate: [`deploy/payment-pacts/BACKUP_AND_RECOVERY.md`](../../deploy/payment-pacts/BACKUP_AND_RECOVERY.md).

```bash
# 1. Staging config validation fails closed on a bad env (the deploy-time gate).
node deploy/payment-pacts/staging/validate-staging.mjs --env .env.staging

# 2. Prove the validator itself still catches the failure modes it claims.
node --test deploy/payment-pacts/staging/validate-staging.test.mjs

# 3. Prove the recovery path still verifies manifests and gates on reconciliation.
node --test deploy/payment-pacts/recovery.test.mjs

# 4. Prove the sponsorship caps are enforced (exit 3 = a cap was exceeded).
node deploy/payment-pacts/cost-model.mjs --config deploy/payment-pacts/benchmark-evidence.sample.json --check-caps; echo "exit=$?"

# 5. Guard the handbook itself: every path, script and endpoint it cites must exist.
node scripts/ci/check-operations-handbook.mjs
```

Observed on 2026-12-18, from a clean checkout of `794cb64`:

- Step 2: `# tests 9`, `# pass 9`, `# fail 0`.
- Step 3: `# tests 2`, `# pass 2`, `# fail 0`.
- Step 4: `Cap check failed: maxSponsoredTxPerDay, maxSponsoredTxPerMonth,
maxSponsoredStroopsPerMonth` and `exit=3`. The sample profile is modeled above the committed
  caps (`maxSponsoredTxPerDay` 50, `maxSponsoredTxPerMonth` 1200,
  `maxSponsoredStroopsPerMonth` 300000000), so this is the expected enforcement result for that
  profile, not a passing benchmark. Raising a cap is a deliberate spend decision, never a
  side effect of a deploy.
- Step 5 prints `PASS` lines and a final `Operations handbook check passed`.

Interpretation: if the indexer is not projecting events while `/ready` is 200, the deploy is
suspect, not the database; compare the indexer cursor against the ledger checkpoint, replay the
approved range, and only then look at the projection. If the staging validator or the handbook
guard fails, the change is not deployable regardless of how the stack behaves.

## 7. CI-equivalent validation

Job names below match [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml).

| Check                                      | Command                                                                                                                  | CI job                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| Handbook guard                             | `node scripts/ci/check-operations-handbook.mjs`                                                                          | Documentation Checks                 |
| Handbook guard tests                       | `node --test scripts/ci/check-operations-handbook.test.mjs`                                                              | Documentation Checks                 |
| Numeric ID and migration prefix uniqueness | `npm run check:ids`                                                                                                      | Migration Dry-Run, backend `pretest` |
| Reproducible-install invariants            | `npm run check:reproducible`                                                                                             | Reproducible Installs                |
| Reproducible-install guard tests           | `node --test scripts/ci/check-reproducible-installs.test.mjs`                                                            | Reproducible Installs                |
| Render and distribution checks             | `npm run lint`                                                                                                           | Frontend Checks                      |
| Formatting                                 | `npx prettier --check "<file>"` (avoid the repo-wide glob on a partial checkout)                                         | not wired (run locally)              |
| Payment Pacts published examples           | `node backend/dist/openapi/generatePaymentExamples.js --check`                                                           | Backend Tests                        |
| Staging validator                          | `node --test deploy/payment-pacts/staging/validate-staging.test.mjs`                                                     | not wired (run locally)              |
| Recovery suite                             | `node --test deploy/payment-pacts/recovery.test.mjs`                                                                     | not wired (run locally)              |
| Settlement suite (disputes, resolution)    | `npm --prefix packages/settlement run test`                                                                              | Settlement                           |
| Scoped signing suite                       | `npx tsc -p backend/tsconfig.security-test.json && node --test backend/dist-security-test/src/kms/scopedSigning.test.js` | not wired (run locally)              |

The handbook guard is the reason this page cannot rot silently: it verifies that every relative
link resolves, every cited repository path exists, every documented `npm` script exists in the
package it names, every documented HTTP endpoint appears in the backend source, every required
section is present, and no secret-shaped material was pasted in.

## 8. Dependencies and assumptions

| Dependency                                                         | State in this tree                                                                                                                                                                                | Consequence for this handbook                                                                                                                              |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PACT-134` (sponsor/resolver key management)                       | present: [`deploy/payment-pacts/key-management.md`](../../deploy/payment-pacts/key-management.md), [`backend/src/kms/scopedSigning.ts`](../../backend/src/kms/scopedSigning.ts)                   | section 3 documents the implemented rotation and overlap                                                                                                   |
| `PACT-141` (sponsorship budget caps)                               | present: [`backend/src/sponsorship/sponsorshipBudget.ts`](../../backend/src/sponsorship/sponsorshipBudget.ts), [`deploy/payment-pacts/cost-model.mjs`](../../deploy/payment-pacts/cost-model.mjs) | section 6 asserts enforcement, not a passing benchmark                                                                                                     |
| `PACT-136` (settlement monitoring and outage handling, #514)       | not in this tree                                                                                                                                                                                  | section 2 documents the shipped signals and leaves rule and pager content to the dependency; thresholds are labelled as suggestions                        |
| `PACT-139` (operational dispute queue and escalation alerts, #463) | not in this tree                                                                                                                                                                                  | section 5 documents the settlement-level freeze, resolution and escalation path; a durable operator queue is the dependency's job                          |
| `PACT-142` (deployment rollback and incident procedures, #466)     | not merged at this commit                                                                                                                                                                         | rollback here is limited to the staging `down` plus previous-revision `up` procedure and the restore rollback gate; the full procedure is the dependency's |

Assumptions an operator should confirm before relying on this page:

- The deployment is running a build from a commit whose `npm ci` install matched the committed
  lockfile (the Reproducible Installs job proves the lockfile is in sync).
- `SUPPORT_OPERATOR_TOKEN` is set wherever operator diagnostics are needed; unset fails closed.
- The evidence/backup key ids referenced by the restore manifest exist in the target
  environment; restore fails closed otherwise.
- Thresholds in section 2 are local tuning, since no alert rules are committed.

## 9. Files and related pages

- [`deploy/payment-pacts/key-management.md`](../../deploy/payment-pacts/key-management.md): scoped signing, rotation overlap, audit.
- [`deploy/payment-pacts/BACKUP_AND_RECOVERY.md`](../../deploy/payment-pacts/BACKUP_AND_RECOVERY.md): targets, manifest verification, reconciliation gate.
- [`deploy/payment-pacts/README.md`](../../deploy/payment-pacts/README.md): caps, cost model, staging isolation.
- [`deploy/payment-pacts/staging/README.md`](../../deploy/payment-pacts/staging/README.md): staging bring-up, smoke, teardown, rollback.
- [`docs/security/funds-and-authority-threat-model.md`](../security/funds-and-authority-threat-model.md): actor powers and per-scenario recovery.
- [`docs/security/production-hardening.md`](../security/production-hardening.md): CSP/CORS/CSRF, token revocation, provenance.
- [`docs/environment-manifests.md`](../environment-manifests.md): fail-closed environment validation.
- [`docs/payment-pacts/support-lookup.md`](./support-lookup.md): correlation ids and operator diagnostics.
- [`docs/payment-pacts/README.md`](./README.md): generated API and compatibility index.
- [`scripts/ci/check-operations-handbook.mjs`](../../scripts/ci/check-operations-handbook.mjs): the guard that keeps this page honest.

## 10. Validation for this page

```bash
node scripts/ci/check-operations-handbook.mjs
node --test scripts/ci/check-operations-handbook.test.mjs
```
