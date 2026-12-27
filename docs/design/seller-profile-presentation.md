# Seller profile and sample-size presentation (PACT-123 / #455)

This document covers the seller-facing public profile that presents **policy-verified
paid-history counts, sample-size eligibility, repeated-client caps, freshness,
limitations, uncertainty, and legacy/self-attested data**. Verified counts and legacy
data are rendered in separate, visually distinct sections and are never summed.

## Where it lives

| Layer                                                                 | Location                                                                                                                                                                                   |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Primary feature module                                                | [`frontend/src/features/pacts/`](../../frontend/src/features/pacts/README.md)                                                                                                              |
| Types and contract constants                                          | [`sellerProfileTypes.ts`](../../frontend/src/features/pacts/sellerProfileTypes.ts)                                                                                                         |
| Parser, privacy guard, PACT-119 derivation, HTTP transport            | [`sellerProfileApi.ts`](../../frontend/src/features/pacts/sellerProfileApi.ts)                                                                                                             |
| Pure view-model derivation                                            | [`sellerProfilePresentation.ts`](../../frontend/src/features/pacts/sellerProfilePresentation.ts)                                                                                           |
| Workflow reducer (load/refresh/stale/error phases)                    | [`sellerProfileWorkflow.ts`](../../frontend/src/features/pacts/sellerProfileWorkflow.ts)                                                                                                   |
| Deterministic fixtures and fixture transport                          | [`sellerProfileFixtures.ts`](../../frontend/src/features/pacts/sellerProfileFixtures.ts)                                                                                                   |
| Accessible panel (`SellerProfileView` + default `SellerProfilePanel`) | [`SellerProfilePanel.tsx`](../../frontend/src/features/pacts/SellerProfilePanel.tsx)                                                                                                       |
| Host page, lookup form, wallet fallback, `/seller/:address`           | [`frontend/src/App.tsx`](../../frontend/src/App.tsx) (`#nav-seller-profile`, `#page-seller-profile`)                                                                                       |
| Host Module Federation expose                                         | [`frontend/vite.config.ts`](../../frontend/vite.config.ts) (`./SellerProfilePanel`)                                                                                                        |
| Dashboard remote integration                                          | [`frontend-dashboard-remote/src/ReputationDashboard.tsx`](../../frontend-dashboard-remote/src/ReputationDashboard.tsx), [`remotes.d.ts`](../../frontend-dashboard-remote/src/remotes.d.ts) |
| Responsive capture script                                             | [`frontend/scripts/capture-seller-profile.mjs`](../../frontend/scripts/capture-seller-profile.mjs)                                                                                         |
| Screenshots                                                           | [`docs/design/screenshots/`](./screenshots/) (`seller-profile-*.png`)                                                                                                                      |

## User workflow and surfaces

1. **Host Seller Profile page.** Sidebar **Lookup & Profile -> Seller Profile** opens
   `#page-seller-profile`. Enter a public Stellar seller address (56 characters,
   starts with `G`) and press **Load seller profile**. Invalid form input produces an
   inline `role="alert"` and does not fetch. The form is labelled
   (`#seller-address-input`, `#seller-profile-submit`) and the URL updates to
   `/seller/:address`; the route is restored on reload/popstate.
2. **Connected-wallet fallback.** If no explicit lookup address is set and a wallet is
   connected, the panel loads the connected wallet's public address and tells the user
   so. **Use connected wallet** performs an explicit lookup for that address;
   **Clear lookup** drops the explicit lookup and falls back to the wallet (or the
   wallet-disconnected state when no wallet is connected).
3. **Dashboard remote.** `ReputationDashboard` renders the host-exposed
   `host/SellerProfilePanel` for its active address, so the dashboard lookup and the
   dedicated Seller Profile page use one parser, privacy guard, workflow and
   presentation. The wizard remote is unaffected.
4. **Wallet disconnected.** With neither a lookup address nor a connected wallet, the
   panel shows explicit guidance and performs no request.

## Contract and compatibility assumptions

PACT-118 remains an external projection dependency. The backend enforces PACT-122's
public-profile opt-in at the paid-history HTTP boundary; this presentation continues to
consume the documented aggregate interface without duplicating projection/storage
ownership:

| Request                                       | Source                                                                                             | Compatibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /reputation/:address/paid-history`       | Backend route returning the allowlisted PACT-005 summary (`policyVersion: 'pact-005.v1'`) only when profile visibility is `public` and both `allowPublicProfile` and `allowReputationIndexing` are true | Primary verified-count source. A bare summary is accepted. Missing/private/unpublished profiles return 404; the response is no-store.                                                                                                                                                                                                                                                                                                                                             |
| Additive PACT-119 fields on the same response | `projectionVersion: 'pact-119.v1'`, `uncertainty`, `projectedAt`, `digest`, optional `stale`       | Accepted when present. A projection must include `uncertainty`, `projectedAt` and `digest`; a server `uncertainty` envelope must match the envelope derived from the summary, otherwise the parser throws `VALIDATION`.                                                                                                                                                                                                                                                                      |
| `GET /reputation/:address`                    | Existing legacy reputation endpoint                                                                | Fetched **separately** and rendered only in the legacy section. Both the flat shape `{ address, fulfilled, late, breached, total? }` and the backend repository/cache camelCase shape `{ address, trustScore?, totalCommitments, fulfilledCommitments, lateCommitments, breachedCommitments, fulfillmentRate?, updatedAt? }` are accepted; legacy score fields are ignored. Totals must agree with component counters. A legacy failure sets `legacyError` and never blocks verified counts. |

### Uncertainty derivation

When the paid-history response has no `uncertainty` field, the client derives the
PACT-119 envelope from the PACT-005 summary using the same rules as
`backend/src/reputation/paid-history/uncertainty.ts`:

- `qualifyingCompletionsNeeded = max(0, minimumQualifyingCompletedPacts - qualifying.total)`
- `distinctCounterpartiesNeeded = max(0, minimumDistinctCounterparties - qualifying.distinctCounterparties)`
- `countedExcludedByCap = qualifying.repeatedCounterpartyExcluded`
- factors in documented order: `no_verified_history` (no accepted records), `ineligible`,
  `at_completion_threshold` (eligible and exactly at minimum completions),
  `at_counterparty_threshold` (eligible and exactly at minimum distinct clients),
  `counterparty_cap_applied`, `rejected_records_present`,
  `duplicate_conflicts_present`, and always `identity_diversity_unverified`.
- level: `high` when no accepted records, `moderate` when ineligible or any boundary /
  cap / rejection / duplicate factor is present, otherwise `low`.

The UI labels whether the envelope came from the server projection or was derived from
the summary (`data-uncertainty-source`).

### Freshness and staleness

- Timestamp: server `projectedAt` when a projection supplies it, otherwise the client
  `fetchedAt` timestamp. The UI names the source (`PACT-119 projection (projectedAt)` vs
  `Paid-history summary received by this browser (fetchedAt)`).
- Stale when the server marks `stale: true` **or** the snapshot age is strictly greater
  than 24 hours (`SELLER_PROFILE_STALE_AFTER_MS`). Stale snapshots keep their counts
  visible with an explicit status banner and badge — they are not silently hidden.

## Presentation rules

- **Verified paid-history counts** come only from the summary's `qualifying` counts and
  policy `eligible` value: counted completions, paid on time, late completions,
  split-resolved, distinct clients, and excluded by client cap. These are settlement
  outcomes, not a quality rating.
- **Sample-size eligibility** is shown as `eligible` from the policy plus explicit
  progress (`counted / minimum`) for completions and distinct clients, the per-client
  cap, and per-reason gap messages when not yet eligible. The repeated-client cap
  explains how many qualifying pacts were excluded and that extra pacts with the same
  client remain recorded but do not help meet either threshold.
- **Not counted as completions**: refunded, disputed/unresolved and cancelled categories
  are shown separately. The legacy category count from the paid-history summary is
  shown only in the legacy section, explicitly "kept separate, never counted".
- **Uncertainty and limitations** render the level, description, source, factor-driven
  limitation list (threshold boundaries, client cap, rejected/duplicate records, client
  independence not verified) and always the "settlement outcomes only" limitation, plus
  aggregate-only diagnostics (input/accepted/rejected/duplicate-ignored counts and
  rejection-reason counts).
- **Empty state**: zero input records, zero categories and zero counted completions
  produces an explicit "No verified paid history yet" banner with the eligibility floor.

## Privacy boundary

- The parser recursively rejects any response (paid-history or legacy) containing a
  forbidden private key — including pact identifiers, counterparties, amounts,
  evidence references, terms, ratings/reviews, transaction hashes, signing material and
  credentials — with `PRIVACY_VIOLATION` without echoing field values.
- Only aggregate public fields from the snapshot plus separated legacy counters are
  rendered. The panel footer states the privacy boundary.
- No private terms, counterparty addresses, pact IDs, amounts, evidence references,
  signing material or credentials are displayed.

## Legacy / self-attested separation

`LegacySection` renders an amber, dashed, independently labelled region
(`data-source="legacy-self-attested"`, `data-section="legacy"`) with heading
"Legacy / self-attested reputation", badge "Not verified payment history", and copy
stating legacy attestations and counters are self-attested and never added to verified
paid-history counts. A legacy failure shows an inline status message in this region and
explicitly says verified counts above are unaffected. Counters are absent when the
legacy endpoint returns 404.

## States, accessibility and responsiveness

- **Explicit states**: `wallet-disconnected`, `loading` (`aria-busy`, live region),
  `error` (`role="alert"`, error code, Retry only when retryable), `ready`, `empty`,
  `stale`, and `refresh-error`.
- **Refresh failure**: a failed refresh stays in `ready`, keeps the last good counts
  visible, and adds a `role="alert"` banner with **Retry refresh** and **Dismiss**.
  A successful retry clears the banner.
- **Address guards**: stale responses for a previous address are ignored; switching
  address cancels the in-flight request and shows `loading` for the new address.
- **Markup**: sections have `aria-label`, metric lists are semantic lists/definition
  lists, status banners use `role="status"`/`role="alert"`, and interactive controls
  are real buttons with accessible names. Stable `data-*` attributes expose state for
  deterministic tests and screenshots.
- **Responsive layout**: wrapping flex rows and CSS grids using
  `repeat(auto-fit, minmax(min(220px|300px|140px, 100%), 1fr))` collapse to a single
  column on narrow screens; long addresses use `overflowWrap: anywhere`. The capture
  script asserts `document.documentElement.scrollWidth <= window.innerWidth + 1` at
  1440px and 390px viewports; all captured states passed with no horizontal overflow.

## Screenshots and responsive manual walkthrough

Captured with `frontend/scripts/capture-seller-profile.mjs` against the production
builds (`vite preview` for host on `:5173` and dashboard remote on `:5174`) using
Microsoft Edge via Playwright, with deterministic `page.route` mocks for
`GET /reputation/:address/paid-history` and `GET /reputation/:address`. No backend or
wallet is required.

| Scenario                                                                | Viewport | Screenshot                                                                                                     |
| ----------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| Eligible seller; bare PACT-005 summary (derived low uncertainty, fresh) | 1440px   | [`seller-profile-eligible-desktop.png`](./screenshots/seller-profile-eligible-desktop.png)                     |
| Same eligible seller, single-column mobile layout                       | 390px    | [`seller-profile-eligible-mobile.png`](./screenshots/seller-profile-eligible-mobile.png)                       |
| Repeated-client cap applied; server PACT-119 projection (`moderate`)    | 1440px   | [`seller-profile-repeated-cap-desktop.png`](./screenshots/seller-profile-repeated-cap-desktop.png)             |
| Server-marked stale projection and age older than 24h                   | 1440px   | [`seller-profile-stale-desktop.png`](./screenshots/seller-profile-stale-desktop.png)                           |
| Empty paid history and no legacy counters                               | 1440px   | [`seller-profile-empty-desktop.png`](./screenshots/seller-profile-empty-desktop.png)                           |
| Legacy-only records shown separately; verified counts remain zero       | 1440px   | [`seller-profile-legacy-only-desktop.png`](./screenshots/seller-profile-legacy-only-desktop.png)               |
| Refresh failure retains last snapshot with retry/dismiss banner         | 1440px   | [`seller-profile-refresh-failure-desktop.png`](./screenshots/seller-profile-refresh-failure-desktop.png)       |
| Unavailable service (retryable `SERVER` error)                          | 390px    | [`seller-profile-error-mobile.png`](./screenshots/seller-profile-error-mobile.png)                             |
| No lookup address and no connected wallet                               | 390px    | [`seller-profile-wallet-disconnected-mobile.png`](./screenshots/seller-profile-wallet-disconnected-mobile.png) |
| Same host-exposed panel rendered inside the federated dashboard remote  | 1440px   | [`seller-profile-dashboard-remote-desktop.png`](./screenshots/seller-profile-dashboard-remote-desktop.png)     |

## Tests and validation

Focused tests (Vitest, `frontend` workspace):

- `sellerProfileApi.test.ts` — address helpers, PACT-119 derivation parity, paid-history
  parsing (bare summary and projection completeness/consistency), privacy-key
  rejection, dual-shape legacy parsing, HTTP transport status/error/abort handling and
  legacy failure isolation.
- `sellerProfileWorkflow.test.ts` — reducer phases, refresh failure/recovery/dismiss,
  address-match guards, fixture transport scenario coverage (eligible, repeated cap,
  empty, legacy-only, rejected, stale, failing).
- `SellerProfilePanel.test.tsx` — deterministic SSR markup for wallet-disconnected,
  loading, error (retryable and not), ready, empty, stale, refresh failure, legacy
  separation, privacy note, accessibility and view-model derivation.
- `SellerProfilePanel.interaction.test.tsx` — jsdom interactions: no fetch while
  disconnected, load on address, address switch, retry, refresh failure retention,
  stale banner, refresh recovery, legacy failure isolation, empty state.

Command run from `frontend/`:

```bash
npx vitest run src/features/pacts   # includes all PACT-100 and PACT-123 suites
npx tsc -b && npx vite build
npx oxlint src/features/pacts src/App.tsx vite.config.ts
```

Dashboard remote (`frontend-dashboard-remote/`):

```bash
npx tsc --noEmit -p tsconfig.json && npx vite build
```

Note: `pnpm check` is not defined in this repository (it is an npm workspace without
`pnpm-workspace.yaml`), so the equivalent npm/workspace commands above were used.
Building `@pactum/domain` (`npm run build -w @pactum/domain`) is required once before
the frontend typecheck/build because `packages/domain` publishes from `dist/`.

## Out of scope / follow-ups

- PACT-118 / PACT-122 projection-store and scoring presentation layers; this change
  consumes their documented interfaces and fixtures without claiming ownership.
- Projection-store ownership and PACT-119 fields remain separate; PACT-119 fields are
  accepted additively when deployed. Legacy reputation counters remain a separate
  source and are not made public by paid-history profile consent.
