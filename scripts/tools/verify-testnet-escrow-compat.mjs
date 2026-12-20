#!/usr/bin/env node
/**
 * Read-only Stellar Testnet & Trustless Work OpenAPI compatibility probe (PACT-003 / #474).
 *
 * Uses zero private keys and executes zero mutating transactions.
 * Pass `--offline` to verify only the deterministic `@pactum/settlement` prototype
 * and committed fixture without network access.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '../..');
const OFFLINE = process.argv.includes('--offline');

async function fetchJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

async function main() {
  const distUrl = pathToFileURL(resolve(ROOT, 'packages/settlement/dist/index.mjs')).href;
  const { PINNED_TESTNET_ARTIFACTS, runEscrowCompatibilityPrototype } = await import(distUrl);

  const reports = await runEscrowCompatibilityPrototype();
  const fixturePath = resolve(ROOT, 'docs/payment-pacts/fixtures/escrow-provider-compatibility.json');
  let committedFixture = null;
  try {
    committedFixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  } catch {
    committedFixture = null;
  }

  let liveProbe = { skipped: true };
  if (!OFFLINE) {
    const [rpcHealth, horizonUsdc, twSpec] = await Promise.all([
      fetchJson(PINNED_TESTNET_ARTIFACTS.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
      }),
      fetchJson(
        `${PINNED_TESTNET_ARTIFACTS.horizonUrl}/assets?asset_code=USDC&asset_issuer=${PINNED_TESTNET_ARTIFACTS.usdcIssuer}`,
      ),
      fetchJson(`${PINNED_TESTNET_ARTIFACTS.providers['trustless-work-single-release'].apiBaseUrl}/docs-json`),
    ]);

    const latestLedger = Number(rpcHealth?.result?.latestLedger ?? 0);
    if (latestLedger < PINNED_TESTNET_ARTIFACTS.pinnedLedger) {
      throw new Error(
        `Live testnet ledger ${latestLedger} is behind pinned ledger ${PINNED_TESTNET_ARTIFACTS.pinnedLedger}`,
      );
    }

    const usdcRecords = horizonUsdc?._embedded?.records ?? [];
    if (usdcRecords.length === 0) {
      throw new Error('Pinned testnet USDC issuer not found on Horizon testnet');
    }

    const twPaths = Object.keys(twSpec?.paths ?? {});
    const expectedPaths = [
      '/deployer/single-release',
      '/deployer/multi-release',
      '/escrow/single-release/fund-escrow',
      '/escrow/single-release/approve-milestone',
      '/escrow/single-release/release-funds',
      '/escrow/single-release/dispute-escrow',
      '/escrow/single-release/resolve-dispute',
      '/escrow/single-release/update-escrow',
      '/escrow/multi-release/withdraw-remaining-funds',
    ];
    for (const p of expectedPaths) {
      if (!twPaths.includes(p)) {
        throw new Error(`Expected Trustless Work path missing from OpenAPI spec: ${p}`);
      }
    }
    if (twPaths.includes('/escrow/single-release/refund')) {
      throw new Error('Unexpected /escrow/single-release/refund endpoint appeared; re-evaluate compatibility');
    }

    const disputeDesc = String(
      twSpec?.paths?.['/escrow/single-release/dispute-escrow']?.post?.responses?.['500']?.description ?? '',
    );

    liveProbe = {
      skipped: false,
      rpcStatus: rpcHealth?.result?.status,
      latestLedger,
      latestLedgerCloseTime: rpcHealth?.result?.latestLedgerCloseTime,
      usdcAssetCode: usdcRecords[0]?.asset_code,
      usdcIssuer: usdcRecords[0]?.asset_issuer,
      trustlessWorkApiVersion: twSpec?.info?.version,
      trustlessWorkPathCount: twPaths.length,
      resolverCannotDisputeConfirmed: disputeDesc.includes('The dispute resolver cannot dispute the escrow'),
      singleReleaseStandaloneRefundPresent: twPaths.includes('/escrow/single-release/refund'),
    };
  }

  const fixtureMatchesDecisions =
    committedFixture === null
      ? null
      : JSON.stringify(committedFixture.decisions) ===
        JSON.stringify(
          reports.map((r) => ({
            providerId: r.providerId,
            version: r.version,
            decision: r.decision,
          })),
        );

  if (fixtureMatchesDecisions === false) {
    throw new Error('Committed fixture decisions do not match evaluated prototype decisions');
  }

  const summary = {
    pinnedLedger: PINNED_TESTNET_ARTIFACTS.pinnedLedger,
    registryContract: PINNED_TESTNET_ARTIFACTS.providers['pactum-registry'].contractId,
    liveProbe,
    decisions: reports.map((r) => ({
      providerId: r.providerId,
      version: r.version,
      decision: r.decision,
      gAccounts: r.accountSupport.gAccounts,
      cAccounts: r.accountSupport.cAccounts,
      operationsPassed: r.exercise?.operationsPassed ?? [],
      operationsFailed: r.exercise?.operationsFailed ?? {},
      missingSemanticCodes: r.missingSemantics.map((m) => `${m.severity}:${m.code}`),
    })),
    fixtureMatchesDecisions,
  };

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
