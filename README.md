<div align="center">
<img width="1672" height="941" alt="Pactum&#39;s soft sage-gold brand banner" src="https://github.com/user-attachments/assets/08d1ec07-1a53-4acc-acf6-e50cd46a5b80" />

# Pactum

### Make a promise. Make a pact. Move forward with confidence.

**A Stellar-powered platform for agreements, payments, and the commitments behind them.**

[![Stellar](https://img.shields.io/badge/Built%20on-Stellar-7D00FF?style=for-the-badge&logo=stellar&logoColor=white)](https://stellar.org/)
[![Soroban](https://img.shields.io/badge/Smart%20contracts-Soroban-151515?style=for-the-badge)](https://developers.stellar.org/docs/build/smart-contracts/overview)
[![Network](https://img.shields.io/badge/Network-Testnet-00A5A8?style=for-the-badge)](https://stellar.expert/explorer/testnet)
[![License: MIT](https://img.shields.io/badge/License-MIT-40A46F?style=for-the-badge)](./LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/LynxXProtocol/Pactum/ci.yml?branch=main&style=for-the-badge&label=CI)](https://github.com/LynxXProtocol/Pactum/actions/workflows/ci.yml)

[Explore the idea](#the-idea) · [Try the demo](#try-the-demo) · [Get started](#getting-started) · [Contribute](#contributing)

</div>

---

## The idea

Everyday agreements are easier to keep when everyone understands the promise, the next step, and what happens if plans change. Pactum is evolving from a commitment registry into **Payment Pacts**: a simple way for people to agree on terms, follow progress, and handle payments with more clarity.

Think of a freelancer and a client agreeing on a deliverable. They can see the agreed terms and status, review the work, and understand how payment or a dispute should be handled. Pactum's existing commitment registry provides a record of agreements and their outcomes; Stellar and Soroban provide the foundation for wallet-connected, programmable workflows.

> **Project status:** Pactum is under active development. The demo is simulated and non-financial. Payment, escrow-provider, account-recovery, and other components are at different stages of integration; do not assume every flow is production-ready or that funds are protected by an unimplemented feature.

## What we're building

| Capability                   | What it means for people                                                         | Current direction                                                                                                                          |
| ---------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Payment pacts**            | Put the parties, terms, and next steps in one place.                             | Buyer and seller journeys are being developed alongside shared payment-domain and settlement modules.                                      |
| **Wallet-connected actions** | Connect a compatible Stellar wallet and review what you're authorizing.          | Wallet capability adapters and account-authority components are in the repository; support varies by wallet and flow.                      |
| **Payments and escrow**      | Make an agreed payment flow easier to understand, including funding and release. | Settlement, funding, and escrow-binding components are being integrated. A provider decision and end-to-end verification remain important. |
| **Delivery and disputes**    | Review work, raise a concern, and understand possible outcomes.                  | Delivery, dispute, and refund components and interfaces are under development.                                                             |
| **Commitment history**       | See recorded commitments and their outcomes.                                     | The Soroban registry and indexer form the existing commitment-history foundation.                                                          |
| **Privacy research**         | Explore ways to verify a claim without exposing every detail.                    | The repository contains a zero-knowledge reputation proof project; it is not a claim that every pact is private.                           |

Features and interfaces can change as the product develops. See the [open issues](https://github.com/LynxXProtocol/Pactum/issues), [Payment Pacts documentation](./docs/payment-pacts/README.md), and the [Settlement Failure & Recovery Matrix](./docs/payment-pacts/settlement-failure-recovery-matrix.md) for current work and recovery guidance.

## How a payment pact is intended to work

```text
  Agree on terms       Follow the work       Review the outcome
  ──────────────       ───────────────       ──────────────────
  Buyer + seller  →    Delivery + status  →  Approval or concern
          │                                         │
          └──── Wallet-connected settlement ────────┘
                    where supported
```

1. **Agree:** the parties understand who is involved, what is expected, and the relevant terms.
2. **Follow:** the pact tracks the work and its state so both sides know what happens next.
3. **Resolve:** the buyer can review a delivery; supported payment, refund, or dispute paths depend on the integrated contracts and provider.
4. **Remember:** the commitment registry and indexer provide the foundation for a verifiable history of recorded outcomes.

This is the intended product journey, not a guarantee that every step is available end to end today.

## Try the demo

The non-financial Payment Pacts demo is the easiest way to explore the experience. It uses example agreements, **no wallet, no signatures, and no real funds**.

Once the frontend is running locally, open:

- [Buyer walkthrough](http://localhost:5173/demo/pacts/buyer)
- [Seller walkthrough](http://localhost:5173/demo/pacts/seller)

See the [demo guide](./docs/pacts-demo-mode.md) for the simulated scenarios and safety boundary.

## Why Stellar?

- **Stellar network:** a foundation for transferring supported assets and building wallet-connected applications.
- **Soroban:** Rust smart contracts for programmable commitments and the contracts used by Pactum's evolving settlement architecture.
- **Wallet integrations:** the frontend includes Stellar Wallets Kit and wallet-specific adapters so supported signing capabilities can be handled explicitly.
- **Open ecosystem:** shared SDKs, testnet tooling, and public contract interfaces make the project easier to build on and verify.

## Inside the repository

```text
Pactum/
├── contracts/                  # Soroban registry, pact bridge, timelock and other contracts
├── packages/domain/            # Shared payment-domain types and compatibility primitives
├── packages/settlement/        # Delivery, funding, settlement and recovery logic
├── packages/wallet/            # Wallet and account-authority components
├── packages/payment-shared/    # Shared payment frontend primitives
├── frontend/                   # Web app and Payment Pacts demo
├── frontend-dashboard-remote/  # Dashboard module-federation remote
├── frontend-wizard-remote/     # Commitment wizard module-federation remote
├── backend/                    # API, indexer, database migrations and workers
├── sdk/js/                     # JavaScript / TypeScript SDK
├── zk/                         # Zero-knowledge reputation proof project
├── evm/                        # EVM bridge proof of concept
└── docs/                       # Guides, API references and product documentation
```

## Getting started

### Prerequisites

- Node.js version specified in [`.nvmrc`](./.nvmrc), with the npm version specified in [`package.json`](./package.json).
- Rust and targets specified in [`rust-toolchain.toml`](./rust-toolchain.toml) for contract work.
- Docker and Docker Compose for the local service stack.
- A supported Stellar wallet and testnet funds for wallet-connected testnet experiments.

### Run the frontend

```bash
git clone https://github.com/LynxXProtocol/Pactum.git
cd Pactum

# Use the pinned Node version, then install the root workspace dependencies.
nvm use
npm ci

# Build the shared domain package and start the web app.
npm run build --workspace @pactum/domain
npm run dev --workspace frontend
```

Open [http://localhost:5173](http://localhost:5173). Some screens use separately served dashboard and wizard remotes. In separate terminals, start them with:

```bash
npm run dev --workspace @pactum/dashboard-remote
npm run dev --workspace @pactum/wizard-remote
```

See [module federation](./docs/module-federation.md) and [reproducible installs](./docs/reproducible-installs.md) for the workspace setup and pinned tooling.

### Run services with Docker

```bash
docker compose up --build
```

The Compose configuration includes the frontend, backend, indexer, TimescaleDB, and Redis cluster. Check [`docker-compose.yml`](./docker-compose.yml), the [environment manifest guide](./docs/environment-manifests.md), and [`backend/.env.example`](./backend/.env.example) for configuration. Apply database migrations before relying on the indexer; migration commands are documented in [`backend/package.json`](./backend/package.json).

### Useful checks

```bash
# Frontend
npm test --workspace frontend
npm run build --workspace frontend

# Shared packages
npm run ci --workspace @pactum/domain
npm run ci --workspace @pactum/settlement
npm run ci --workspace @pactum/sdk

# Soroban contracts
cargo test --manifest-path contracts/Cargo.toml --workspace --locked
```

Individual checks may require additional services, generated artifacts, or toolchain targets. See the relevant package and workflow documentation for their setup.

## Testnet registry

The repository references the following **Stellar Testnet** registry contract for development and integration:

[`CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E`](https://stellar.expert/explorer/testnet/contract/CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E)

This address is a testnet reference, not a production deployment or a guarantee that every Payment Pacts feature is deployed there. Verify the network, contract, asset, and intended operation before signing.

## Documentation

- [Payment Pacts API and compatibility](./docs/payment-pacts/README.md)
- [Simulated buyer and seller demo](./docs/pacts-demo-mode.md)
- [Wallet recovery](./docs/wallet-recovery.md)
- [Environment and network manifests](./docs/environment-manifests.md)
- [Reputation interpretation guidance](./docs/payment-pacts/reputation-interpretation.md)
- [Paid-history reputation policy](./docs/paid-history-reputation.md)
- [Zero-knowledge reputation proofs](./docs/zk-reputation-proofs.md)
- [Module federation](./docs/module-federation.md)
- [Reproducible installs](./docs/reproducible-installs.md)
- [Contributing guide](./CONTRIBUTING.md)

## Contributing

Pactum is open source, and contributors are welcome. Browse the [issues](https://github.com/LynxXProtocol/Pactum/issues), check the scope and dependencies, and follow the [contributing guide](./CONTRIBUTING.md) and [contributor PR template guide](./docs/payment-pacts/contributor-pr-template.md) before opening a pull request. For Stellar Wave issues, follow the assignment and issue-linking instructions in the issue.

## Security

Please report vulnerabilities privately using the process in [SECURITY.md](./SECURITY.md). Use testnet accounts and synthetic data for development; never commit secret keys, seed phrases, credentials, or private agreement data.

## License

Released under the [MIT License](./LICENSE).
