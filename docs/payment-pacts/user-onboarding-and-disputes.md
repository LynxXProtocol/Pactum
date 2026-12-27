# Payment Pacts: user onboarding and dispute guide

**Audience:** nontechnical users, reviewers, support staff, and contributors
who need to understand the Payment Pacts journey without reading source code.

**Status:** Payment Pacts is under active development. The current demo is
simulated and non-financial. It runs on Stellar testnet. Do not treat it as
production-ready, and do not assume that an unimplemented feature protects
funds.

## What a Payment Pact is

A Payment Pact is a simple agreement between a buyer and a seller. It puts the
parties, the terms, and the next steps in one place. Both sides can follow the
work and understand how payment, refund, or a dispute is handled.

A pact moves through three ideas:

1. **Agree:** the buyer and seller understand who is involved and what is expected.
2. **Follow:** the pact tracks the work and its state, so both sides know what happens next.
3. **Resolve:** the buyer reviews a delivery. Supported payment, refund, or dispute
   paths depend on the integrated contracts and provider.

The commitment registry and indexer provide the foundation for a verifiable
history of recorded outcomes.

## Who is involved

| Role | What they do |
| --- | --- |
| Buyer | Creates or accepts the pact, funds it, reviews delivery, approves or disputes, and controls release. |
| Seller | Accepts or rejects the offer, submits delivery revisions, and may open a dispute. |
| Resolver | A designated, independent third party who allocates an outcome when a dispute is frozen. A resolver cannot be a pact party. |

## Setup

1. Connect a compatible Stellar wallet. Actions stay disabled until a wallet is connected.
2. Create a payment pact. Choose the parties, amount, asset, and deadline.
3. Wait for the seller to accept or reject the offer.
4. If accepted, fund the pact. Deposit exactly the accepted amount and asset.
5. Wait for the seller to submit a delivery.
6. Review the delivery and approve it, or open a dispute.

If the wallet disconnects, details stay visible but actions are disabled.
Reconnect the wallet to continue.

## Assets and amounts

- The accepted asset and amount are fixed when the buyer accepts the pact.
- The buyer must deposit exactly the accepted amount and asset. A partial deposit is
  not accepted as funded.
- Amounts are handled in exact integer units. No floating-point rounding is used.
- The enabled prototype uses native XLM only. XLM has no issuer address; its
  issuer field is null. Issued assets are not part of the enabled prototype.

## Funds custody

- Funds are held in escrow for the pact. The escrow address is fixed at
  acceptance.
- Funding, work approval, and dispute status are independent. `funded` does not
  mean delivered or approved.
- Money does not move when a dispute opens. A dispute freezes releases only.
- A funded pact can end in one of these ways:
  - Release: the buyer authorizes payment to the accepted seller.
  - Refund: the buyer receives the full escrow back.
  - Resolver allocation: the resolver splits the escrow between seller payout,
    buyer refund, and the accepted fixed fee.
  - Mutual cancellation: both parties agree to a full refund to the buyer with no fee.
- Terminal funding states cannot be reopened.

## Approvals

- The seller submits delivery revisions. Revisions are append-only and immutable.
- Each new revision makes earlier approval stale.
- Only the buyer can approve the latest revision.
- Approval is bound to the exact digest of that revision. Editing a revision is
  not possible after submission.
- Release requires the latest delivery to be approved and no competing
  cancellation or release.

## Fees

- The accepted policy includes a fixed fee. It is set at acceptance and does not
  change later.
- On a resolver allocation, the whole escrow is conserved:
  seller payout + buyer refund + accepted fixed fee = escrowed amount.
- Recipients are restricted to the accepted parties and the fee recipient.
- Mutual cancellation refunds the entire escrow to the buyer with no fee.
- No fee is implied by silence, a dispute, or a legacy status projection.

## Cancellation

- Mutual cancellation requires both buyer and seller to consent to the same
  current-state digest and the buyer refund destination.
- No release may be in progress during mutual cancellation.
- Mutual cancellation refunds the entire escrow to the buyer with no fee.
- The buyer can open or withdraw a deadline escalation. Opening or withdrawing
  an escalation changes neither escrow nor reputation.
- Escalation eligibility is derived from the canonical deadline plus the accepted
  grace window.

## Disputes and limits

- Who can open a dispute: buyer, seller, or the designated resolver.
- A dispute can only be opened when the pact is funded and active, and a
  distinct resolver is configured.
- A dispute cannot be opened without a resolver. This avoids funds being frozen
  with no authorized resolution path.
- A dispute freezes releases. It does not move funds.
- Only the designated resolver can resolve the dispute and allocate the outcome.
- The resolver cannot be a pact party.
- Dispute window for a funded pact with no delivery: a dispute opens after the
  delivery deadline. Before that, the gate rejects it with
  `DISPUTE_WINDOW_CLOSED`. The funded state has no upper bound.
- Dispute window for a submitted delivery: a dispute can be opened from
  submission until the delivery deadline plus the accepted dispute window.
  After that, the gate rejects it with `DISPUTE_WINDOW_CLOSED`.
- The prototype refund unlocks after the delivery deadline. An earlier refund
  attempt returns `REFUND_NOT_ELIGIBLE`.
- A deadline escalation is separate from a refund. It is available after the
  delivery deadline plus the accepted grace window. An earlier escalation
  request returns `DEADLINE_NOT_ELAPSED`.
- Release and mutual cancellation do not require a resolver.

## Who controls release

- The buyer controls release. Only the buyer can authorize or execute release.
- Release pays the accepted seller only.
- Release requires all of the following:
  - the pact is funded and active;
  - the latest delivery revision is approved;
  - no competing cancellation or release is in progress.
- The seller cannot release funds.
- The resolver allocates funds only during a frozen dispute.

## How to seek help

- Report a failed action with the safe support reference shown in the app. It
  links an intent to its transaction status without exposing pact IDs, parties,
  amounts, terms, or provider diagnostics.
- Public support lookup: `GET /api/v1/support/:supportId`.
- Operator diagnostics require `SUPPORT_OPERATOR_TOKEN` and are never public.
- For general questions, join the community Discord linked in
  [`CONTRIBUTING.md`](../../CONTRIBUTING.md).
- For bugs, open a GitHub issue with a clear description and reproduction steps.
- For security issues, follow [`SECURITY.md`](../../SECURITY.md). Do not open a
  public issue for a vulnerability.

## Screenshots and enabled features

The screenshots below match the currently enabled mobile prototype. The
prototype is deterministic and simulated; it is not a live financial flow.

- Create a pact: ![Create a pact](../design/screenshots/buyer-create-keyboard.png)
- Fund the pact: ![Fund the pact](../design/screenshots/buyer-fund-pending.png)
- Review and approve: ![Review and approve](../design/screenshots/buyer-approve.png)
- Open a dispute: ![Open a dispute](../design/screenshots/buyer-dispute.png)
- Refund after deadline: ![Refund after deadline](../design/screenshots/buyer-refund-expired.png)
- Seller accept: ![Seller accept](../design/screenshots/seller-accept.png)
- Seller submit: ![Seller submit](../design/screenshots/seller-submit.png)

## Validation

Run these commands from the repository root to check the walkthrough dataset
and the supporting package tests:

```sh
node docs/product/payment-pacts/validate.mjs
node --test docs/product/payment-pacts/validate.test.mjs
npm --prefix packages/domain run test
npm --prefix packages/settlement run test
```

These commands do not read this guide, so they can pass when the guide is out
of date. To check this guide, manually compare each statement with
[`docs/design/payment-pacts-mobile-flows.md`](../design/payment-pacts-mobile-flows.md),
[`docs/payment-pacts/lifecycle-and-money-rules.md`](./lifecycle-and-money-rules.md),
and [`frontend/src/lib/paymentPactFlow.ts`](../../frontend/src/lib/paymentPactFlow.ts).

## Compatibility notes

- This document describes behavior. It does not change any API, contract, or
  test.
- Accepted fields are immutable after acceptance. The accepted policy is resolved
  by its exact id and version.
- If a real funded-agreement feature is built later, it should expose explicit
  reservation, consent, objection, completion, release, and refund paths. It
  should not reuse dispute-specific storage.
