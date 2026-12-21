# Interpreting Pactum reputation history

This guide explains what Pactum's public reputation and completion-history data can
and cannot tell a reader. It is interpretation guidance, not a credit decision,
quality assessment, or guarantee about a future agreement.

## Start with the policy version

A reputation value is meaningful only with its source and policy version. Pactum has
several historical representations that must not be combined:

| Representation | What it summarizes | How to describe it |
| --- | --- | --- |
| Legacy contract reputation | Legacy fulfilled, late, and breached outcome counters; the contract's legacy score is time-decayed. | A legacy outcome summary, not paid-history eligibility. |
| Legacy ZK Trust Score | A 0–1000 score computed from the legacy fulfilled, late, and breached counters by `legacy-contract-outcomes-v0`. | A legacy score under that named model, not a current universal trust rating. |
| Paid-history summary | Final Payment Pact categories backed by verified evidence and evaluated under `pact-005.v1`. | An evidence-based completion-eligibility result with counts, requirements, and diagnostics. |

Do not compare the numeric values across these representations. They use different
inputs, ranges, and rules. In particular, a legacy attestation is not a paid receipt,
and legacy counters do not satisfy the paid-history completion requirements.

## What counts as a qualifying completion?

Under `pact-005.v1`, a record must be valid, belong to the queried subject, have
verified evidence of the category-appropriate kind, and not be self-dealing.

| Final category | Evidence and outcome | Counts toward qualifying completions? |
| --- | --- | --- |
| `paid` | Verified settlement receipt; positive paid amount, no refund, finalized on or before the due date. | Yes — on-time paid. |
| `late` | Verified settlement receipt; positive paid amount, no refund, finalized after the due date. | Yes — late. |
| `split_resolved` | Verified split-resolution evidence with both a positive payment and a positive refund. | Yes — split resolution, not an on-time payment. |
| `refunded` | Verified refund receipt for the full paid amount. | No. |
| `disputed` | Verified dispute record that remains unresolved. | No. |
| `cancelled` | Verified cancellation with no money movement. | No; cancellation is neutral, not a breach. |
| `legacy` | Legacy attestation. | No; shown separately and never treated as a paid receipt. |

Unverified evidence, mismatched evidence types, malformed records, subject mismatches,
self-dealing, invalid category terms, and conflicting duplicate pact IDs are rejected.
Identical duplicate records count once. Subjective ratings, reviews, and quality claims
are not part of the policy and do not improve or reduce a completion result.

## Read the sample-size requirements

Eligibility is a deliberately narrow threshold, not a ranking:

- At least **3 qualifying completed pacts** must be counted.
- Those completions must involve at least **2 distinct counterparties**.
- No more than **2 qualifying pacts per counterparty** contribute to the counted
  totals. Additional qualifying records remain visible in category totals but are
  excluded from the eligibility count.

The summary's `requirements`, `qualifying`, and `reasonCodes` fields explain the
threshold and any shortfall. An ineligible result can include
`insufficient_qualifying_history`, `insufficient_distinct_counterparties`, or both.
A reader should report the actual counts and reason codes rather than paraphrasing
ineligibility as poor performance.

Three qualifying pacts is a minimum evidence floor, not a statistically representative
sample. It does not establish a stable trend, predict future behavior, or make two
parties' experiences comparable. More records do not automatically mean better work;
the policy counts qualifying outcomes, not quality.

## Understand abuse limits and residual uncertainty

The policy includes specific safeguards:

- Self-dealing records are rejected before counting.
- Identical duplicate replays count once; conflicting records sharing a pact ID are
  rejected.
- The per-counterparty cap limits how much repeated activity with one party can
  contribute.
- Only records with verified, category-matched evidence can qualify.

These controls reduce simple forms of inflation; they do **not** prove that counterparties
are independent people or organizations. Two apparently distinct addresses may be
controlled by the same entity. The documented closed-ring fixture demonstrates that
a ring of two counterparties can still reach the minimum eligibility floor. Therefore
an eligible result is not proof that collusion is impossible.

The paid-history uncertainty envelope reports a coarse level and factors. Its best
level is `low`, never “certain”, because identity diversity remains unverified.
Threshold-edge results, cap exclusions, rejected records, and duplicate conflicts
raise additional uncertainty. Read those factors alongside eligibility; do not hide
them behind a single badge or number.

## What the public summary reveals

The public paid-history summary is address-scoped and contains the policy version,
eligibility, reason codes, requirements, aggregate category and qualifying counts, and
aggregate diagnostics. It does not return pact IDs, counterparty addresses, amounts,
timestamps, evidence references, private agreement terms, or quality claims.

Do not try to reconstruct private counterparties or agreement details from the
aggregate counts. Use the documented summary and uncertainty fields as published.

## What reputation must never be used to claim

A Pactum reputation or completion-history result does **not** establish:

- creditworthiness, ability to repay, financial stability, or suitability for lending;
- guaranteed delivery, honesty, safety, reliability, or future performance;
- the quality, fairness, or value of a party's work or services;
- that a party has no disputes, refunds, cancellations, or unreported history;
- that distinct counterparties are independent entities or that collusion is impossible.

Do not use this data as a standalone credit, employment, housing, insurance, or other
high-impact decision signal. A completion record describes a narrowly defined,
historical, evidence-backed outcome under a named policy. It is not an endorsement.

## Worked examples and implementation references

The deterministic examples in
[`backend/src/reputation/paid-history/fixtures.ts`](../../backend/src/reputation/paid-history/fixtures.ts)
cover eligible paid history, cancellations, split resolutions, self-dealing, repeated
counterparties, and legacy/refunded/disputed records. Synthetic collusion scenarios are
in
[`backend/src/reputation/paid-history/collusion.fixtures.ts`](../../backend/src/reputation/paid-history/collusion.fixtures.ts).

For the exact policy and public-field contract, see
[`docs/paid-history-reputation.md`](../paid-history-reputation.md). For the separate
legacy ZK score, see [`docs/zk-reputation-proofs.md`](../zk-reputation-proofs.md).

The paid-history policy and projection are documented code boundaries; do not assume
that every API route, storage integration, or end-user presentation is deployed merely
because this guidance exists. See the implementation status and dependencies in
[`docs/paid-history-reputation.md`](../paid-history-reputation.md).
