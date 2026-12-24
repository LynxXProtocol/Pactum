# Pactum payment-pact development proposal

Status: REVIEW DRAFT — 15 December 2026. No GitHub issues have been created or closed by this planning work.

## Verdict

Build shareable, funded agreements for freelancers and their clients on Stellar. The user flow is: draft terms → client accepts → client funds → seller submits work → client approves → funds settle → an evidence-backed receipt and optional public history are available. Launch with one buyer, one seller, one supported asset per network, and one payment release. Existing registry commitments remain distinguishable from paid agreements.

This is a credible product direction, not validated product-market fit. Payment escrow already exists in the ecosystem. Pactum's proposed differentiation is the complete agreement-to-payment experience and a portable, accurately qualified record of completed work. A paid transaction does not prove work quality or that two wallets represent independent people.

## Deliverables in this folder

- `analysis.md`: current code findings, research, reuse decisions, and unresolved release gates.
- `architecture.md`: proposed product rules, trust boundaries, state model, data model, and release criteria.
- `backlog.md`: all 160 issue briefs with scope, dependencies, acceptance criteria, validation and points.
- `backlog.csv` and `backlog.json`: machine-readable planning exports; these do not publish issues.
- `phases.md`: phase totals, sequencing, exit gates and publishing rules.
- `existing-issues.json`: read-only snapshot of the nine existing open GitHub issues.
- `validation.json`: checks of the planning artifacts (not application tests).

## Budget and existing issues

The proposal contains 160 planning slots: 30 × 100, 80 × 150, and 50 × 200 = 25,000 points. One slot retains GitHub #349; the other 159 are candidate new issues. #349 is conservatively reserved at 200 because it carries a High label. The provided screenshot showed 100 points allocated; a GitHub label alone does not establish the live Drips allocation. If it remains at 100, the combined total is 24,900 and 100 stays unallocated. Do not inflate another issue to consume it.

Following the user's direction, retain #349 and propose closing #300 and #348, #350–#355 as superseded after plan approval. Preserve useful existing code and contributor attribution. Update #349's obsolete dependencies before activating it. No contributor work, PR, or issue is automatically deleted. Check assignments and linked PRs at publication time and record replacement links in closure explanations. Publishing those explanations will be part of the separately approved GitHub issue operation.

The official Drips budget is a cap on active issue points **per Wave**, not lifetime development funding. Resolved work drops out after the Wave; unresolved work carries over. We nevertheless keep this entire proposed roadmap within the user's 25,000-point planning envelope. Do not activate all 160 issues at once. Source: [Drips points budgets](https://docs.drips.network/wave/maintainers/points-budgets/).

## Recommended release boundary

Phases 0–7 deliver the core product and operational readiness. Phase 8 is a gated private-reputation extension; it must not delay an otherwise ready core release. Phase 9 validates and releases the approved feature set. Passkeys remain gated until recovery and escrow compatibility are demonstrated; existing Stellar wallets provide the initial path. Mainnet money movement requires deployed-code security review, complete refund/dispute flows and an operational resolver. Completion of GitHub issues alone is not an audit or launch authorization.

Exclude EVM bridging, general-purpose agent payments, lending/guarantees, pooled savings, recurring debits, multiple currencies, yield, full freelance marketplace discovery, and multi-release escrow from this first roadmap. Keep their existing experimental modules isolated. The product can grow after real users demonstrate repeat use.

## Decisions to review before publishing

1. Approve the freelancer/client audience and single-release first product.
2. Approve Trustless Work as the integration candidate, subject to the blocking capability/security prototype. If it cannot meet the agreed semantics, re-plan the escrow phase before issue publication; a custom custody implementation is not silently included in this budget.
3. Approve explicit approval or resolution as the payout trigger; no payout just because the client is silent. Review timeouts escalate to a named resolver rather than imply delivery quality.
4. Name the dispute operator, jurisdiction, fees, response targets and unavailable-resolver fallback before real funds. Exact policy is a product/legal decision, not something an SDK supplies.
5. Approve the existing-issue cleanup and reconcile #349's actual Drips points.
6. Confirm who can review Rust/money-moving changes and how many contributors can be supported per Wave.

The total is a reviewable scope allocation, not a claim that 160 issues can be completed in one Wave. No completion dates or guaranteed reward amounts are asserted.
