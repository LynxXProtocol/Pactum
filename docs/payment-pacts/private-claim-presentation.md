# Gated Private-Claim Presentation UI (PACT-150 / #469)

Primary module: [`frontend/src/features/pacts/`](../../frontend/src/features/pacts/PrivateClaimPresentationPanel.tsx).

## 1. Fail-Closed Crypto & Privacy Review Gate

`PrivateClaimPresentationPanel` is **disabled by default** in every build (`resolvePrivateClaimFeatureGate` in [`privateClaimGate.ts`](../../frontend/src/features/pacts/privateClaimGate.ts)):

- `VITE_PRIVATE_CLAIM_CRYPTO_REVIEW_PASSED === 'true'` **and** `VITE_ENABLE_PRIVATE_CLAIM_UI === 'true'` are both required.
- Any missing, false, or near-miss value (`1`, `yes`, `TRUE`) keeps the panel in the `disabled` state (`data-private-claim-gate="disabled"`), rendering zero proof-generation or sharing controls while leaving normal payment/commitment/delivery flows unaffected.

## 2. Preview Before Sharing & Privacy Boundaries

When enabled and wallet-connected, the panel requires an explicit local preview before sharing:

1. **What You Prove:** Plain-language claim statement (`pactum:reputation:min-fulfilled:v1`) and verifier context (`verifierLabel`, `verifierContextId`).
2. **Exact Public Signals Disclosed:** Lists each public signal (`aboveThreshold`, `snapshotRoot`, `minThreshold`, `contextId`), its exact value, and why it is needed.
3. **Kept Private:** Explicitly lists fields that never leave the browser (connected Stellar address & limbs, exact Trust Score, Merkle path & holder secret, private agreement terms).
4. **Expiry & Stale Enforcement:** Displays countdown TTL (`formatTtlRemaining`) and exact ISO expiry timestamp (`expiresAtMs`). Expired or stale claims disable `Review and share claim` and require refreshing first.
5. **Privacy Guard (`assertNoPrivateDisclosure`):** Rejects Stellar `S...` secret seeds and sensitive fields (`holderSecret`, `merklePath`, `exactScore`, `privateTerms`, etc.) before rendering or sharing.
6. **Confirmation Dialog & Receipt:** Sharing requires explicit confirmation (`role="dialog"`, `aria-modal="true"`) and outputs a `PrivateClaimShareReceipt`.

## 3. Explicit UI & Responsive States

- `disabled` (`role="status"`, `data-private-claim-gate="disabled"`)
- `wallet-disconnected` (`role="status"`)
- `loading` (`role="status"`, `aria-busy="true"`)
- `empty` (with `Preview private claim` action)
- `error` (`role="alert"`, `Error code: ...`, retryable `Retry preview`)
- `stale` (`role="status"` warning banner; sharing disabled until refreshed)
- `expired` (`role="alert"` banner; sharing disabled until refreshed)
- Narrow-screen responsive grid (`repeat(auto-fit, minmax(min(240px, 100%), 1fr))`, wrapping buttons, `word-break: break-all` on long digests, verified at `390x844` with zero horizontal overflow).

## 4. Dependency Interface Assumptions

| Dependency        | Status | Interface Assumption                                                                                                                                         |
| ----------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PACT-148` (#467) | Merged | Local prover emits `[aboveThreshold, root, threshold, contextId]` locally without uploading witness data (`frontend/src/lib/localReputationProof.ts`).       |
| `PACT-149` (#468) | Open   | Verifier replay/expiry policy requires `verifierContextId` and `expiresAtMs`; feature remains disabled until `VITE_PRIVATE_CLAIM_CRYPTO_REVIEW_PASSED=true`. |
| `PACT-123` (#455) | Open   | Seller profile / sample-size scope is reflected in `statementSummary` without exposing exact counts or private terms.                                        |

## 5. Responsive Walkthrough Screenshots

- Desktop disabled gate (`1280x800`): [`private-claim-disabled-desktop.png`](../design/screenshots/private-claim-disabled-desktop.png)
- Desktop enabled preview + confirmation dialog (`1280x800`): [`private-claim-preview-desktop.png`](../design/screenshots/private-claim-preview-desktop.png)
- Narrow mobile preview + confirmation dialog (`390x844`): [`private-claim-preview-mobile.png`](../design/screenshots/private-claim-preview-mobile.png)
