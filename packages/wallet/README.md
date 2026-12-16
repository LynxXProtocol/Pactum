# @pactum/wallet

Shared wallet readiness checks for Pactum payment pacts. Browser and
dependency agnostic: callers inject deterministic account snapshots and an
asset policy.

This package implements PACT-061
([#421](https://github.com/LynxXProtocol/Pactum/issues/421)),
_Implement asset balance and recipient-readiness checks_.

## Why it exists

Before this change, a wallet could connect and be asked to sign without any
check that it held the selected asset, could pay the network fee while keeping
its reserve, or that the recipient could actually receive the asset. G and C
accounts also behave differently: C contract accounts do not use classic
trustlines and cannot be the transaction source for wallet signing.

## What it does

`evaluateReadiness()` returns every blocker with a stable code, a corrective
action, and safe diagnostic details. `assertReadiness()` throws
`WalletReadinessError` when any blocker exists, so signing paths fail closed.

Checks:

- **Network and asset policy.** Only policy-supported networks and assets are
  accepted. Canonical issuers and Stellar Asset Contract ids are checked when
  the policy supplies them.
- **Source G account.**
  - Must exist and have enough XLM for the amount, fee, and minimum reserve.
  - Reserve uses Stellar's minimum balance formula:
    `(2 + subentryCount + numSponsoring - numSponsored) * baseReserve`.
  - Credit assets need an authorized, non-frozen trustline with enough
    balance. An issuer sending its own asset does not need a trustline.
  - Contract assets only check the native XLM fee/reserve and emit a warning
    that simulated transaction state must confirm the token balance.
- **C source account.** Rejected with `SOURCE_ACCOUNT_KIND_UNSUPPORTED` and
  guidance to use the G fee-sponsoring account as the transaction source and
  authorize the C account through Soroban auth.
- **Recipient G account.** Must exist. Credit assets also need an authorized,
  non-frozen trustline with enough remaining limit.
- **Recipient C account.** Must be deployed/initialized. No classic trustline is
  required.
- **Stale or mismatched snapshots.** Snapshot age and G/C address kind are
  checked before use. Stale snapshots fail closed with `REFRESH_ACCOUNT`.

## Corrective actions

Every blocker includes an `action` code and human-readable `guidance`, for
example:

- `SWITCH_NETWORK` — switch to a supported network;
- `SELECT_CANONICAL_ASSET` — choose an allowed issuer/contract from the manifest;
- `FUND_SOURCE` / `TOP_UP_SOURCE` — fund XLM or the selected asset;
- `ADD_TRUSTLINE` / `AUTHORIZE_TRUSTLINE` — fix source trustline state;
- `FUND_RECIPIENT` / `ASK_RECIPIENT_TRUSTLINE` / `RAISE_TRUSTLINE_LIMIT` — fix
  recipient readiness for a G account;
- `DEPLOY_RECIPIENT_CONTRACT` — deploy or initialize a C recipient;
- `REFRESH_ACCOUNT` — reload stale or mismatched snapshots;
- `USE_G_SOURCE` — use a G transaction source for a C account authorization.

## Frontend integration

`frontend/src/lib/walletReadiness.ts` loads G account snapshots from Horizon
(an injectable fetch keeps tests offline), converts them to
`AccountSnapshot`, and exposes `preflightPaymentReadiness()`.
`frontend/src/lib/sorobanTxHelpers.ts` accepts an optional `readinessCheck`
callback and runs it after transaction preparation, before any wallet prompt or
submission. Existing callers without an asset transfer remain compatible.

## Interface assumptions and prerequisites

- **PACT-011** owns canonical asset/network manifests. This package accepts the
  resolved policy (`supportedNetworks`, `supportedAssets`, `canonicalIssuers`,
  `canonicalContracts`) instead of inventing a second manifest.
- **PACT-053** owns the unified wallet adapter. This package only consumes
  public account snapshots and does not connect or sign.
- Horizon/RPC account loaders are adapter boundaries. Full account balances and
  trustlines come from Horizon; contract account presence can be supplied by a
  caller through the same `AccountSnapshot` shape.
- No private keys, seed phrases, agreement terms, or credentials are accepted
  or emitted. Error details contain only public addresses, asset keys, and
  base-unit amounts.

## Tests

```bash
cd packages/wallet
npm test
```

Tests use deterministic Stellar testnet fixtures and cover success, reserve
and fee boundaries, G/C behaviour, trustline failures, unsupported
network/asset, stale snapshots, and structured error output.
