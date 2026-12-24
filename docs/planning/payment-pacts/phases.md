# Phases, budgets and execution gates

All allocations are proposed. Points measure issue complexity for the Wave program, not developer hours, dollars or guaranteed rewards. This plan reserves 200 points for existing #349; verify its actual Drips setting before publication.

| Phase     | Deliverable                                  |  Issues | 100-point | 150-point | 200-point | Total points |
| --------- | -------------------------------------------- | ------: | --------: | --------: | --------: | -----------: |
| 0         | Product rules and feasibility                |      12 |         3 |         6 |         3 |        1,800 |
| 1         | Shared foundations and compatibility         |      16 |         4 |         9 |         3 |        2,350 |
| 2         | Escrow integration and registry binding      |      24 |         2 |        10 |        12 |        4,100 |
| 3         | Wallets, authentication and transaction UX   |      16 |         3 |         8 |         5 |        2,500 |
| 4         | API, evidence, indexing and jobs             |      24 |         4 |        14 |         6 |        3,700 |
| 5         | Complete buyer, seller and resolver UI       |      24 |         5 |        14 |         5 |        3,600 |
| 6         | Verified history and developer integrations  |      16 |         3 |         8 |         5 |        2,500 |
| 7         | Operations, security and staging             |      12 |         2 |         5 |         5 |        1,950 |
| 8         | Gated private reputation extension           |       8 |         2 |         3 |         3 |        1,250 |
| 9         | Integrated validation and controlled release |       8 |         2 |         3 |         3 |        1,250 |
| **Total** |                                              | **160** |    **30** |    **80** |    **50** |   **25,000** |

## Delivery order

Phase numbers organize ownership and gates. Follow the individual dependency graph, not a requirement to complete unrelated work before starting another phase. The machine-readable topological order is in validation.json.

1. Phase 0: decide provider feasibility, money rules, identity model and the pilot audience. If the provider gate fails, stop affected downstream publication and revise the architecture.
2. Phase 1: establish exact types, tested ABI boundaries and a reproducible contributor environment.
3. Phase 2 and ready Phase 3 work: implement the selected settlement integration and wallet/session flows against agreed contracts.
4. Ready Phase 4 work: private agreement API, event projection, evidence and jobs. UI work can use contract fixtures, but integration acceptance requires working dependencies.
5. Phase 5: complete user journeys, including the resolver and failure/recovery paths.
6. Phase 6: build public history from verified paid outcomes, keeping legacy records distinct.
7. Phase 7 can begin as foundations stabilize; finish operational readiness before pilot release.
8. Phase 8 is an optional private-claim track. It must not block the core product and is off by default until independent review and device evidence pass.
9. Phase 9: integrated staging tests, security-review evidence, usability/pilot evaluation and a separately authorized release.

## Exit gates

- **Phase 0:** Signed-off lifecycle, credible buyer/seller evidence, provider compatibility and dispute policy.
- **Phase 1:** Reproducible development, exact types, consistent errors and authorization harness.
- **Phase 2:** Funding, approval, refund and disputes verified against pinned artifacts with conserved funds.
- **Phase 3:** Tested wallet matrix, secure sessions, transaction previews, resumable attempts and scoped fees.
- **Phase 4:** Private versioned agreements, canonical state projections, reliable jobs and evidence permissions.
- **Phase 5:** Mobile and accessible create-to-settlement journeys including failure and dispute paths.
- **Phase 6:** Opt-in profiles and receipts from paid outcomes with documented eligibility and SDK/CLI parity.
- **Phase 7:** Reproducible staging, monitoring, backups, key controls and staffed dispute operations.
- **Phase 8:** One holder-bound claim with authenticated roots, hostile-witness tests and explicit review gates.
- **Phase 9:** Real testnet journeys, independent review evidence, recovery rehearsal and explicit release approval.

## Existing issue and publication accounting

- PACT-059 retains [#349](https://github.com/LynxXProtocol/Pactum/issues/349); do not create another issue for that scope. The 159 other entries are candidate new issues.
- Proposed closures after approval: #300, #348, #350, #351, #352, #353, #354 and #355. Check assignees and open PRs before closure; link replacements and preserve useful contributions.
- #349 currently depends on #300 and #348. Amend its dependency references and acceptance context before activating new work. Its warning behavior remains required.
- At a 200-point #349 allocation: new issues total 24,800 plus retained 200 = 25,000. If #349 stays at the screenshot allocation of 100: combined 24,900, leaving 100 unallocated. Do not silently reclassify it through GitHub labels.
- Read live Drips active issue allocation again before adding Wave labels; publishing a GitHub issue and enrolling it in a Wave are separate operations.
- If a contributor has already implemented an item, review/reuse the work rather than award a duplicate issue. Audit current PRs again at publication time.

## Wave-sized work and review capacity

Begin with the ready Phase 0 tasks, then activate only tasks whose interface and authority decisions are settled. A working cap of 10–20 concurrent assigned issues is a starting operational proposal, not a Drips rule. Permit fewer if contract/security review capacity is limited. Avoid assigning multiple contributors overlapping ownership of the same transaction or custody boundary.

Each issue includes why, concrete scope, two or more checkable acceptance requirements, starting paths, exclusions, dependencies, validation and points. A contributor must be able to finish the assigned scope in one Wave. If an item proves larger, re-scope it before assignment; do not require someone to complete an entire audit or recovery system for a fixed points label. Material scope revisions require updating dependent issues and totals.

Small issues are bounded, useful outputs. Medium issues implement a defined feature or integration step with known prerequisites. High issues involve trust boundaries, challenging state/authority behavior or adversarial integration. The 30/80/50 mix is a proposed allocation, not a license to misprice an item to preserve arithmetic.

Illustrative throughput only: 20 completed issues per Wave takes about 8 Waves for 160; 30 takes about 6. Calendar duration depends on Wave schedules, staffing, dependencies, provider decisions and review. No three-month launch promise follows from the points budget. Independent audits, unresolved findings and operating services are outside any implied point-to-cash estimate.

## GitHub organization

The first 30 approved 100-point briefs are published as #361–#390, all 80 approved 150-point briefs are published after that batch through #472, and the 49 new 200-point briefs are published after #472 (the latest is #521). #349 remains the retained existing 200-point allocation. They are organized with:

- a `project: payment-pacts` label;
- one `phase: ...` label and the matching Phase 0–9 milestone;
- one `workstream: ...` label (`docs`, `frontend`, `backend`, `sdk`, `api`, `ops`, `testing`, and so on);
- `ready` or `dependency-gated` status labels.

The custom `points: 100` label is intentionally not used. The issue body still states the proposed complexity so contributors can judge the scope, while the actual Drips/Wave complexity remains managed by the program. `Stellar Wave` is not added by this project setup; #349 remains the retained existing issue.

The 200-point briefs must use the same structure and metadata when published: problem and expected outcome, concrete scope, non-goals, files and implementation guidance, dependencies, edge cases, definition of done, validation evidence and pull-request requirements. Phase milestones are tracking containers and must not duplicate reward allocations.

## What this plan does not prove

The analysis and backlog have been checked for arithmetic, unique identifiers/titles and a valid dependency graph. Application tests, security audit, provider conformance, user interviews and mainnet rollout remain implementation deliverables. A scoped release can be covered by this roadmap; unexpected audit findings or a rejected provider integration can require a revised plan rather than an artificial guarantee that every future requirement fits 160 issues.
