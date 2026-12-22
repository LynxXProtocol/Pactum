# Wallet Support & Recovery Matrix (`#372`)

This document sets accurate, verifiable expectations for every login and signing
provider offered by Pactum Payment Pacts, alongside device/browser support,
signing method boundaries, explicit fallbacks, and credential recovery limits.

- **Single source of truth (capabilities):** [`packages/wallet/src/capabilities.ts`](../../packages/wallet/src/capabilities.ts) (`WALLET_PROVIDERS`, `explainWalletMethod`, `getSigningFallbacks`)
- **Recovery protocol & invariants:** [`docs/wallet-recovery.md`](../wallet-recovery.md) (PACT-057)
- **Signing guard & attempt tracking:** [`packages/wallet/README.md`](../../packages/wallet/README.md) (PACT-060, PACT-063, PACT-065)
- **Accountable maintainer:** Pactum Maintainers (`LynxXProtocol/Pactum` core maintainers — see [`CONTRIBUTING.md`](../../CONTRIBUTING.md))
- **Last verified:** `2026-12-21` against repository pinned versions in [`frontend/package.json`](../../frontend/package.json) and [`packages/wallet/src/capabilities.ts`](../../packages/wallet/src/capabilities.ts)

---

## 1. Provider Capability & Signing Matrix

| Provider ID | Label | Kind | Adapter Package (Pinned / Range in `frontend/package.json`) | `transaction` | `authEntry` (Soroban) | `message` | Auto-switch on failure? |
| --- | --- | --- | --- | :---: | :---: | :---: | :---: |
| `freighter` | Freighter | Browser extension | `@stellar/freighter-api@^6.0.1` | Yes | Yes | Yes | Never (explicit reconnect required) |
| `albedo` | Albedo | Web wallet (popup) | `@albedo-link/intent@^0.13.0` | Yes | No | Yes | Never |
| `ledger` | Ledger | Hardware wallet | `@ledgerhq/hw-app-str@^7.9.0`, `@ledgerhq/hw-transport-webusb@^6.35.0`, `@ledgerhq/hw-transport-web-ble@^6.35.0` | Yes | No | No | Never |
| `web3auth` | Social login | Embedded key | `@web3auth/modal@^9.7.0`, `@web3auth/base@^9.7.0`, `@toruslabs/openlogin-ed25519@^8.1.0` | Yes | No | No | Never |

Shared kit reference: `@creit.tech/stellar-wallets-kit@2.8.0` and `@stellar/stellar-sdk@^16.2.0` (`frontend/package.json`).

### Machine-readable fixture

The canonical capability matrix is mirrored in
[`docs/payment-pacts/fixtures/wallet-support-matrix.json`](./fixtures/wallet-support-matrix.json)
for automated drift verification against `packages/wallet/src/capabilities.ts`.

---

## 2. Device & Browser Environment Matrix

Availability is enforced in code by `isProviderAvailableInEnvironment()` in
[`packages/wallet/src/capabilities.ts`](../../packages/wallet/src/capabilities.ts):

| Provider | Desktop Chromium (Chrome / Edge / Brave) | Desktop Firefox / Safari | Mobile iOS / Android Browser | Environment Requirements |
| --- | --- | --- | --- | --- |
| `freighter` | Supported (extension installed) | Supported where Freighter extension is installed | **Unavailable** (`isMobile: true`) | Desktop browser + Freighter extension (`hasFreighterExtension`) |
| `albedo` | Supported | Supported | Supported (pop-ups enabled) | Standard browser window with pop-ups allowed |
| `ledger` | Supported (WebUSB / WebBluetooth) | **Unavailable** without WebUSB/WebBluetooth | **Unavailable** unless browser exposes WebBluetooth | `hasWebUSB || hasWebBluetooth` + Stellar app unlocked on device |
| `web3auth` | Supported when configured | Supported when configured | Supported when configured | `VITE_WEB3AUTH_CLIENT_ID` configured (`socialLoginConfigured`) |

### Explicit Fallback Rules

- Pactum **never** silently switches providers or signer identities when a
  signing method is unsupported or unavailable.
- Calling `explainWalletMethod(provider, method, environment)` returns a
  structured code (`OK`, `UNSUPPORTED_PROVIDER`, `UNSUPPORTED_METHOD`,
  `PROVIDER_UNAVAILABLE`), a user-facing message, available `fallbacks`, and
  concrete next-step `actions`.
- For Soroban `authEntry` signing, **Freighter on desktop** is currently the
  only provider advertising `authEntry: true`. Users on mobile or other
  providers are explicitly instructed to reconnect on a desktop browser with
  Freighter rather than encountering a dead end.

---

## 3. Recovery Capabilities & Limitations

Pactum's credential authority and second-device recovery model is implemented
in [`packages/wallet/src/authority.ts`](../../packages/wallet/src/authority.ts)
and documented in [`docs/wallet-recovery.md`](../wallet-recovery.md) (PACT-057).

| Provider / Flow | Multi-device recovery via `AuthorityStore`? | What works today | Recovery Limitations & Prerequisites |
| --- | --- | --- | --- |
| **Passkey / AuthorityStore (`@pactum/wallet`)** | Yes (when ≥1 surviving active credential meets `recoveryThreshold`) | Two-phase `prepareRecovery` → `submitRecovery` atomically revokes lost credentials and enrolls a replacement while enforcing invariants I1–I6 (≥1 active credential, revoked credentials permanently blocked, monotonic `authorityVersion` & `lastOperationNonce`, hash-chained audit log). | **PACT-056 dependency:** Live WebAuthn authenticator (`PasskeyProvider`) and live on-chain authority registry (`AuthorityChainAdapter`) are currently backed by documented deterministic fixtures (`DeterministicPasskeyProvider`, `FixtureAuthorityChain`). |
| **Freighter** | External to Pactum (wallet-managed seed phrase) | User restores account in Freighter using their 12/24-word recovery phrase, then reconnects to Pactum. | Pactum never accesses or stores Freighter seed phrases. Losing the seed phrase permanently strands the `G...` key. |
| **Albedo** | External to Pactum (Albedo secret key / passphrase) | User restores account in Albedo using their backup secret key. | Pactum has no password or key recovery for Albedo. |
| **Ledger** | External to Pactum (hardware 24-word recovery sheet) | User restores seed onto a replacement Ledger device and reconnects via WebUSB/WebBluetooth. | Device public key must match the connected signer (`WalletSigningGuard` fails closed on mismatch). |
| **Web3Auth (Social login)** | Provider-managed OAuth/MPC recovery | Re-authenticating with the same social identity + `VITE_WEB3AUTH_CLIENT_ID` restores the derived key. | Dependent on the configured Web3Auth client ID and upstream OAuth provider availability; losing access to the OAuth account or changing the deployment client ID breaks key derivation. |

### Hard Limitations (All Providers)

1. **All credentials lost:** If an account loses *every* active credential (or
   its external seed phrase) with no surviving authorizer satisfying
   `recoveryThreshold`, Pactum cannot recover funds or override on-chain
   authority.
2. **Revoked credentials cannot authorize:** Once revoked in `AuthorityStore`,
   a credential is rejected with `REVOKED_CREDENTIAL` on every subsequent
   enrollment, revocation, recovery, or protected action.
3. **No secret persistence:** `pactum.authority.v1` and
   `LocalStorageAttemptPersistence` store only public metadata (credential IDs,
   public keys, audit hashes, coordination IDs). Private keys, seed phrases,
   and signed XDR envelopes are never written to storage.
4. **Account type constraint on external escrow:** Per
   [`escrow-provider-compatibility.md`](./escrow-provider-compatibility.md),
   Trustless Work testnet endpoints support `G...` signers only (`C...`
   contract accounts require Pactum Native Escrow).

---

## 4. Dependency Status & Assumptions

| Dependency | Status in Repo | Interface / Assumption |
| --- | --- | --- |
| **PACT-053** (Unified wallet adapter / Wallets Kit) | `@creit.tech/stellar-wallets-kit@2.8.0` pinned in `frontend/package.json`; provider IDs normalized in `packages/wallet/src/capabilities.ts`. | If future adapter IDs change, map them at the frontend adapter boundary without altering `WALLET_PROVIDERS` semantics. |
| **PACT-057** (Second-device enrollment & recovery) | Implemented in `packages/wallet/src/authority.ts` with full unit test coverage (`packages/wallet/tests/`). | Depends on PACT-056 for production WebAuthn and on-chain registry adapters; fixture adapters are documented and never presented as production security boundaries. |
| **PACT-065** (Hardware & mobile signing fallbacks) | Implemented in `packages/wallet/src/capabilities.ts` and `packages/wallet/src/signing.ts`. | `WalletSigningGuard` enforces network passphrase, canonical hash equality, and signer identity before/after signing. |

---

## 5. Verification

Compare the published JSON fixture against `packages/wallet/src/capabilities.ts`:

```bash
node --test sdk/js/tests/reputation-integration-example.test.mjs
```

And when `packages/wallet` dependencies are installed:

```bash
npm --prefix packages/wallet test
```

