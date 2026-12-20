import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createFixtureFetcher,
  FIXTURE_SUBJECTS,
  queryReadOnlyReputation,
  ReadOnlyReputationError,
  runExample,
} from '../examples/read-only-reputation.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');

describe('read-only reputation integration example (#384)', () => {
  it('evaluates fresh, private, unknown, insufficient_sample, and public_receipt fixtures', async () => {
    const output = await runExample([]);
    assert.equal(output.mode, 'fixture');
    const byLabel = Object.fromEntries(output.results.map((r) => [r.label, r.result]));

    // Fresh: eligible paid history meeting sample size & counterparty diversity
    assert.equal(byLabel.fresh.status, 'fresh');
    assert.equal(byLabel.fresh.evidenceType, 'paid_history_profile');
    assert.equal(byLabel.fresh.sampleSize.qualifyingTotal, 4);
    assert.equal(byLabel.fresh.sampleSize.distinctCounterparties, 3);
    assert.equal(byLabel.fresh.sampleSize.meetsSampleThreshold, true);
    assert.equal(byLabel.fresh.retryable, false);

    // Private: 403 maps cleanly to private with no leaked data
    assert.equal(byLabel.private.status, 'private');
    assert.equal(byLabel.private.evidenceType, 'none');
    assert.equal(byLabel.private.errorCode, 'PRIVATE');
    assert.equal(byLabel.private.retryable, false);

    // Unknown: 404 maps to unknown (distinct from failure)
    assert.equal(byLabel.unknown.status, 'unknown');
    assert.equal(byLabel.unknown.evidenceType, 'none');
    assert.equal(byLabel.unknown.errorCode, 'NOT_FOUND');

    // Insufficient sample: verified records exist, below threshold
    assert.equal(byLabel.insufficient_sample.status, 'insufficient_sample');
    assert.equal(byLabel.insufficient_sample.evidenceType, 'paid_history_profile');
    assert.equal(byLabel.insufficient_sample.sampleSize.qualifyingTotal, 1);
    assert.equal(byLabel.insufficient_sample.sampleSize.meetsSampleThreshold, false);

    // Public receipt: single-pact evidence explicitly reports sampleSize.qualifyingTotal = 1
    assert.equal(byLabel.public_receipt.status, 'fresh');
    assert.equal(byLabel.public_receipt.evidenceType, 'public_completion_receipt');
    assert.equal(byLabel.public_receipt.sampleSize.qualifyingTotal, 1);
    assert.equal(byLabel.public_receipt.sampleSize.meetsSampleThreshold, false);
  });

  it('rejects malformed input (bad Stellar address, bad URL, bad receipt token)', async () => {
    const fetcher = createFixtureFetcher();
    await assert.rejects(
      queryReadOnlyReputation({
        baseUrl: 'https://testnet-fixtures.pactum.local',
        subject: 'not-a-stellar-key',
        fetcher,
      }),
      (err) => err instanceof ReadOnlyReputationError && err.code === 'INVALID_REQUEST',
    );

    await assert.rejects(
      queryReadOnlyReputation({
        baseUrl: 'ftp://invalid-scheme.example',
        subject: FIXTURE_SUBJECTS.fresh,
        fetcher,
      }),
      (err) => err instanceof ReadOnlyReputationError && err.code === 'INVALID_REQUEST',
    );

    await assert.rejects(
      queryReadOnlyReputation({
        baseUrl: 'https://testnet-fixtures.pactum.local',
        receiptToken: 'too-short',
        fetcher,
      }),
      (err) => err instanceof ReadOnlyReputationError && err.code === 'INVALID_REQUEST',
    );
  });

  it('fails closed on malformed upstream responses and strips unrecognized private fields', async () => {
    // Strips private fields on valid payload
    const res = await queryReadOnlyReputation({
      baseUrl: 'https://testnet-fixtures.pactum.local',
      subject: FIXTURE_SUBJECTS.fresh,
      fetcher: async () =>
        Response.json({
          policyVersion: 'pact-005.v1',
          subject: FIXTURE_SUBJECTS.fresh,
          eligible: true,
          reasonCodes: [],
          requirements: {
            minimumQualifyingCompletedPacts: 3,
            minimumDistinctCounterparties: 2,
            maxCountedPactsPerCounterparty: 2,
          },
          categories: { paid: 3, late: 0, splitResolved: 0, refunded: 0, disputed: 0, cancelled: 0, legacy: 0 },
          qualifying: { total: 3, paidOnTime: 3, late: 0, splitResolved: 0, distinctCounterparties: 2, repeatedCounterpartyExcluded: 0 },
          diagnostics: { inputRecords: 3, acceptedRecords: 3, rejectedRecords: 0, duplicateRecordsIgnored: 0, rejectionReasons: {} },
          privateAgreementTerms: 'MUST_NOT_LEAK',
        }),
    });
    assert.equal(res.status, 'fresh');
    assert.equal('privateAgreementTerms' in res.profile, false);

    // Rejects mismatched policyVersion
    await assert.rejects(
      queryReadOnlyReputation({
        baseUrl: 'https://testnet-fixtures.pactum.local',
        subject: FIXTURE_SUBJECTS.fresh,
        fetcher: async () => Response.json({ policyVersion: 'legacy-v0', subject: FIXTURE_SUBJECTS.fresh }),
      }),
      (err) => err instanceof ReadOnlyReputationError && err.code === 'INVALID_RESPONSE',
    );
  });

  it('marks network and 503 failures as retryable unavailable without throwing', async () => {
    const networkFail = await queryReadOnlyReputation({
      baseUrl: 'https://testnet-fixtures.pactum.local',
      subject: FIXTURE_SUBJECTS.fresh,
      fetcher: async () => {
        throw new Error('ECONNRESET');
      },
    });
    assert.equal(networkFail.status, 'unavailable');
    assert.equal(networkFail.retryable, true);
    assert.equal(networkFail.errorCode, 'UNAVAILABLE');

    const status503 = await queryReadOnlyReputation({
      baseUrl: 'https://testnet-fixtures.pactum.local',
      subject: FIXTURE_SUBJECTS.fresh,
      fetcher: async () => new Response('overloaded', { status: 503 }),
    });
    assert.equal(status503.status, 'unavailable');
    assert.equal(status503.retryable, true);
    assert.equal(status503.errorCode, 'UNAVAILABLE');
  });
});

describe('wallet support matrix fixture matches capabilities source (#372)', () => {
  it('lists every provider from packages/wallet/src/capabilities.ts with matching signing flags', () => {
    const matrixPath = path.join(repoRoot, 'docs/payment-pacts/fixtures/wallet-support-matrix.json');
    const capabilitiesPath = path.join(repoRoot, 'packages/wallet/src/capabilities.ts');
    const matrix = JSON.parse(fs.readFileSync(matrixPath, 'utf8'));
    const capabilitiesSrc = fs.readFileSync(capabilitiesPath, 'utf8');

    assert.equal(matrix.schemaVersion, 'wallet-support-matrix.v1');
    assert.deepEqual(
      matrix.providers.map((p) => p.id),
      ['freighter', 'albedo', 'ledger', 'web3auth'],
    );
    for (const provider of matrix.providers) {
      assert.ok(
        capabilitiesSrc.includes(`id: '${provider.id}'`),
        `Provider ${provider.id} must exist in capabilities.ts`,
      );
      const expectedCaps = `transaction: ${provider.capabilities.transaction}, authEntry: ${provider.capabilities.authEntry}, message: ${provider.capabilities.message}`;
      assert.ok(
        capabilitiesSrc.includes(expectedCaps),
        `Capabilities for ${provider.id} must match capabilities.ts (${expectedCaps})`,
      );
    }
  });
});
