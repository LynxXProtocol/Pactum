# `@pactum/cli` ⚡

> Terminal CLI tool for the **Pactum Trust Layer** — built for power users, bots, and automated developer workflows.

---

## 📦 Features

- 🔐 **Secure Local Keychain (`auth`)**: Securely stores Stellar private keys in `~/.pactum/config.json` with strict POSIX `0600` file permissions.
- 🏆 **Reputation (`reputation get`)**: Inspect legacy on-chain outcome counters/score (`--history legacy`, default) or paid-history eligibility/profile (`--history paid`, `pact-005.v1`) without computing a misleading legacy score for paid profiles.
- 🧾 **Receipt Inspection (`reputation receipt`)**: Inspect a consented public completion receipt and print verifiable Stellar explorer links with network/history type.
- 📋 **Formatted Commitments Table (`commitments list`)**: Print beautiful ASCII tables of recent commitments, counterparties, statuses, and due dates directly in your terminal.
- ⚡ **Direct SDK Integration**: Built on top of `@pactum/sdk` and Soroban RPC.
- 🤖 **Machine-Readable JSON**: Pass `--json` to any command for integration into CI/CD, scripts, and Discord/Telegram bots.

---

## 🚀 Installation & Setup

From the monorepo root:

```bash
npm install
npm run build --workspace=@pactum/cli
```

To link the binary globally for local development:

```bash
npm link --workspace=@pactum/cli
```

---

## 🛠 Commands

### 1. Authenticate / Store Secret Key

Store your secret key in a secure local config:

```bash
pactum auth SXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
```

**Options:**

- `--network <network>`: Associate credentials with `testnet`, `standalone`, or `mainnet` (default: `testnet`).
- `--status`: Display current authentication status and active public address.
- `--clear`: Delete stored credentials.
- `--json`: Output as structured JSON.

---

### 2. Fetch Reputation / Paid History

Query legacy on-chain reputation (default, backward compatible) or the paid-history profile:

```bash
# Legacy on-chain counters/score (default)
pactum reputation get GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX

# Paid-history profile (no legacy score is synthesized)
pactum reputation get GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX --history paid --api-url http://localhost:3000

# Inspect a consented public receipt (verifiable links)
pactum reputation receipt <receipt-token> --api-url http://localhost:3000

# Prefer stdin to avoid shell history/process-arg token exposure
printf '%s' "$RECEIPT_TOKEN" | pactum reputation receipt --token-stdin --api-url http://localhost:3000
```

**Options:**

- `--history <type>`: `legacy` (default) or `paid`.
- `-n, --network <network>`: Target network (`testnet`, `futurenet`, `mainnet`).
- `--rpc-url <url>`: Custom Soroban RPC endpoint (legacy mode).
- `--contract-id <id>`: Custom Pactum registry contract address (legacy mode).
- `--api-url <url>`: Backend API base URL (paid history/receipt lookup, legacy fallback).
- `--token-stdin` (receipt): read receipt token from stdin (preferred; avoids shell history/process args).
- `--json`: Output as raw JSON.

**Paid-history JSON fields (API-aligned):** `historyType`, `policyVersion`, `eligible`, `reasonCodes`, `requirements`, `categories` (includes `legacy`), `qualifying`, `diagnostics`. No `score`/`legacyScore` is emitted for `--history paid`. `network` is the CLI-requested network label (API profile does not include network).

**Receipt JSON fields:** `historyType` (`public-receipt`), `receiptType` (`pact-public-receipt.v1`), `network`, `outcome`, `contractId`, `transactionHash`, `explorer.transaction`, `explorer.contract`.

---

### 3. List Commitments

Display an ASCII table of recent commitments:

```bash
# List commitments for an address
pactum commitments list GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX

# List commitments for active account
pactum commitments list
```

**Options:**

- `-s, --status <status>`: Filter by `Pending`, `Fulfilled`, `Late`, `Breached`, or `Disputed`.
- `-l, --limit <number>`: Limit number of returned commitments (default: 20).
- `--api-url <url>`: Backend API endpoint (default: `http://localhost:3000`).
- `--json`: Output as JSON with `address`, `count`, and `commitments` fields.

**Output Example:**

```text
┌────────┬────────────────┬────────────────┬──────────────┬──────────────────┬────────────┐
│ ID     │ Issuer         │ Counterparty   │ Status       │ Due Date (UTC)   │ Encrypted  │
├────────┼────────────────┼────────────────┼──────────────┼──────────────────┼────────────┤
│ #4     │ GCJUKU...A6V4  │ GB4UFB...HHZX  │ Pending      │ 2026-08-30 14:00 │ No         │
│ #3     │ GB4UFB...HHZX  │ GAJKUM...7S4C  │ Fulfilled    │ 2026-08-20 12:30 │ 🔒 Yes     │
└────────┴────────────────┴────────────────┴──────────────┴──────────────────┴────────────┘
```

---

## 🧪 Testing

Run test suites for CLI commands, parsing, and security permissions:

```bash
npm run test --workspace=@pactum/cli
```
