import { describe, expect, it, vi } from 'vitest';
import {
  RECEIPT_EXPORT_VERSION,
  ReceiptExportError,
  buildReceiptExport,
  downloadReceipt,
  receiptFileName,
  serializeReceiptCsv,
  serializeReceiptJson,
} from './receiptExport';
import {
  createFixtureReceipt,
  createFixtureReceiptForOutcome,
  FIXTURE_LEDGER,
  FIXTURE_TX_HASH,
} from './receiptFixtures';

const EXPORTED_AT = '2026-12-19T12:00:00.000Z';

describe('private receipt export (PACT-102)', () => {
  it('exports paid amounts, fees, outcome and explorer reference without private data', () => {
    const receipt = createFixtureReceipt();
    const document = buildReceiptExport(receipt, { exportedAt: EXPORTED_AT });

    expect(document.exportVersion).toBe(RECEIPT_EXPORT_VERSION);
    expect(document.receipt.statusLabel).toBe('Completed — paid');
    expect(document.receipt.completed).toBe(true);
    expect(document.receipt.amounts).toEqual({
      gross: '1250000000',
      fee: '3750000',
      net: '1246250000',
      refund: '0',
    });
    expect(document.receipt.explorerReference).toEqual({
      transactionHash: FIXTURE_TX_HASH,
      ledger: FIXTURE_LEDGER,
      url: `https://stellar.expert/explorer/testnet/tx/${FIXTURE_TX_HASH}`,
    });
    expect(document.privacy).toMatchObject({
      includesPrivateEvidence: false,
      includesPrivateTerms: false,
      includesSigningMaterial: false,
    });

    const json = serializeReceiptJson(receipt, { exportedAt: EXPORTED_AT });
    expect(json).toContain('"gross": "1250000000"');
    expect(json).toContain('"fee": "3750000"');
    expect(json).toContain('"completed": true');
    expect(json).not.toMatch(/"(?:evidenceId|fileName|evidenceUrl|termsPlaintext|privateTerms|signature|mnemonic)"/i);
  });

  it('never labels non-completed outcomes as completed', () => {
    for (const outcome of [
      'awaiting_funding',
      'funded',
      'delivery_submitted',
      'refunded',
      'cancelled',
      'disputed',
    ] as const) {
      const document = buildReceiptExport(createFixtureReceiptForOutcome(outcome), {
        exportedAt: EXPORTED_AT,
      });
      expect(document.receipt.completed, outcome).toBe(false);
      expect(document.receipt.statusLabel, outcome).not.toContain('Completed');
      expect(document.receipt.statusLabel, outcome).toMatch(/not completed|awaiting|not delivered|frozen|awaiting transaction/i);
    }

    // A paid outcome without a confirmed explorer reference is not completed.
    const unconfirmed = buildReceiptExport(
      createFixtureReceipt({ explorerRef: null }),
      { exportedAt: EXPORTED_AT },
    );
    expect(unconfirmed.receipt.completed).toBe(false);
    expect(unconfirmed.receipt.statusLabel).not.toContain('Completed');
  });

  it('serializes CSV with public fields only and escapes values', () => {
    const csv = serializeReceiptCsv(createFixtureReceipt(), { exportedAt: EXPORTED_AT });
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('grossAmount');
    expect(lines[0]).toContain('explorerUrl');
    expect(lines[1]).toContain('1250000000');
    expect(lines[1]).toContain('Completed — paid');
    expect(lines[1]).toContain(FIXTURE_TX_HASH);
    expect(csv).not.toMatch(/evidenceId|fileName|privateTerms|signature|mnemonic|secret/i);

    const refunded = serializeReceiptCsv(createFixtureReceiptForOutcome('refunded'), {
      exportedAt: EXPORTED_AT,
    });
    expect(refunded).toContain('false');
    expect(refunded).not.toContain('Completed');
  });

  it('refuses to export a receipt that carries private data', () => {
    const tainted = {
      ...createFixtureReceipt(),
      evidenceUrl: 'https://example.test/private',
    } as unknown as ReturnType<typeof createFixtureReceipt>;
    expect(() => serializeReceiptJson(tainted)).toThrowError(ReceiptExportError);
    expect(() => serializeReceiptCsv(tainted)).toThrowError(ReceiptExportError);
  });

  it('builds safe download filenames', () => {
    const receipt = createFixtureReceipt({ pactId: 'pact/with spaces', receiptId: 'rcpt_fixture_0001' });
    expect(receiptFileName(receipt, 'json')).toBe('receipt-pact_with_spaces-rcpt_fixture_0001.json');
    expect(receiptFileName(receipt, 'csv')).toBe('receipt-pact_with_spaces-rcpt_fixture_0001.csv');
  });

  it('downloads through a local blob URL and revokes it', () => {
    const anchor = {
      href: '',
      download: '',
      rel: '',
      style: {} as Record<string, string>,
      click: vi.fn(),
      remove: vi.fn(),
    };
    const document = {
      body: { appendChild: vi.fn() },
      createElement: vi.fn(() => anchor),
    } as unknown as Document;
    const url = {
      createObjectURL: vi.fn(() => 'blob:receipt-local'),
      revokeObjectURL: vi.fn(),
    };
    const schedule = vi.fn((fn: () => void) => fn());

    const result = downloadReceipt(createFixtureReceipt(), 'json', {
      exportedAt: EXPORTED_AT,
      document,
      url,
      schedule,
    });

    expect(result.fileName).toBe('receipt-pact-fixture-1-rcptv1_fixture_0001.json');
    expect(result.mimeType).toBe('application/json');
    expect(result.sizeBytes).toBeGreaterThan(0);
    expect(url.createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchor.download).toBe(result.fileName);
    expect(anchor.href).toBe('blob:receipt-local');
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(anchor.remove).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 1000);
    expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:receipt-local');
  });

  it('fails explicitly when browser download APIs are unavailable', () => {
    expect(() =>
      downloadReceipt(createFixtureReceipt(), 'json', {
        document: undefined,
        url: undefined,
      }),
    ).toThrowError(ReceiptExportError);

    // Node has no document, so the default path must fail closed.
    expect(() => downloadReceipt(createFixtureReceipt(), 'csv')).toThrow(
      /not available in this browser/,
    );
  });
});
