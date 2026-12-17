# Payment Pacts funded-agreement validation

- Dataset: payment-pacts-funded-agreement-walkthroughs-synthetic
- Evidence class: `synthetic`
- Decision: **change**
- Mechanics decision: **proceed**
- Reason: `synthetic_evidence_requires_real_validation`

## Observed results

| Metric | Value |
| --- | --- |
| Walkthroughs | 5 |
| Consented walkthroughs | 5 |
| Excluded for missing consent | 0 |
| Roles covered | buyer, seller |
| Both roles covered | yes |
| Completed tasks | 4 |
| Completion rate | 0.8 |
| Reservation objections raised | 3 |
| Reservation objections resolved | 3 |
| Reservation objections unresolved | 0 |
| Integrity contradictions | 0 |

## Pre-registered criteria

| Criterion | Requirement | Result |
| --- | --- | --- |
| Consented walkthroughs | >= 5 | pass |
| Role coverage | both buyer and seller | pass |
| Unresolved reservation objections | 0 | pass |
| Completion rate | >= 0.8 | pass |
| Synthetic evidence | cannot yield proceed | pass |

## Walkthroughs

| ID | Roles | Consent | Reservation | Objection | Task |
| --- | --- | --- | --- | --- | --- |
| w-001 | buyer, seller | both | reserved | none | completed |
| w-002 | buyer, seller | both | reserved | cost_of_reservation (resolved) | completed |
| w-003 | buyer, seller | both | reserved | unclear_release_conditions (resolved) | completed |
| w-004 | buyer, seller | both | reserved | liquidity_constraint (resolved) | completed |
| w-005 | buyer, seller | both | reserved | none | partially_completed |

## Decision rationale

Evidence is synthetic; it validates mechanics but cannot establish real demand.

The decision is based only on the supplied fixtures and the criteria above. It reports observed task completion and objection handling; it does not infer or claim demand.

## Mechanics versus demand

The funded-agreement flow behaved correctly end to end in these walkthroughs (consent, reservation, objection handling, and observed completion).

Because the evidence is synthetic, the product decision is to run consented real-world walkthroughs before treating this as demand. Perfect synthetic mechanics would not justify a proceed claim.

## Compatibility and scope

This harness changes no application, protocol, contract, or API behavior. Existing commitment states and callers remain untouched. The funded-agreement model here is a validation fixture and decision contract only; it does not alter `contracts/registry` or any backend route.

## Reproduce

Run from the repository root:

```sh
node docs/product/payment-pacts/validate.mjs
```

This run processed the dataset passed via `--fixtures` and wrote `decision.json` and `decision.md` to the harness directory. The default command above reproduces the committed synthetic dataset.

Run the automated checks:

```sh
node --test docs/product/payment-pacts/validate.test.mjs
```
