# Honest offline and stale-data behavior (PACT-109)

## Behavior contract

- **Read-only cached views are allowed where safe.** Pact deep-link pages keep a local copy of
  display-only fields: `id`, `issuer`, `counterparty`, `due_at`, `status`, and `outcome`.
  Terms hashes, ciphertext, signatures and wallet material are never cached.
- **Cached copies are always marked.** The page shows one of `Cached copy — read-only`,
  `Cached data is stale — read-only`, or `Offline — showing a read-only cached copy`, with the
  save time and a live revalidation control.
- **Cached information never authorizes payment actions.** Signing and reporting settlement
  require a successful live `GET /commitments/:id` fetch immediately before the action. The
  decision must be at most 60 seconds old, the device must be online, and the live record id
  must match the pact id. A failed revalidation demotes the view back to a read-only cache.
- **Explicit failure states:** offline with no cache, live error, stale cache, failed
  revalidation, missing live record (`404`), and mismatched id each have a distinct message.
  Failed revalidation never falls back to cached authorization.

## Modules

- `frontend/src/features/pacts/freshness.ts` — safe cache read/write/clear and freshness
  classification (`live`, `fresh-cache`, `stale-cache`, `offline-cache`). Cache TTL for display
  is 5 minutes; TTL never grants action permission.
- `frontend/src/features/pacts/liveRevalidation.ts` — pure `evaluateLiveAction` gate and
  `revalidatePactBeforeAction` helper used before real transaction entry points.
- `frontend/src/features/pacts/usePactCommitment.ts` — load cache, fetch live data, listen for
  browser online/offline changes, and expose `revalidate()`.
- `frontend/src/features/pacts/viewModel.ts` — adds `offline` state, `readOnly`, freshness,
  cached/revalidated times, safe `notice`, and per-action decisions.
- `frontend/src/features/pacts/PactRoutePage.tsx` and `pacts.css` — accessible cached/offline
  banners, revalidation states and narrow-screen layout.
- `frontend/src/lib/sorobanTxHelpers.ts` — `submitAttest` revalidates live data as
  `report-settlement`; `submitDispute` and `submitResolve` revalidate as `sign` before
  `submitGenericSorobanTx`. Existing error handling shows the denial message. The generic
  submission path also rejects signing and submission while the device reports offline.
- `frontend-wizard-remote/src/lib/soroban.ts` — `submitCreateCommitment` rejects signing and
  submission while the device reports offline with an explicit error.

## Compatibility and interface assumptions

- **PACT-017:** reuses the existing `GET /commitments/:id` response in
  `frontend/src/lib/api.ts`. `fetchCommitmentById` now accepts an optional `AbortSignal`;
  existing callers are unchanged. A `404`/`null` response clears the cached copy.
- **PACT-060 / PACT-074 / PACT-085 / PACT-101:** no new protocol, settlement or cache service is
  introduced. Those dependencies keep their ownership boundaries; this change only defines the
  local read-only cache and the pre-action live revalidation contract. If a live settlement
  endpoint is added later, call `revalidatePactBeforeAction` with that endpoint's live fetcher
  before reporting settlement.
- **Browser online state:** uses `navigator.onLine` plus `online`/`offline` window events. A
  browser that reports online while the network path is down still fails closed because the
  live fetch must succeed.
- **Storage:** uses `localStorage` under `pactum:pact-view:v1:<pactId>`. Storage errors or
  corrupted data are treated as no cache; they never block the live view.
- **Existing callers:** `buildPactViewModel` keeps the previous inputs and defaults to live,
  online data, so existing tests and callers remain compatible. The new `offline` state is
  additive. The action gate lives in the transaction helpers, so existing UI callers keep
  their current signatures and still fail closed.

## Tests

- `frontend/src/features/pacts/__tests__/offline.test.ts` — cache safety (no terms hash or
  ciphertext persisted), corrupted/wrong-id rejection, freshness classes, live action gate
  denials/allowance, live revalidation success and fail-closed cases, and view model
  offline/cached/restricted states.
- Existing routing and view model tests remain in place:
  `routing.test.ts`, `viewModel.test.ts`.
