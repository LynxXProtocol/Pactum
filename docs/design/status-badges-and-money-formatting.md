# Shared Status Badges and Precision-Safe Money Formatting (PACT-022 / Issue #364)

This specification documents the shared status badge vocabulary and precision-safe money formatting primitives for Pactum Payment Pacts. Every surface consuming these primitives presents payment states and token amounts consistently, without floating-point precision loss and without communicating meaning by color alone.

## Where it lives

| Layer | Location |
|---|---|
| Precision-safe money formatter (built on `@pactum/domain` PACT-013) | [`frontend/src/lib/moneyFormat.ts`](../../frontend/src/lib/moneyFormat.ts) |
| Payment & legacy status presentation contract (built on `@pactum/domain` PACT-015) | [`frontend/src/lib/statusPresentation.ts`](../../frontend/src/lib/statusPresentation.ts) |
| Shared accessible `<StatusBadge />` and `<LegacyStatusBadge />` components | [`frontend/src/components/StatusBadge.tsx`](../../frontend/src/components/StatusBadge.tsx) |
| Shared precision-safe `<MoneyAmount />` component | [`frontend/src/components/MoneyAmount.tsx`](../../frontend/src/components/MoneyAmount.tsx) |
| High-contrast light/dark/forced-colors tokens and layout styles | [`frontend/src/components/StatusAndMoney.css`](../../frontend/src/components/StatusAndMoney.css), [`frontend/src/App.css`](../../frontend/src/App.css) |
| Interactive design reference (`/design/status-and-money`, sidebar **Design → Status & Money**) | [`frontend/src/components/StatusAndMoneyReference.tsx`](../../frontend/src/components/StatusAndMoneyReference.tsx), [`frontend/src/App.tsx`](../../frontend/src/App.tsx) |
| Product integrations (legacy commitment rows, mobile flows, feature barrel exports) | [`frontend/src/App.tsx`](../../frontend/src/App.tsx), [`frontend/src/components/PaymentPactFlows.tsx`](../../frontend/src/components/PaymentPactFlows.tsx), [`frontend/src/features/pacts/index.ts`](../../frontend/src/features/pacts/index.ts) |
| Focused unit & component tests | [`moneyFormat.test.ts`](../../frontend/src/lib/moneyFormat.test.ts), [`statusPresentation.test.ts`](../../frontend/src/lib/statusPresentation.test.ts), [`StatusBadge.test.tsx`](../../frontend/src/components/StatusBadge.test.tsx), [`MoneyAmount.test.tsx`](../../frontend/src/components/MoneyAmount.test.tsx) |
| Responsive & monochrome screenshot capture script | [`frontend/scripts/capture-status-and-money.mjs`](../../frontend/scripts/capture-status-and-money.mjs) |
| Screenshots (1280px desktop, 390px mobile, monochrome, edge states) | [`docs/design/screenshots/`](./screenshots/) (`status-money-*.png`) |

## 1. Payment Status Badge Contract (PACT-015)

All payment status badges derive from `@pactum/domain` (`PACT_PAYMENT_STATES`, `PACT_PAYMENT_LIFECYCLE_VERSION = 'pact-015.v1'`). Every state is distinguished by **explicit text**, a **unique inline SVG icon** (`aria-hidden="true"`), and a **distinct border style** in addition to WCAG AA light/dark color tokens.

### Core payment states

| Category | PACT-015 input state(s) | Primary label | Icon shape | Border pattern | Terminal? | Fund meaning |
|---|---|---|---|---|---|---|
| `reserved` | `funded`, `reserved` | `Reserved` | `lock` (padlock) | `solid` | No | Funds are locked in escrow until approved or refunded. |
| `released` | `released` | `Released` | `check-circle` | `solid` | Yes | Escrowed funds were released to the seller and settled. |
| `refunded` | `refunded` | `Refunded` | `rotate-ccw` (return arrow) | `dashed` | Yes | Escrowed funds were returned to the buyer (not a payout). |
| `pending` | `pending`, `awaiting_funding`, `funding_pending` | `Pending` / `Pending funding` / `Pending confirmation` | `clock` | `dotted` | No | Funding or confirmation is still in progress. |

### Additional explicit and fail-closed states

| Category | Input state | Primary label | Icon shape | Border pattern | Terminal? |
|---|---|---|---|---|---|
| `draft` | `draft` | `Draft` | `file-dashed` | `dashed` | No |
| `cancelled` | `cancelled` | `Cancelled` | `ban` | `solid` | Yes |
| `disputed` | `disputed` | `Disputed` | `shield-alert` | `double` | No |
| `unknown` | `null`, `undefined`, unrecognized string | `Unknown status` | `help-circle` | `dotted` | No |

Unrecognized or missing payment states **fail closed** to `Unknown status` (`data-badge-category="unknown"`) instead of guessing `pending` or `released`.

### Legacy commitment status separation

Legacy registry `CommitmentStatus` values (`Pending`, `Fulfilled`, `Late`, `Breached`, `Disputed`) are rendered via `<LegacyStatusBadge />` (`data-source="legacy-commitment"`). They replace color-only dots with distinct icons (`clock`, `check`, `clock-alert`, `alert-octagon`, `shield-alert`) while keeping legacy `Fulfilled` visually and semantically separate from verified payment `Released` (`check` vs `check-circle`).

## 2. Precision-Safe Money Formatting Contract (PACT-013)

`formatMoneyParts`, `formatMoney`, `formatMoneyFromDecimal`, and `formatMoneySafe` build directly on `@pactum/domain` (`parseBaseUnits`, `formatBaseUnits`, `formatBaseUnitsToDecimal`, `parseDecimalAmountToBaseUnits`, `assertSupportedDecimals`, `MAX_I128`).

### Rules

1. **Zero floating-point math**: Amounts never pass through JavaScript `Number`, `parseFloat`, or `toFixed`. Thousands grouping operates purely on decimal strings (`groupIntegerString`).
2. **Zero precision loss**:
   - Trailing zeroes pad up to `minFractionDigits` (default `2`, clamped to `decimals`) for tabular consistency.
   - Significant fractional digits beyond `minFractionDigits` are **never** rounded or truncated (`1` stroop at 7 decimals formats as `0.0000001 XLM`, not `0.00 XLM`).
   - Values above `Number.MAX_SAFE_INTEGER` and up to `i128::MAX` (`170141183460469231731687303715884105727`) format with every digit preserved.
3. **No color-only meaning**:
   - Directional flows use explicit `+` (credit) and Unicode minus `−` (debit) prefixes on non-zero amounts; zero stays unsigned (`0.00 XLM`).
   - `<MoneyAmount showSemanticTag />` renders explicit text cues (`Reserved in escrow`, `Released`, `Refunded`, `Pending`, `Received`, `Sent`) and sets complete `aria-label` descriptions.
4. **Fail-closed error handling**:
   - Fractional base units (`"100.5"`), negative base units (`"-1"`), whitespace (`" 100 "`), scientific notation (`"1e7"`), unsafe JS `number`s (`> Number.MAX_SAFE_INTEGER`, `NaN`, `Infinity`), overflow (`> MAX_I128`), and unsupported decimals (`< 0` or `> 18`) are explicitly rejected.
   - `<MoneyAmount />` renders a warning triangle icon + `"Invalid amount"` (`role="alert"`, `data-money-state="invalid"`, `data-error-code=...`) rather than `NaN` or `0.00`.

### Reference formatting examples

| Case | Base units | Decimals | Asset | Output |
|---|---|---|---|---|
| Zero | `"0"` | `7` | `XLM` | `0.00 XLM` |
| Smallest stroop | `"1"` | `7` | `XLM` | `0.0000001 XLM` |
| Mixed fractional | `"12500007"` | `7` | `XLM` | `1.2500007 XLM` |
| Released credit | `"2500000000"` | `7` | `XLM` | `+250.00 XLM` (`Released`) |
| 6-decimal debit | `"495000000"` | `6` | `USDC` | `−495.00 USDC` (`Refunded`) |
| Above `MAX_SAFE_INTEGER` | `"90071992547409931"` | `7` | `XLM` | `9,007,199,254.7409931 XLM` |
| Soroban `i128::MAX` | `"170141183460469231731687303715884105727"` | `7` | `XLM` | `17,014,118,346,046,923,173,168,730,371,588.4105727 XLM` |
| 18-decimal token | `"1000000000000000001"` | `18` | `WETH` | `1.000000000000000001 WETH` |
| Whole-unit token | `"1000000"` | `0` | `VOUCHER` | `1,000,000 VOUCHER` |
| Malformed base units | `"100.5"` | `7` | `XLM` | `Invalid amount` (`FRACTIONAL_BASE_UNITS`) |

## 3. Contributor Usage

```tsx
import {
  MoneyAmount,
  StatusBadge,
  formatMoney,
} from '@/features/pacts';

// Status badge with text + distinct icon + border pattern
<StatusBadge status="funded" />          // "Reserved" + lock icon + solid border
<StatusBadge status="released" />        // "Released" + check-circle icon + solid border
<StatusBadge status="refunded" />        // "Refunded" + rotate-ccw icon + dashed border
<StatusBadge status="funding_pending" /> // "Pending confirmation" + clock icon + dotted border

// Precision-safe money display with explicit semantic label
<MoneyAmount
  amount="90071992547409931"
  decimals={7}
  assetCode="XLM"
  semantic="reserved"
  showSemanticTag
/>

// Pure string formatting without React
const formatted = formatMoney('1', { decimals: 7, assetCode: 'XLM' }); // "0.0000001 XLM"
```

## 4. Edge States, Accessibility & Responsive Behavior

The design reference at `/design/status-and-money` supports deterministic deep-link query params (`?view=success|loading|empty|error&wallet=connected|disconnected&grayscale=1`) covering every required edge state:

- **Loading**: `<StatusBadge loading />` and `<MoneyAmount loading />` render explicit `aria-busy="true"` placeholders with screen-reader text.
- **Empty**: `<MoneyAmount amount={null} />` renders `—` with explicit `aria-label` instead of fabricating `0.00`.
- **Error & recovery**: Invalid inputs and unrecognized statuses fail closed (`role="alert"`, `Unknown status` / `Invalid amount`) and expose an explicit **Retry** recovery control.
- **Wallet disconnected**: Displays a read-only banner (`role="status"`) keeping status badges and formatted amounts visible while clearly stating a wallet connection is required for money actions.
- **Narrow screens (390px)**: Tabular numerals (`font-variant-numeric: tabular-nums`) pair with `overflow-wrap: anywhere` and responsive CSS grids so even 39-digit `i128::MAX` values wrap with zero horizontal overflow (`scrollWidth === innerWidth`).
- **Color independence & forced-colors**: Monochrome check mode and `@media (forced-colors: active)` rules confirm every state remains distinguishable by text, icon silhouette, and border style alone.

## 5. Validation Evidence

Commands run from the repository root / `frontend/`:

```bash
npm run build -w packages/domain
cd frontend
npx vitest run src/lib/moneyFormat.test.ts src/lib/statusPresentation.test.ts src/components/StatusBadge.test.tsx src/components/MoneyAmount.test.tsx
node --test tests/unit/paymentPactFlows.test.ts
npm test
npm run lint
npm run build
node scripts/capture-status-and-money.mjs
```

| Check | Result |
|---|---|
| Focused PACT-022 unit & component tests (4 files) | **20 tests passed** |
| Existing mobile flow unit suite (`paymentPactFlows.test.ts`) | **19 tests passed** |
| Full frontend Vitest suite (`npm test`) | **85 files, 780 tests passed** |
| Linter (`npm run lint` / `oxlint`) | **0 errors** (0 warnings in touched files) |
| Typecheck + production build (`npm run build`) | **Passed** |
| Playwright visual capture & overflow check (`1280px` & `390px`) | **7 screenshots captured, 0 horizontal overflow** |

### Screenshots

| View / State | Viewport | Preview |
|---|---|---|
| Full reference surface (success) | 1280×900 | ![Desktop reference](./screenshots/status-money-desktop.png) |
| Monochrome verification (zero color-only meaning) | 1280×900 | ![Grayscale verification](./screenshots/status-money-grayscale.png) |
| Narrow-screen layout (`i128::MAX` wrapping, no overflow) | 390×844 | ![Mobile reference](./screenshots/status-money-mobile.png) |
| Loading state (`aria-busy`) | 390×844 | ![Loading state](./screenshots/status-money-loading.png) |
| Empty state (explicit `—` fallback) | 390×844 | ![Empty state](./screenshots/status-money-empty.png) |
| Error / fail-closed state with Retry recovery | 390×844 | ![Error state](./screenshots/status-money-error.png) |
| Wallet-disconnected read-only state | 390×844 | ![Wallet disconnected](./screenshots/status-money-wallet-disconnected.png) |
