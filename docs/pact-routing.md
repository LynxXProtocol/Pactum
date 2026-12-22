# Application routing and durable pact URLs (PACT-098)

## URL contract

| State | Canonical path | Notes |
| --- | --- | --- |
| Landing | `/` | |
| Docs | `/docs` | |
| Dashboard | `/app` | `/app/:page` for commitments, create, attest, dispute, resolve, reputation, lookup, mesh, initialize |
| Public invite | `/pacts/:pactId/invite` | Public summary only; party details need a connected wallet |
| Private pact | `/pacts/:pactId` | Wallet required; only issuer or counterparty may see details |
| Receipt | `/pacts/:pactId/receipt` | Public outcome reference; no private terms |
| Profile | `/profile/:address` | `/reputation/:address` remains a legacy alias |
| Support | `/support`, `/support/:caseId` | Case references are validated IDs only |

All paths are reload-safe: the nginx and Vercel hosts already rewrite unknown paths to
`index.html`, and the React host parses `window.location` on initial load and on `popstate`.

## Security and privacy rules

- URLs carry identifiers only. Terms, ciphertext, signatures, wallet secrets and contact
  details never appear in a path or query.
- Unauthenticated deep links to private pacts render a wallet-required state before any
  backend request is made. Invite and receipt links render only public metadata.
- A connected wallet that is not a party gets an explicit restricted state with no parties,
  terms hash or encrypted blob.
- Invalid links return a structured `malformed` or `not-found` route. Query strings are never
  echoed in the error state.
- Loading, empty, error, stale (overdue pending), offline, read-only cached and narrow-screen
  states are explicit and announced with `role="status"` / `role="alert"`. Cached views never
  authorize signing or settlement reporting; see `docs/pact-offline-stale.md`.

## Interface assumptions and dependencies

- **PACT-017 (indexing):** uses the existing `GET /commitments/:id` contract in
  `frontend/src/lib/api.ts`. A missing record (`null`) maps to the empty state. If this
  endpoint changes shape, update `usePactCommitment` and `viewModel.ts`.
- **PACT-071 (paid-history receipts):** the receipt view uses an optional settlement summary
  in `viewModel.ts`. Until a receipt endpoint is available, the reference is derived from the
  public pact id and outcome and never invents payment amounts.
- **Support:** no support ticket API exists in this repository. `/support/:caseId` validates
  and displays the reference only and states that case details need an authenticated support
  session. Do not add private case data to this route without an API contract.
- **Wallet identity:** reads the shared host `WalletContext`, so the dashboard and wizard
  remotes keep the same session across route changes.

## Tests

- `frontend/src/features/pacts/__tests__/routing.test.ts`
- `frontend/src/features/pacts/__tests__/viewModel.test.ts`
