# Payment Pacts Contributor Setup and Ownership Map

> Reference for `PACT-010` (#361). Covers required local tools, verified repository commands, module ownership, and fixture account setup without secrets.

## Required Tools

- **Node.js & npm**: For workspace scripts, frontend/backend, and `sdk/js`.
- **Rust & Cargo** (`rustup`): For Soroban smart contract builds and unit tests.
- **Git**: For branch management and PR submission.

## Local Commands

| Area | Directory | Command | Purpose |
| --- | --- | --- | --- |
| Workspace root | `.` | `npm install` | Install JS/TS dependencies |
| JS SDK | `sdk/js` | `npm test` | Run SDK unit tests |
| Smart contracts | `contracts/` | `cargo test` | Run Soroban contract tests |
| Docs | `docs/` | `git diff --check` | Verify markdown formatting |

## Module Ownership & Reviewers

- `contracts/` — Soroban contract logic, storage, and authorization invariants.
- `sdk/js/` — TypeScript/JavaScript client bindings and transaction builders.
- `docs/payment-pacts/` — Payment Pacts architecture, runbooks, and contributor guides.
- `.github/workflows/` — CI checks and release automation.

## Fixture Accounts (No Secrets)

- Never commit secret keys (`S...`), `.env` files, or production credentials.
- For local/testnet testing, generate ephemeral keypairs in memory or fund disposable testnet accounts via Stellar Friendbot (`https://friendbot.stellar.org/?addr=<PUBLIC_KEY>`).

## Common Setup Failures

- **Missing Rust target (`wasm32-unknown-unknown`)**: Run `rustup target add wasm32-unknown-unknown` before building contracts.
- **Node dependency mismatch**: Run `npm ci` at the workspace root or inside `sdk/js` if lockfile errors occur.
- **Testnet RPC timeouts**: Retry against `https://soroban-testnet.stellar.org` or use local unit tests (`cargo test` / `npm test`) for deterministic verification.
