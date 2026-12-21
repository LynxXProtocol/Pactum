import { describe, expect, it } from 'vitest';
import { ReceiptApiError } from './receiptTypes';
import { assertPrivateReceipt } from './receiptValidation';
import {
  createFixtureReceipt,
  createFixtureReceiptForOutcome,
  FIXTURE_TX_HASH,
} from './receiptFixtures';

describe('private receipt guard (PACT-102)', () => {
  it('accepts every fixture outcome and keeps only receipt-safe fields', () => {
    for (const outcome of [
      'awaiting_funding',
      'funded',
      'delivery_submitted',
      'paid',
      'late_paid',
      'split_resolved',
      'refunded',
      'cancelled',
      'disputed',
    ] as const) {
      const parsed = assertPrivateReceipt(createFixtureReceiptForOutcome(outcome));
      expect(parsed.outcome).toBe(outcome);
      expect(parsed.pactId).toBe('pact-fixture-1');
    }

    const withExtra = {
      ...createFixtureReceipt(),
      notes: 'server-only diagnostic field',
      termsDigest: 'a'.repeat(64),
    };
    const parsed = assertPrivateReceipt(withExtra);
    expect('notes' in parsed).toBe(false);
    expect('termsDigest' in parsed).toBe(false);
  });

  it('rejects private evidence, terms, links and signing material', () => {
    const cases: Array<Record<string, unknown>> = [
      { evidence: { fileName: 'handover.pdf' } },
      { evidenceId: 'evd_fixture_0001' },
      { evidenceUrl: 'https://example.test/evidence' },
      { privateTerms: 'secret scope of work' },
      { publicUrl: 'https://example.test/share' },
      { transactionSignature: 'signed-payload' },
      { signedXdr: 'AAAA' },
      { sellerSeed: 'S'.concat('A'.repeat(55)) },
    ];
    for (const extra of cases) {
      expect(
        () => assertPrivateReceipt({ ...createFixtureReceipt(), ...extra }),
        JSON.stringify(Object.keys(extra)),
      ).toThrowError(ReceiptApiError);
    }

    // A URL hidden inside an allowed field is rejected as well.
    expect(() =>
      assertPrivateReceipt({
        ...createFixtureReceipt(),
        deliveryConfirmation: {
          ...createFixtureReceipt().deliveryConfirmation!,
          revisionId: 'https://example.test/evidence',
        },
      }),
    ).toThrow(/URL or link/);

    // Secret seed-shaped text inside a string field is rejected.
    expect(() =>
      assertPrivateReceipt({
        ...createFixtureReceipt(),
        receiptId: 'rcpt_fixture_0001',
        deliveryConfirmation: {
          ...createFixtureReceipt().deliveryConfirmation!,
          revisionId: `evd_${'S'.concat('A'.repeat(55))}`,
        },
      }),
    ).toThrow(/secret key material/);
  });

  it('rejects malformed versions, identities, explorer hashes and amounts', () => {
    const base = createFixtureReceipt();
    const bad: Array<Record<string, unknown>> = [
      { apiVersion: 'v2' },
      { receiptVersion: 'receipt-999.v1' },
      { receiptId: 'https://example.test/receipt' },
      { receiptId: 'short' },
      { network: 'devnet' },
      { outcome: 'completed' },
      { explorerRef: { transactionHash: FIXTURE_TX_HASH.toUpperCase() } },
      { explorerRef: { transactionHash: FIXTURE_TX_HASH, ledger: 0 } },
      { amounts: { gross: '100', fee: '101', net: '0' } },
      { amounts: { gross: '100', fee: '1', net: '100' } },
      { outcome: 'refunded', amounts: { gross: '100', fee: '0', net: '0', refund: '90' } },
      { outcome: 'refunded', amounts: { gross: '100', fee: '1', net: '0', refund: '100' } },
      {
        outcome: 'split_resolved',
        amounts: { gross: '100', fee: '1', net: '50', refund: '40' },
      },
      { outcome: 'funded', amounts: { gross: '100', fee: '0', net: '10' } },
    ];
    for (const patch of bad) {
      expect(() => assertPrivateReceipt({ ...base, ...patch })).toThrowError(ReceiptApiError);
    }
  });
});
