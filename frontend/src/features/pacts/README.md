# Funding prerequisite guidance (PACT-061 / #370)

New users need to know what must be true before they can fund a Payment Pact.
This feature adds a guide page in the dashboard at **Funding Prerequisites** and
a link to it from **Create Commitment**.

## What it explains

- **Supported network and asset.** Payment Pacts on Testnet launch accept
  `testnet` and the native XLM asset (`native` in the accepted policy
  allow-list). An issued Stellar asset (for example `USDC:ISSUER`) is supported
  only when the accepted policy allow-lists that exact `CODE:ISSUER` key.
- **Recipient readiness.** The recipient (seller) must be a valid Stellar public
  address (`G...`), different from the buyer wallet. The guide checks the
  recipient account on Stellar Testnet Horizon. An inactive account is reported
  as `missing`; an issued asset also needs a trustline on the recipient.
- **Testnet funding.** A new wallet or recipient can get free Testnet XLM from
  Stellar Friendbot. The guide uses the connected public address only and shows
  loading, success and error results.
- **Fiat cash-out.** The guide states that Pactum has no fiat cash-out or
  bank-withdrawal integration. Do not add fiat claims until a real supported
  integration exists.

## Public contract

`fundingPrerequisites.ts` holds the framework-free rules:

- `assessFundingPrerequisites(input)` returns per-check status
  (`pass`, `action_required`, `blocked`), `ready`, and `blockingReasons`.
- `checkRecipientReadiness(address, asset, options)` queries Horizon
  `/accounts/{address}` and returns `ready`, `missing`, or `missing_trustline`.
- `isSecretKey(value)` detects a Stellar secret seed. Secret keys are rejected
  before any network call and are never echoed in messages.
- `FIAT_CASH_OUT_NOTICE` is the single product statement about fiat cash-out.

Status is always shown with a symbol and a text label, never colour alone.

## Assumptions and compatibility

- The accepted policy asset allow-list is the same contract used by
  `packages/settlement` (`SettlementPolicy.supportedAssets`). The launch default
  is `['native']`, matching `packages/settlement/tests/fixtures.ts`.
- Recipient readiness reads Stellar Testnet Horizon. A Horizon outage shows an
  explicit error with retry; it is never treated as ready.
- This change is additive. No existing route, contract entry point or settlement
  API changes. The **Create Commitment** page adds a guidance callout only.

## Manual walkthrough

1. Open the dashboard and choose **Funding Prerequisites** in the sidebar (or
   the link on **Create Commitment**).
2. With no wallet connected, confirm the guide says the wallet is disconnected
   and offers **Connect Wallet**. No field asks for a secret key.
3. Connect a Stellar Testnet wallet. Confirm the buyer wallet check becomes
   **Ready** with the shortened public address.
4. Press **Fund wallet with Testnet XLM via Friendbot** and confirm the loading
   then success or error message appears.
5. Enter a valid recipient `G...` address and press **Check recipient
   readiness**. Confirm the loading state, then the active/inactive result.
   Confirm the summary becomes ready only when every check is Ready.
6. Confirm the **Fiat cash-out** section says it is not supported.
7. Resize to a narrow screen and confirm buttons stack and status text remains
   readable.

Screenshots from this walkthrough:

- `screenshots/funding-disconnected.png` — disconnected wallet state.
- `screenshots/funding-recipient-missing.png` — inactive recipient state on a narrow screen.
- `screenshots/funding-ready.png` — all prerequisites ready (public testnet addresses only).

## Checks

```bash
cd frontend
npm run test -- src/features/pacts
npm run build
```
