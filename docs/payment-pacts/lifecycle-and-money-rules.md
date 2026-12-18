# Payment Pact lifecycle and money rules

**Rule version:** `pact-002.v1`

This is the shared action/actor/state contract for Payment Pacts. The executable
decision model is `@pactum/domain`'s `evaluatePactAction`; the backend applies it
to draft and accepted-party mutation, while `@pactum/settlement` enforces its
funding and settlement boundaries. Registry `CommitmentStatus` remains a legacy
projection and is not an escrow balance or authorization source.

## Independent state dimensions

Funding, work approval, and dispute lifecycle are independent. `funded` does not
mean delivered or approved; `approved` alone is not proof of payment; `frozen`
blocks delivery and release but does not move funds. Only the exact terminal
provider receipt closes a funded money operation.

| Dimension | States | Rule |
| --- | --- | --- |
| Agreement | `draft`, `accepted`, `cancelled` | Seller edits terms and parties only while draft; buyer accepts the current version. |
| Funding | `draft`, `awaiting_funding`, `funding_pending`, `funded`, `released`, `refunded`, `cancelled` | Delivery, disputes, release, cancellation, and resolver allocation require `funded`; terminal funding states cannot be reopened. |
| Pact lifecycle | `active`, `frozen`, `closed` | Disputes freeze; final settlement closes. |
| Work approval | `no_delivery`, `awaiting_approval`, `approved`, `approval_stale` | Only approval of the latest immutable revision enables release. |

## Action and actor matrix

An unlisted role is rejected. All actions also require their stated current-state
conditions; an actor's role by itself never authorizes fund movement.

| Action | Authorized actor(s) | Required state and effect |
| --- | --- | --- |
| Edit terms | Seller | Draft only. |
| Change parties | Current holder of the target role; either party may assign an unconfigured resolver | Draft only. Acceptance freezes all accepted terms and party addresses. |
| Accept terms | Buyer | Draft; accepts the current version and its hash. |
| Fund | Buyer | Accepted, `awaiting_funding`, active. Deposit exactly the accepted amount and asset. |
| Submit delivery revision | Seller | Funded and active, below the accepted revision limit. Revisions are append-only. |
| Approve delivery | Buyer | Funded and active, a latest revision exists; approval is bound to its exact digest. |
| Authorize / execute release | Buyer | Funded and active, latest delivery approved, and no competing cancellation or release. Pays the accepted seller only. |
| Open dispute | Buyer, seller, or designated resolver | Funded and active, with a distinct configured resolver. Freezes releases; it does not move funds. |
| Resolve dispute / allocate outcome | Designated resolver | Funded and frozen. A resolver cannot be a pact party. |
| Open / withdraw deadline escalation | Buyer | Opening requires the canonical deadline plus accepted grace to have elapsed, an unapproved latest delivery, and an accepted remedy. Withdrawal changes no money state. |
| Consent / execute mutual cancellation | Buyer and seller | Funded and active; both consent to the same current-state digest and buyer refund destination; no release may be in progress. Refunds the entire escrow to the buyer with no fee. |

Actions reject terminal funding states, closed pacts, frozen pacts where an
active pact is required, and unauthorized actors. A resolver action with no
configured independent resolver fails closed. In particular, a dispute cannot
be opened without a resolver, avoiding funds being frozen with no authorized
resolution path. Release and mutual cancellation do not require a resolver.

## Accepted-field and money invariants

The following fields are immutable after acceptance:

`buyer`, `seller`, `resolver`, `termsDigest`, `amount`, `asset`, `network`,
`dueAt`, `acceptedPolicyId`, `acceptedPolicyVersion`, and `escrowAddress`.

The accepted policy is always resolved by its exact id and version. Missing or
mismatched snapshots reject the operation; current policy defaults never
retroactively alter an accepted pact. Delivery revisions may change work
evidence only; each new revision supersedes prior approval without editing
earlier revisions or accepted terms.

- **Insufficient funds:** the funding adapter must classify only a definitive
  pre-transfer buyer-balance rejection as `InsufficientFundingError`. It leaves
  escrow at zero, keeps funding at `awaiting_funding`, releases the retry
  reservation, and returns `INSUFFICIENT_FUNDS`. The same key may be retried
  after funds are available. An ambiguous submission keeps its reservation for
  reconciliation; a partial escrow credit is never accepted as funded.
- **Silence:** silence is not delivery or approval. Escalation eligibility is
  derived from canonical `dueAt` plus the accepted policy window. Opening or
  withdrawing an escalation changes neither escrow nor reputation. Refund or
  dispute execution still requires the owning settlement/provider boundary.
- **Revisions:** seller revisions are strictly increasing, bounded by the
  accepted policy limit, immutable, and digest-linked. A new revision makes
  earlier approval stale; only the buyer can approve the latest revision.
- **Refunds and cancellation:** resolver allocations are non-negative and
  conserve the entire escrow amount: seller payout + buyer refund + accepted
  fixed fee = escrowed amount. Recipients are restricted to the accepted
  parties/fee recipient. Mutual cancellation is a separate, unanimous
  full-refund path with zero fee. No refund is implied by silence, a dispute,
  or a legacy status projection.
- **Resolver absence:** no party or system actor substitutes for a missing
  resolver. Opening a dispute is rejected before the provider is called.

## Dependency boundaries and compatibility

PACT-031 owns escrow binding, chain balance and provider transaction evidence;
PACT-008 owns accepted policy content. This contract consumes those interfaces
and does not implement a replacement escrow or policy store. The Registry's
legacy status mapping remains unchanged; refund and cancellation still do not
project as successful legacy completion.

The lifecycle/action semantics are versioned as `pact-002.v1`, separate from
the frozen `pact-009.v1` DTO and legacy route shapes. The behavioral correction
is that accepted role changes now return the existing `PACT_FROZEN` conflict.
Settlement adds the additive `INSUFFICIENT_FUNDS` error code. These rules do not
require private agreement data, wallet secrets, or production credentials.

## Deterministic validation

From the repository root:

```powershell
npm run test --workspace=packages/domain
npm run typecheck --workspace=packages/domain
npm run test --workspace=packages/settlement
npm run typecheck --workspace=packages/settlement
npm run test:pacts --workspace=backend
```

The model tests enumerate every action/actor pair and exercise permitted and
forbidden state transitions. Funding and resolver tests use synthetic fixtures
and do not submit network transactions.
