# Reproducible dependency installation

Issue #402. This document is the single source of truth for how dependencies
are installed in Pactum. If a README, workflow or Dockerfile disagrees with
it, this document wins and the other file is a bug —
`scripts/ci/check-reproducible-installs.mjs` enforces most of it in CI.

## The one JavaScript strategy: root workspace, one lockfile

Every JavaScript package is a member of the **root npm workspace** declared
in the root `package.json`:

`backend`, `frontend` (the Module Federation host),
`frontend-dashboard-remote`, `frontend-wizard-remote`, `sdk/js`,
`packages/cli`, `evm`, `zk`.

There is exactly **one** `package-lock.json`, at the repository root. There
are no per-package lockfiles. This matters because npm already behaved this
way for workspace members — `npm ci` inside `frontend/` silently resolved
the root lockfile and ignored `frontend/package-lock.json` — while the
remotes, which were _not_ workspace members, resolved their own lockfiles.
The host therefore ran Module Federation runtime 2.9.0 while both remotes
ran 2.8.2, and the backend/zk nested lockfiles had drifted out of sync with
their `package.json` files (missing `json2csv`/`pdfkit`/`@types/node`),
which only the Docker build context ever noticed, where it was papered over
by an `npm ci || npm install` fallback.

Install, from the repository root:

```bash
npm ci            # everything
```

CI and Docker install a **workspace scope** of the same locked graph, which
resolves identical versions for the packages it includes:

```bash
npm ci -w backend --include-workspace-root=false
npm ci -w frontend -w frontend-dashboard-remote -w frontend-wizard-remote \
  --include-workspace-root=false --include=optional
```

Rules:

- **Never** run `npm install` in a package directory, and never add a
  nested `package-lock.json`. The guard script fails CI if either appears
  in a workflow or Dockerfile.
- **Never** add an install fallback (`npm ci || npm install`). If `npm ci`
  fails, the lockfile has drifted; fix the lockfile (below) instead of
  silently resolving a new graph.
- To change dependencies, edit the relevant `package.json`, then run
  `npm install --package-lock-only --ignore-scripts` **at the root** and
  commit `package-lock.json` with the change. Review the lockfile diff: it
  is the dependency change.

## Pinned toolchains

| Tool          | Pin                                                                              | Where                                                      |
| ------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Node.js       | 22.24.0 (exact)                                                                  | `.nvmrc`; CI uses `node-version-file: .nvmrc`              |
| npm           | 10.9.9 (exact, the version bundled with Node 22.24.0)                            | `packageManager` + `engines.npm` in root package.json      |
| Rust          | 1.100.0 (exact) + `rustfmt`, `clippy`, `wasm32-unknown-unknown`, `wasm32v1-none` | `rust-toolchain.toml`; CI `dtolnay/rust-toolchain@1.100.0` |
| CI runner     | `ubuntu-24.04`                                                                   | every workflow                                             |
| circom        | 2.2.3 release binary, SHA-256 verified                                           | `ci.yml` zk-tests and `zk.yml` (keep in sync)              |
| Stellar CLI   | 27.1.0                                                                           | `e2e-sandbox.yml`                                          |
| cargo-audit   | 0.23.0 (`--locked --version`)                                                    | `security-audit.yml`                                       |
| kani-verifier | 0.68.0 (`--locked --version`)                                                    | `formal-verify.yml` (manual workflow)                      |
| Playwright    | version from the root lockfile; browsers are revision-pinned by it               | frontend jobs                                              |

Container images are pinned to exact version tags, never `:latest*` or a
floating major/minor: `node:22.24.0-alpine` (matches `.nvmrc`),
`nginx:1.27.5-alpine`, `redis:7.4.12-alpine`,
`timescale/timescaledb:2.32.3-pg16`, `prom/prometheus:v3.17.0`, and
`stellar/quickstart:v696-b1691.1-testing` (the versioned tag of the image
`:testing` pointed at when pinned).

Bumping a pin is a deliberate, reviewed change: update every location in
the table together. The guard script cross-checks `.nvmrc` against the
Dockerfiles and `rust-toolchain.toml` against every workflow, so a partial
bump fails CI with the file named.

## Compatibility

- **Developing this repo** requires Node `>=22.18.0 <23` (root `engines`),
  with 22.24.0 the tested version. `.npmrc` sets `engine-strict=true`, so
  an unsupported Node fails the install immediately (`EBADENGINE`) instead
  of producing an untested graph. Use `nvm use` (reads `.nvmrc`) or any
  version manager that honours it.
- The `engines` ranges inside `sdk/js` and `packages/cli` (`>=20`) describe
  what **consumers** of those published packages may run; they do not relax
  the toolchain used to develop this repository.
- Rust consumers need the exact toolchain in `rust-toolchain.toml`;
  `rustup` installs it automatically on first `cargo` invocation in the
  repo. Soroban contracts build for `wasm32-unknown-unknown` (tests and
  upgrade fixtures) and `wasm32v1-none` (deployable artifacts).
- Docker builds use the **repository root as build context**
  (`docker build -f backend/Dockerfile .`), because the Dockerfiles install
  from the root lockfile. `docker compose up --build` already does this.

## Cargo

`contracts/Cargo.lock` is committed and every Cargo build/test/clippy/kani
command in CI and `contracts/Makefile` passes `--locked`, so the resolved
crate graph is exactly the committed one. To update crates:
`cargo update -p <crate>` inside `contracts/`, then commit `Cargo.lock`.

## Failure modes (explicit, diagnosable)

| Symptom                                                              | Meaning                                                                                                                    | Fix                                                                                                                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm error code EUSAGE` / "Missing: … from lock file"                | `package.json` and root `package-lock.json` disagree                                                                       | Run `npm install --package-lock-only --ignore-scripts` at the root, review and commit the lockfile diff. Do not add an `npm install` fallback. |
| `npm error code EBADENGINE`                                          | Node/npm outside the supported range                                                                                       | Switch to the `.nvmrc` Node (`nvm use`); npm 10.9.9 is bundled with it.                                                                        |
| `error: the lock file … needs to be updated but --locked was passed` | `Cargo.toml` and `Cargo.lock` disagree                                                                                     | Run `cargo update -p <crate>` (or `cargo generate-lockfile`) in `contracts/` and commit `Cargo.lock`.                                          |
| Guard script `FAIL` lines                                            | A nested lockfile, fallback install, floating version or host/remote skew reappeared                                       | The output names the file and the fix; see the check name in `scripts/ci/check-reproducible-installs.mjs`.                                     |
| Host/remote shared-version skew                                      | `react`, `react-dom`, `@tanstack/react-query`, `@module-federation/vite` or `vite` resolve differently for host vs remotes | Regenerate the root lockfile so all three share the hoisted version; never give a remote its own lockfile.                                     |

## Verifying locally

```bash
node scripts/ci/check-reproducible-installs.mjs        # invariants, PASS/FAIL per check
node --test scripts/ci/check-reproducible-installs.test.mjs
npm ci --dry-run --ignore-scripts                      # lockfile in sync?
(cd contracts && cargo metadata --locked --no-deps --format-version 1 > /dev/null)
```

Two clean installs from the same commit resolve the identical graph because
the only inputs are the committed root `package-lock.json` /
`contracts/Cargo.lock` and the pinned toolchains above.
