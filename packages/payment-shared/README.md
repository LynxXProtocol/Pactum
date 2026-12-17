# Shared payment primitives

This package contains stateless helpers that can be used by the host and both
federated remotes. It does not own a wallet, session, signing key, query cache,
or network connection. Those remain owned by the host application.

The existing Soroban modules re-export `hexToBytes` to preserve their public
imports. The helper validates both the length and hexadecimal encoding of a
32-byte terms hash. It does not define the payment lifecycle or contract ABI;
those will be integrated when the corresponding interfaces are finalized.

Run its focused tests with `node --test packages/payment-shared/src/index.test.ts`
on Node.js 22.18 or later.

This is an initial migration: duplicated transaction adapters, payment types,
and error handling still need consolidation before issue #478 is complete.
