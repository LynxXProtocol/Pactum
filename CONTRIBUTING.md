# Contributing to Pactum

First off, thank you for considering contributing to Pactum! It's people like you that make Pactum such a great tool.

## Join the Community

If you have questions, want to discuss features, or just want to hang out, join our Discord community!
👉 [Join the LynxXProtocol Discord](https://discord.gg/DpzQthg8Y)

## How Can I Contribute?

### Reporting Bugs

If you find a bug, please create an issue on GitHub with a clear description, steps to reproduce, and any relevant logs or screenshots.

### Suggesting Enhancements

Have an idea for a new feature or improvement? We'd love to hear it! Open an issue on GitHub describing your suggestion and why it would be beneficial.

### Pull Requests

1. Fork the repository and create your branch from `main`.
2. Make your changes and ensure tests pass.
3. Update the documentation if your changes affect the user experience or architecture.
4. Open your pull request using [`.github/pull_request_template.md`](./.github/pull_request_template.md) (see [`docs/payment-pacts/contributor-pr-template.md`](./docs/payment-pacts/contributor-pr-template.md) for required vs. conditional evidence rules and representative frontend/backend/contract examples).

### Payment Pacts API Compatibility Policy

Before changing a Payment Pacts HTTP endpoint, status value, SDK method, settlement
error code or paid-history policy rule, read
[`docs/payment-pacts/compatibility-policy.md`](./docs/payment-pacts/compatibility-policy.md).

- Do not silently change existing public behavior.
- Additive changes are allowed in `v1`; breaking changes need a new major version or
  policy version and at least 180 days of deprecation notice.
- Update the docs and fixtures in `docs/payment-pacts/` (including [`docs/payment-pacts/settlement-failure-recovery-matrix.md`](./docs/payment-pacts/settlement-failure-recovery-matrix.md) when adding or changing settlement error codes) in the same pull request.
- Run the validation commands in [`docs/payment-pacts/README.md`](./docs/payment-pacts/README.md) and `node scripts/ci/check-settlement-recovery-matrix.mjs check`.

## Development Setup

- Clone the repository.
- Use the pinned toolchains: Node.js 22.24.0 (`.nvmrc` — `nvm use`) and the
  Rust version in `rust-toolchain.toml` (rustup picks it up automatically).
- Install dependencies **once, from the repository root**: `npm ci`. Every
  package (backend, frontend host, both remotes, sdk, cli, evm, zk) is a
  member of the root npm workspace with a single root `package-lock.json`;
  never run `npm install` inside a package directory or add a nested
  lockfile. See [`docs/reproducible-installs.md`](./docs/reproducible-installs.md).
- Run the development server or local node as specified in the README.

## Testing Soroban Contracts

### Environment Setup

- **Install Rust via rustup** — the exact pinned toolchain, components and
  WASM targets in `rust-toolchain.toml` are installed automatically on the
  first `cargo` invocation in the repository. Do not override it with a
  floating `stable`.
- **Install Stellar CLI** (pinned to the version CI uses):
  ```bash
  cargo install --locked --version 27.1.0 stellar-cli
  ```

### Running Tests

- **Run the full test suite**:
  ```bash
  cd contracts
  cargo test --workspace --locked
  ```
- **Run a specific test**:
  ```bash
  cargo test --locked test_dispute_window_expired
  ```

### Troubleshooting

- `error: no such target 'wasm32-unknown-unknown'` → Step 2 is missing.
- `stellar: command not found` → Step 2 is missing.
- **Toolchain mismatch** → Remove any `rustup override` for this repo; `rust-toolchain.toml` pins the exact version.

## Code of Conduct

Please note that this project is released with a Contributor Code of Conduct. By participating in this project you agree to abide by its terms.
