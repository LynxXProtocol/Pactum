# @pactum/settlement

Deterministic, fail-closed domain logic for the Pactum payment-pact settlement
layer. Server-side only (digests use `node:crypto`), with no network, database or
wallet assumptions: callers inject a pact reader, a policy reader and a clock, so
every rule is reproducible against a fixed testnet fixture.

This package implements PACT-034 ([#409](https://github.com/LynxXProtocol/Pactum/issues/409)),
_Submit delivery commitments with immutable versions_.

It also exposes:

- `ExactAmountFunding` for PACT-032 ([#408](https://github.com/LynxXProtocol/Pactum/issues/408)).
- `ReleaseAuthorizer` for PACT-035 ([#483](https://github.com/LynxXProtocol/Pactum/issues/483)), binding buyer approval to accepted terms (`termsDigest`), the latest immutable delivery revision, and verified provider role mapping before releasing funds.

For PACT-032, `ExactAmountFunding` requires both parties' accepted-terms record to match the pact's
canonical digest, resolves the pinned policy, reserves an idempotency key, checks
that the bound escrow starts empty, deposits the pact's exact smallest-unit
amount, and verifies the credited escrow balance before returning a receipt.
The receipt store must be durable and atomic across workers. An ambiguous chain
submission intentionally leaves its reservation in place for reconciliation;
retrying cannot submit a second deposit. The escrow interface is the agreed
PACT-031 boundary: it must bind address and asset to the pact, honor the supplied
idempotency key on the chain, and return only after transaction success. This
package does not independently sign transactions or infer accepted terms.

## Why it exists

Before this change the repo could create a commitment with a `terms_hash` and a
`due_at`, attest an outcome, and dispute it — but there was no delivery record at
all. A seller's "delivery" existed only as an off-chain claim, and a buyer's
approval had nothing to bind to. That left two holes:

1. A seller could swap the artifact after the buyer looked at it, and the
   approval would still be treated as covering the new bytes.
2. Nothing stopped a "delivery" from being recorded against an unfunded or
   already-settled pact, which lets a receipt exist for work nobody paid for.

## What it does

`DeliveryLedger` is an append-only record of delivery revisions with a hard
approval gate.

```ts
import { DeliveryLedger, FixedClock } from '@pactum/settlement';

const ledger = new DeliveryLedger({ pacts, policies, clock });

const { revision } = ledger.submitDelivery({
  pactId: 'pact-fixture-0001',
  actor: sellerAddress, // must be pact.seller
  expectedRevision: 1, // optimistic concurrency: 1-based
  content: artifactBytes, // Uint8Array or UTF-8 string
  evidence: evidenceBundle,
  idempotencyKey: 'delivery-attempt-1',
  declaredContentDigest: clientComputedDigest, // optional, verified
});

ledger.approveDelivery({
  pactId: revision.pactId,
  actor: buyerAddress, // must be pact.buyer
  revision: revision.revision, // must be the latest revision
  contentDigest: revision.contentDigest, // must match the stored digest
});

ledger.assertSettlementApproved(revision.pactId); // throws unless approved
```

### Rules

- **Seller authorization.** Only `pact.seller` may submit a revision
  (`SELLER_ROLE_REQUIRED`, 403). Only `pact.buyer` may approve
  (`BUYER_ROLE_REQUIRED`, 403).
- **Reject before funding.** `draft`, `awaiting_funding` and `funding_pending`
  are rejected with `PACT_NOT_FUNDED` (409), carrying the offending state.
- **Reject after settlement.** `released`, `refunded` and `cancelled` are
  rejected with `PACT_ALREADY_SETTLED` (409). A `frozen` or `closed` lifecycle
  is rejected with `PACT_FROZEN` / `PACT_ALREADY_SETTLED`.
- **Immutable revisions.** Every recorded revision is deep-frozen and the
  revision list is append-only. Revision `N` keeps its own content digest and
  points at `previousRevision` / `previousContentDigest`, so history is walkable
  and cannot be rewritten.
- **Digests are the identity of the work.** The content digest is sha256 over the
  exact received bytes, lowercase hex. A client-supplied
  `declaredContentDigest` that disagrees with the bytes is rejected with
  `DIGEST_MISMATCH` (422). Evidence has its own digest, recorded in the same
  revision.
- **Optimistic concurrency.** `expectedRevision` must equal
  `latest.revision + 1`; otherwise `REVISION_CONFLICT` (409) returns
  `currentRevision` and `nextRevision` so the client can reload and retry.
- **Idempotent retries.** An `idempotencyKey` (scoped per pact) replays the
  original receipt with `duplicate: true` and appends nothing. Reusing a key for
  different bytes is rejected with `IDEMPOTENCY_KEY_REUSED` (409). Replay is
  answered before state checks, so a network retry that arrives after settlement
  still returns the original receipt instead of a spurious "already settled".
- **Revision limit.** The accepted policy's `revisionLimit` caps revisions
  (`REVISION_LIMIT_EXCEEDED`, 409).
- **Approval binds to one revision + digest.** Approving a superseded revision is
  `STALE_REVISION` (409), and approving a digest that is not the stored one is
  `DIGEST_MISMATCH`. `getSettlementApprovalState` reports `no_delivery`,
  `awaiting_approval`, `approved` or `approval_stale`; only `approved` settles.

### Diagnostics without private data

Every rejection is a `SettlementError` with a stable `code`, an HTTP `status`,
and a `details` bag holding ids, revision numbers, digests and timestamps only.
Artifact bytes, terms content and wallet material never appear in `details` or
in the emitted audit events (`delivery.revision_recorded`,
`delivery.revision_duplicate`, `delivery.approved`, `delivery.approval_duplicate`,
`delivery.approval_invalidated`).

## Compatibility

- Additive: no existing module, contract entry point or SDK signature is changed.
  The package is new and is wired into the root workspace list.
- On-chain `commitment` shape is untouched; `dueAt` is read from the canonical
  registry value rather than re-derived.
- `REVISION_CONFLICT` / `STALE_REVISION` are 409s, so existing clients treat them
  as a retryable conflict rather than a hard failure.

## Delivery-deadline escalation (PACT-040 / #410)

`DeadlineEscalation` handles a seller who never delivers, or never gets approval,
past the pact's due time.

```ts
const escalation = new DeadlineEscalation({ pacts, policies, delivery, clock });

escalation.assess(pactId); // read-only: eligibility, window, delivery state
escalation.open({ pactId, actor: buyer, remedy: 'refund' }); // buyer only
escalation.withdraw({ pactId, actor: buyer }); // reversible, buyer only
```

The escalation window is `pact.dueAt + acceptedPolicy.deadlineGraceSeconds`.
`dueAt` is the canonical registry value; the grace comes from the exact policy
version the parties accepted, so a later policy bump cannot lengthen or shorten a
window after the fact.

Eligibility is derived, never asserted by the caller:

| Eligibility        | Meaning                                                                               |
| ------------------ | ------------------------------------------------------------------------------------- |
| `not_due`          | still inside the grace window; `nextEvaluationAt` names the flip                      |
| `eligible`         | past the window with no buyer-approved delivery                                       |
| `delivered`        | the buyer approved the latest revision, late or not                                   |
| `not_funded`       | nothing in escrow, so nothing to refund or dispute                                    |
| `settled`          | funding state is terminal (`released`, `refunded`, `cancelled`) or the pact is closed |
| `frozen`           | a PACT-038 dispute freeze is already in effect                                        |
| `invalid_due_time` | the canonical due time is unusable; fail closed, never guess                          |

Two behaviours are deliberate:

- **No automatic fund movement.** An escalation records the buyer's requested
  remedy (`refund` via the PACT-031 escrow binding, or `dispute` via PACT-038)
  and nothing else. It never signs, releases, refunds or transfers; the record
  carries no `txHash`/`refundedAt`/`releasedAt`. Execution stays with those
  boundaries and their own authorization.
- **No automatic reputation effect.** `reputationEffect` is always `'none'`.
  A missed deadline is a fact, not an adjudication: reputation must only change
  from an adjudicated outcome, so a buyer cannot farm standing by opening
  escalations and a seller is not penalised before an outcome exists.

Rejections are fail-closed (`DEADLINE_NOT_ELAPSED`, `ESCALATION_NOT_AVAILABLE`,
`NO_SUPPORTED_REMEDY`, `BUYER_ROLE_REQUIRED`, `UNSUPPORTED_NETWORK`,
`UNSUPPORTED_ASSET`), retries are idempotent per `(pact, remedy)` while an
escalation is open, and a withdrawal keeps the attempt in history so a reopen
appends attempt 2 rather than rewriting attempt 1.

## Buyer approval and release authorization (PACT-035 / #483)

`ReleaseAuthorizer` enforces the trust boundary between PACT-032/PACT-034 state and on-chain escrow release:

```ts
const authorizer = new ReleaseAuthorizer({
  pacts,
  policies,
  acceptedTerms,
  delivery,
  disputes,
  provider,
  signer,
  clock,
});

const { authorization } = await authorizer.authorizeRelease({
  pactId,
  actor: buyerAddress,
  termsDigest,
  revision,
  contentDigest,
  idempotencyKey: 'auth-1',
});

const { receipt } = await authorizer.executeRelease({
  pactId,
  actor: buyerAddress,
  authorizationId: authorization.authorizationId,
  idempotencyKey: 'exec-1',
});
```

### Invariants & failure/recovery semantics

- **Terms + delivery + role binding:** `authorizeRelease` binds `termsDigest`, `revision`, `contentDigest`, `evidenceDigest`, `policyId@version`, `escrowAddress`, `network`, `asset`, `amount`, and `ProviderRoleMapping` (`buyerAddress`, `sellerAddress`, `releaseAuthority`, `roleMap`). Swapped, colliding, or missing provider roles fail closed (`PROVIDER_ROLE_MISMATCH`, 403).
- **Disputed / changed delivery invalidation:** Submitting a newer revision (`STALE_REVISION`) or opening a dispute (`PACT_FROZEN` / `DELIVERY_DISPUTED`) permanently invalidates any unconsumed `ReleaseAuthorization` (`APPROVAL_INVALIDATED`, 409) so old approvals can never release changed or disputed work.
- **Pre-sign transaction checks:** Before calling `ReleaseSigner.signRelease`, `executeRelease` verifies network passphrase, contract address, asset/issuer, exact funded balance (`PARTIAL_FUNDING` rejected), buyer-only signer authority, monotonic unconsumed sequence (`SEQUENCE_MISMATCH` / `REPLAY_DETECTED`), bounded timebounds (`TRANSACTION_TIMEOUT`), `payloadDigest` integrity (`MALFORMED_TRANSACTION`), and zero secret-seed leakage (`SECRET_MATERIAL_REJECTED`).
- **Outage recovery & fund conservation:** An ambiguous submission outage retains the `pending_submission` reservation and throws `PROVIDER_OUTAGE` (503). Callers invoke `reconcileRelease({ pactId, idempotencyKey })` to either confirm and complete the receipt (verifying event consistency and `postBalance === 0n`) or reset a definitively failed attempt to `failed_recoverable` for safe retry. Contradictory events or non-zero post-release balances quarantine the attempt (`CONTRADICTORY_PROVIDER_STATE` / `FUND_CONSERVATION_VIOLATION`).

## Dependency boundaries

Incomplete prerequisites are consumed through their agreed interface instead of
being re-implemented here:

| Dependency                                                                                  | Owner                  | Interface used here                               |
| ------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------- |
| PACT-031 ([#481](https://github.com/LynxXProtocol/Pactum/issues/481)) unique escrow binding | escrow binding adapter | `PactSnapshot.fundingState` / `escrowAddress`     |
| PACT-029 terms digest                                                                       | registry               | `PactSnapshot.termsDigest`                        |
| PACT-008 ([#405](https://github.com/LynxXProtocol/Pactum/issues/405)) dispute/launch policy | policy service         | `SettlementPolicy` resolved by id **and** version |
| PACT-038 ([#486](https://github.com/LynxXProtocol/Pactum/issues/486)) dispute freeze        | dispute service        | `PactSnapshot.lifecycle === 'frozen'`             |
| PACT-079 ([#430](https://github.com/LynxXProtocol/Pactum/issues/430)) delivery API commands | backend routes         | `DeliveryLedger` behind the route handlers        |

`tests/fixtures.ts` supplies deterministic stand-ins for each of these, with
pinned sha256 known-answer vectors so a failing expectation can be re-derived by
hand. No test touches the network.

## Development

```bash
cd packages/settlement
npm install
npm run typecheck   # tsc --noEmit
npm test            # vitest run
npm run build       # tsup (cjs + esm + d.ts)
```
