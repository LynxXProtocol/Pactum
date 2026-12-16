# @pactum/settlement

Deterministic, fail-closed domain logic for the Pactum payment-pact settlement
layer. Server-side only (digests use `node:crypto`), with no network, database or
wallet assumptions: callers inject a pact reader, a policy reader and a clock, so
every rule is reproducible against a fixed testnet fixture.

This package implements PACT-034 ([#409](https://github.com/LynxXProtocol/Pactum/issues/409)),
_Submit delivery commitments with immutable versions_.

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
