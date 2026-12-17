# `@pactum/domain`

Shared amount and on-chain identifier primitives for Pactum payment boundaries.

## Purpose

Eliminates unsafe JavaScript `number` conversions (`Number(...)`, `parseFloat(...)`, IEEE-754 rounding) across the frontend, backend, SDK, and settlement layers:

- **On-chain IDs (`OnChainId`)**: Represented as canonical unsigned base-10 integer strings (`"0"` through `"18446744073709551615"`, `u64::MAX`).
- **Token base units (`BaseUnits`)**: Represented as canonical unsigned base-10 integer strings (up to `i128::MAX` by default, matching Soroban token amounts).

## Fail-closed validation

- `parseOnChainId` / `formatOnChainId`: rejects negative values, `u64` overflow, leading zeroes (`"01"`), whitespace, scientific notation, and unsafe JS `number`s (`> Number.MAX_SAFE_INTEGER` or non-integers).
- `parseBaseUnits` / `formatBaseUnits`: rejects fractional base units (`"100.5"`, `1.5`), malformed strings, overflow, and unsafe JS `number`s.
- `parseDecimalAmountToBaseUnits` / `formatBaseUnitsToDecimal`: performs exact `bigint` scaling for supported decimal precisions (`0..=18`, defaulting to Stellar's `7`), rejecting sub-unit truncation (`FRACTIONAL_BASE_UNITS`) and unsupported decimals (`UNSUPPORTED_DECIMALS`).
