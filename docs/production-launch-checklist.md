# Production launch checklist (approved release gate)

Issue: PACT-157 / #472. Scope: the launch gate for the Pactum backend, and the
verification record for the two controls the gate depends on in this release:

- versioned payment receipts (PACT-082 / #433) — see "Receipt contract" below
- signed webhook delivery with bounded retries (PACT-086 / #438) — see "Webhook contract" below

Mainnet release is **out of scope**. Nothing in this document authorises a mainnet
deployment, a key ceremony, or a change to deployed configuration. It is the checklist
an approver signs, plus the evidence that was actually collected.

## 1. Approval record

| Field | Value |
| --- | --- |
| Release tag | `pactum-backend@<version>` (filled by the release manager) |
| Commit | the merge commit of the release PR |
| Network | `testnet` only |
| Approver (eng) | name + date |
| Approver (security) | name + date |
| Approver (ops) | name + date |

A release is **approved** only when every box in sections 2–7 is ticked on the release
commit, or the unticked box carries a named owner, a linked follow-up issue and an
approver signature. Silent exceptions are not approvals.

## 2. Build and test gates

- [ ] `npm ci` clean on the pinned Node version (repo `engines`: node `>=26.15.1 <27`, npm `10.9.9`)
- [ ] `npm run build` for every workspace package succeeds
- [ ] `tsc --noEmit` on `backend` exits 0
- [ ] `node --test` green for `backend` (unit + route tests)
- [ ] No new dependency with a known critical advisory (`npm audit --omit=dev`)
- [ ] `pnpm check` is not used: this repository is npm workspaces. The issue template
      mentions `pnpm`; the equivalent gates above are what CI actually runs.

Verification record for this change set (Node 20.20.2 sandbox, `--engine-strict=false`
to bypass the pinned engine, `--ignore-scripts`):

- [x] `packages/domain`, `packages/settlement` built
- [x] `backend` `tsc --noEmit` exit 0
- [x] `backend/src/routes/pacts/paymentReceipts.test.ts` 9/9
- [x] `backend/src/webhooks/webhooks.test.ts` 12/12
- [x] `backend/src/openapi/openapi.test.ts` passes
- [ ] Full `backend` suite: not run to completion in this sandbox (execution time); CI is
      the authoritative gate and must be green before approval

## 3. Configuration and secrets

- [ ] `NODE_ENV=production`, `LOG_LEVEL` set, `PORT` bound to the platform value
- [ ] Database URL points at the release database and requires TLS
- [ ] Every secret is delivered by the platform secret store, never in an image or repo:
      session signing key, database credentials, `PACTUM_WEBHOOK_SECRET_*`
- [ ] Webhook signing secrets are `whsec_` + at least 32 base64/hex characters; the
      placeholder strings (`changeme`, `secret`, `test`) are rejected at send time
- [ ] Secret rotation plan recorded: new secret appended, both signatures emitted for one
      full retry window (8 attempts), old secret removed
- [ ] `ALLOW_INSECURE_LOOPBACK` (or equivalent) is **unset** in production

## 4. Data and migrations

- [ ] Migrations are forward-only, re-runnable, and shipped separately from code that
      depends on them
- [ ] Migration dry-run against a production-shaped snapshot recorded with row counts
- [ ] Rollback = previous image + no destructive migration applied backwards
- [ ] Backups verified restorable within the last 7 days
- [ ] Outbox table (`outbox`/`job_outbox`) present with its indexes on `status`,
      `next_attempt_at` and `lease_expires_at`

## 5. Receipt contract (PACT-082 / #433)

- [ ] `GET /pacts/{pactId}/receipt` serves `schemaVersion: pact-payment-receipt.v1`
- [ ] `GET /pacts/{pactId}/receipt/versions` advertises the default and supported versions
      without authentication
- [ ] Unknown `version` query value or unsupported `Accept` media type answers 400
      `UNSUPPORTED_RECEIPT_VERSION`, never a v1 body
- [ ] Callers that are not seller/buyer/resolver get 404 (not 403): a receipt must not
      confirm that a pact exists
- [ ] Unsettled pacts answer 409 `RECEIPT_NOT_AVAILABLE` / `RECEIPT_NOT_FINAL`, never an
      empty or zeroed receipt
- [ ] `receiptId` recomputes from the response body (SHA-256 over canonical JSON without
      `receiptId`); a mismatch is treated as a corrupt receipt by clients
- [ ] Receipt bodies carry no private scope: `terms.title`, `terms.description`,
      `terms.metadata` and raw signatures are withheld and listed in
      `disclosure.withheldFields`
- [ ] Settlement totals reconcile (`released + refunded = agreed`, `released <= funded`,
      fees `<= released`) and every non-zero total has a matching transaction hash
- [ ] Responses are `Cache-Control: no-store`

Known gap to state plainly at approval: this tree has no settlement persistence, so the
route is mounted with an injected `loadSettlement` source that currently returns `null`.
Every pact therefore answers 409 until the settlement ledger adapter is wired. That is a
deliberate fail-closed default, not a shipped feature.

## 6. Webhook contract (PACT-086 / #438)

- [ ] Every delivery carries `Pactum-Signature: t=<unix>,v1=<hex hmac-sha256 of "t.body">`
- [ ] Delivery also carries `Pactum-Event-Id`, `Pactum-Delivery-Id`, `Pactum-Event-Version`
- [ ] Recomputed signature matches; a changed body or a changed `t` fails verification
- [ ] Timestamps older or newer than 300s are rejected as replays
- [ ] Rotation window verified: `v1` appears twice while two secrets are active
- [ ] Destinations are https only, no embedded credentials, no loopback/private/link-local
      /metadata hosts, ports 443/8443 only, hostname resolved and re-checked against
      reserved ranges
- [ ] 408/425/429/5xx retry with exponential backoff up to 8 attempts; other 4xx are
      retired immediately
- [ ] Exhausted deliveries land in the dead letter queue with redacted error text, status
      code and signature timestamp; replay preserves the original event id
- [ ] Delivery history is tenant-scoped and never contains the signing secret or the
      destination query string
- [ ] A domain write that fails leaves no queued webhook behind (enqueue happens in the
      same transaction)
- [ ] Receiver-side recipe published to partners: see "Verifying a delivery" below

## 7. Observability, rollback and on-call

- [ ] Request id and tenant id on every log line; receipts log `pactId`, `schemaVersion`,
      `outcome` only
- [ ] Signing secrets never logged; delivery history redacts errors
- [ ] Alerts: webhook dead-letter rate > 0.5% over 15m, outbox oldest pending age > 5m,
      receipt 5xx rate > 1%, auth 401 spike
- [ ] Dashboards show delivery outcomes (`delivered`, `retry_scheduled`, `dead_letter`)
- [ ] Rollback rehearsed on staging with the previous image
- [ ] On-call rotation named; incident channel and escalation path recorded

## 8. Post-deploy verification (first 30 minutes)

- [ ] `GET /health` 200
- [ ] A testnet pact reaches `accepted`; its receipt returns 200 with a deterministic
      `receiptId` on two consecutive reads
- [ ] A signed test delivery to the staging receiver verifies with the published recipe
- [ ] A forced 500 from the staging receiver produces a retry and then a delivered webhook
- [ ] Dead letter queue empty (or only pre-existing entries)

## Verifying a delivery

```ts
import { verifyWebhookSignature } from './backend/src/webhooks';

// headers: read the raw body bytes, not the parsed JSON.
const result = verifyWebhookSignature({
  header: req.headers['pactum-signature'] as string,
  body: rawBody,
  secrets: [process.env.PACTUM_WEBHOOK_SECRET!], // old secret too during rotation
});
if (!result.valid) return res.status(400).end();
// Dedupe on Pactum-Event-Id before applying the effect.
```

Failure codes returned by the verifier: `MISSING_HEADER`, `MALFORMED_HEADER`,
`SIGNATURE_MISMATCH`, `STALE_TIMESTAMP`.

## Sign-off

| Gate | Owner | Status |
| --- | --- | --- |
| Build and tests | eng | pending CI |
| Configuration and secrets | ops | pending |
| Migrations and backups | ops | pending |
| Receipt contract | eng | implemented, settlement adapter outstanding |
| Webhook contract | eng | implemented |
| Observability and rollback | ops | pending |

Nothing above has been deployed. This checklist is the artifact the approver signs; it is
not evidence that a release happened.
