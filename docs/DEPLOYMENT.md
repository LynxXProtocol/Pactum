# Deployment and environment promotion (PACT-138)

Safe, repeatable promotion of **one tested artifact set** through staging
and then production. The rule the whole pipeline exists to enforce:
**production runs byte-for-byte what staging tested** — artifacts are never
rebuilt between environments, and any checksum mismatch, missing file, or
unlisted extra file fails the promotion closed before anything deploys.

## Pieces

| Piece | Role |
| --- | --- |
| `.github/workflows/promote.yml` | Manual promotion workflow (`workflow_dispatch`), one promotion per environment at a time |
| `scripts/ci/promotion-manifest.mjs` | Creates/verifies the promotion manifest: git SHA + SHA-256/size per artifact, promotion-order and approval enforcement |
| `deploy/payment-pacts/staging/` | Staging stack + fail-closed staging guard (`validate-staging.mjs`) |
| GitHub environments `staging` / `production` | Protection rules (required reviewers on production) configured in repository settings |

The manifest contains no secrets or personal data — paths, hashes, sizes,
the source SHA, environment names, and the approving operator — so it is
safe in CI logs and release notes.

## Promotion flow

1. A build/test run uploads its outputs as the `release-artifacts`
   artifact bundle. Note the workflow **run id** and the **git SHA**.
   Known gap: no workflow in this repo uploads `release-artifacts` yet
   (the contract build uploads `soroban-contract-wasm`); until a producer
   is wired, the bundle must come from a run that uploads that name, and
   the manifest binds the bundle to the operator-supplied SHA — it does
   not prove build provenance. Treat the run id + SHA pair as the
   provenance record and verify it in the Actions UI before promoting.
2. Promote to staging: run **Promote release artifacts** with
   `target_environment=staging`, the run id, and the git SHA. The workflow
   downloads the bundle, creates the manifest (`build -> staging`),
   verifies every checksum, and retains the verified bundle as
   `promotion-bundle-staging`. NOTE: the workflow verifies and retains;
   it does not yet run an environment deploy command — deployment of the
   verified files is still operator-run until that step is wired. The run
   summary prints the **manifest digest** — keep it for step 3.
3. Test in staging. Before bring-up, the staging guard must pass against
   the environment's own (never committed) env file:

   ```bash
   node deploy/payment-pacts/staging/validate-staging.mjs --env .env.staging
   ```

4. Promote to production: run the workflow again with
   `target_environment=production`, the same run id and git SHA, and
   `staged_manifest_digest` set to the digest from step 2. The workflow
   refuses unless the artifact set is exactly the one staging accepted,
   an approval record exists (the dispatching operator), and the
   `production` environment's required reviewers approve the deploy job.

Re-running a promotion with the same inputs is idempotent: the same bytes
produce the same manifest and digest.

## Configuration

- Repository settings → Environments: create `staging` and `production`.
  On `production`, enable **required reviewers** and restrict deployments
  to the `main` branch. The workflow cannot bypass these rules.
- No secrets are needed by the verify job. Environment secrets belong to
  the deploy step of each environment only, never to the manifest or logs.

## Failure modes (all fail closed)

| Symptom | Meaning | Operator action |
| --- | --- | --- |
| `Checksum mismatch for <file>` | Artifact differs from the tested build (rebuild, tamper, partial download) | Do not force it. Re-run the build/test workflow, promote the fresh bundle from staging again |
| `Artifact missing` / `Unlisted file` | Bundle is incomplete or polluted | Re-upload the bundle from the build run; never hand-edit a bundle |
| `Illegal promotion build -> production` | Staging was skipped | Promote to staging first, test, then production |
| `does not match the manifest staging accepted` | Production bundle ≠ staged bundle | Use the same run id/SHA as the staging promotion, or re-stage the new bundle |
| `requires an approval record` / digest missing | Production inputs incomplete | Re-dispatch with `staged_manifest_digest` from the staging run summary |
| Deploy job waiting | Environment protection (required reviewers) | A reviewer approves in the Actions UI; this is the second approval gate |
| Manifest digest mismatch | Manifest file was altered after creation | Discard it; the workflow regenerates it from the bundle |

## Operator recovery

- **Bad deploy in staging:** nothing to roll back in production. Fix,
  rebuild, re-promote to staging; the old bundle is simply never promoted.
- **Bad deploy in production:** promote the previous known-good bundle
  (its run id, SHA, and staged digest) through the same workflow — it is
  already checksummed and was already staged. For contract-level rollback
  use the manual rollback workflow; for data, see
  `deploy/payment-pacts/BACKUP_AND_RECOVERY.md`.
- **Lost manifest digest:** re-run the staging promotion for the same
  bundle; the digest is deterministic and printed in the run summary.

## Validation

```bash
node --test scripts/ci/promotion-manifest.test.mjs
node scripts/ci/promotion-manifest.mjs create --git-sha <sha> \
  --from build --to staging --root <artifact-dir> --out manifest.json <files...>
node scripts/ci/promotion-manifest.mjs verify --manifest manifest.json \
  --root <artifact-dir> --to staging
```

---

# Operational runbooks

## Dispute queue and escalation alerts (PACT-139)

`backend/src/services/disputeQueue.ts` is the operator work list for
disputes, replacing manual database intervention:

- Disputes are enqueued idempotently by dispute id (indexer replays are
  safe) and listed severity-first, oldest first.
- Only allowlisted operators may assign/resolve; everyone else fails
  closed. Re-assignment to the same operator and repeat resolution are
  idempotent no-ops, so retries are safe.
- `sweep(now)` escalates unattended disputes past their severity threshold
  (default: critical 15 min, high 1 h, normal 24 h, low 72 h) and emits an
  alert per escalation, re-alerting every 30 min until attended. Run the
  sweep on a timer (e.g. every minute) from the backend worker.
- Alert payloads carry only dispute/pact ids, severity, age, and threshold
  — never claim contents, evidence, or personal data — so they are safe to
  send to a pager or chat webhook. A failing alert sink does not stop the
  sweep or lose the escalation.

Recovery: if the queue process restarts, re-enqueue open disputes from the
indexer (idempotent) and resume sweeping; escalated-but-unattended items
re-alert on the next sweep after the re-alert interval.

## Storage TTL and archival operations (PACT-141)

Commitment entries are persistent Soroban storage. Writes bump their TTL
(threshold ≈14 days, extend to ≈30 days), but a long-lived pending pact
with no writes can still be archived, after which its parties cannot read
or act on it until it is restored.

- `extend_commitment_ttl(id) -> bool` — permissionless, idempotent. Anyone
  (indexer, operator, a party) may pay the fee. Returns `true` when a live
  entry was bumped, `false` only for a non-existent id. Never panics on a
  missing id. Emits `cmtrstr` (id + outcome, no claim data). Each call also
  bumps the registry instance TTL.
- `extend_commitments_ttl(ids) -> u32` — batch archival sweep; skips
  missing ids, returns how many input occurrences found a live entry
  (duplicates count per occurrence; verify final lifetimes on-ledger).
- To unarchive an aged pact: submit a `RestoreFootprint` operation for the
  commitment key in its **own** transaction (a transaction carries at most
  one Soroban operation), confirm it, then re-simulate and invoke
  `extend_commitment_ttl(id)` in a second transaction.
- Reputation/trust-history entries have the equivalent
  `restore_reputation(address)` / `restore_trust_history(address)`.

Operator practice: the indexer watches `cmtrstr`/`reprstr` events and
near-expiry entries, and sweeps `extend_commitments_ttl` for pending pacts
before they archive, so users never lose the ability to act on a valid
pact.
