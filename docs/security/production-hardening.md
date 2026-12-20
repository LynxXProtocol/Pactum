# Production Access & Supply-Chain Hardening (Issue #515 / PACT-137)

## Threat Model Summary

1. **Confused-Deputy & Cross-Account Access**: Service credentials must separate authentication from authorization and bind every write/read to the canonical `resourceAccountId` (`ServiceAccessGuard.authorize`).
2. **Stale & Replayed Credentials**: Expired tokens (`expiresAtSec <= nowSec`) and replayed single-use `jti` nonces fail closed.
3. **Wallet-Flow Script Injection**: Third-party analytics, tag managers, and inline/eval scripts are strictly forbidden on wallet-signing routes (`validateProductionSecurityConfig` rejects `'unsafe-inline'`, `'unsafe-eval'`, wildcard `script-src`, and any `walletFlowThirdPartyScripts`).
4. **CORS / CSRF Exposure**: Wildcard `*` and non-HTTPS origins are rejected in production; state-changing routes require CSRF protection.
5. **Supply-Chain Compromise**: Release dependencies must avoid floating `*`/`latest` ranges; CI workflows pin third-party actions to immutable 40-character commit SHAs; release artifacts are verified by constant-time SHA-256 provenance digests (`verifyArtifactProvenance`).

## Rollback & Recovery

- If a stricter CSP or CORS rule blocks a legitimate origin, add the exact HTTPS origin explicitly after security review rather than reverting to wildcard rules.
- On suspected credential or supply-chain compromise, revoke affected service tokens immediately, rotate KMS/signing keys, and re-verify artifact SHA-256 provenance before redeploying.

