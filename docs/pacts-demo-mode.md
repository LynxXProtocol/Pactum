# Payment Pacts demo mode (non-financial)

The Payment Pacts demo mode lets a visitor understand the buyer and seller workflow before
connecting a wallet. It uses clearly labeled simulated agreements and never asks for a
signature, a wallet connection, or real funds.

## Routes

| Route                 | Purpose                         |
| --------------------- | ------------------------------- |
| `/demo/pacts`         | Opens the buyer walkthrough     |
| `/demo/pacts/buyer`   | Buyer walkthrough               |
| `/demo/pacts/seller`  | Seller walkthrough              |

The landing page links to both walkthroughs under the hero buttons. The app sidebar also has a
**Demo Mode** entry that opens the buyer walkthrough.

## What is simulated

- All agreements come from `frontend/src/features/pacts/demoAgreements.ts`.
- Every agreement has `simulated: true` and `nonFinancial: true`.
- Fixtures contain no wallet addresses, money amounts, tokens, transaction hashes, or contract
  calls.
- The demo page shows a persistent banner: **SIMULATED · NO WALLET · NO FUNDS**.
- The demo page shows a wallet status line: **Wallet: not connected — not needed**.
- Status labels always include a text label and a text glyph, not colour alone.

## Safety boundary

`frontend/src/features/pacts/` is isolated from the real payment flow:

- It does not import `lib/soroban.ts`, `lib/sorobanTxHelpers.ts`, `lib/wallet.ts`,
  `lib/api.ts`, or `WalletContext`.
- It does not call `fetch`, sign a transaction, or submit a transaction.
- `DEMO_SAFETY_CONTRACT` declares `usesWallet: false`, `signsTransactions: false`,
  `callsNetwork: false`, and `touchesContract: false`.
- `demoIsolation.test.ts` scans the feature source and fails if a forbidden import or call is
  added.

## States covered

| State               | Behavior                                                                 |
| ------------------- | ------------------------------------------------------------------------ |
| Loading             | Shows `Loading simulated agreements…` with a spinner and live region.    |
| Empty               | Shows a message and a **Reset demo** button.                             |
| Success             | Shows a text confirmation after each simulated action.                   |
| Error               | Shows an alert with **Dismiss** and **Reset demo** recovery actions.     |
| Wallet disconnected | Always shown as not needed; the demo never prompts to connect or sign.   |
| Narrow screen       | Layout collapses to one column at `760px` and buttons fill the width.    |

## Manual walkthrough

1. Start the frontend from `frontend/` with `npm run dev`.
2. Open `/demo/pacts/buyer`. Confirm the simulated banner, wallet status line, and buyer
   guidance are visible.
3. Select **Workshop notes handoff** (status **Delivered**) and choose **Accept simulated
   delivery**. Confirm the status changes to **Completed** and a text confirmation appears.
4. Select **Logo file delivery** (status **In progress**). Confirm the buyer has no action and
   the page links to the seller walkthrough.
5. Open `/demo/pacts/seller`. Select **Website copy handoff** (status **Awaiting seller**),
   choose **Start simulated work**, then **Mark as simulated delivered**.
6. Switch to the buyer walkthrough and open a simulated concern, then accept the simulated
   resolution.
7. Resize the viewport below `760px` and confirm the layout is one column with readable status
   labels.
8. Reload the page and confirm the example agreements are restored.

## Checks

From `frontend/`:

```bash
npx vitest run src/features/pacts
npm run build
```
