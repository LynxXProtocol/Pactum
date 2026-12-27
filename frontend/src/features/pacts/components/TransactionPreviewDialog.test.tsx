import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildTransactionPreview } from '../../../lib/transactionPreview';
import { TransactionPreviewDialog, TransactionPreviewSummary } from './TransactionPreviewDialog';

const SIGNER = 'GBUYER7FIXTURE2345678901234567890123456789012345678901';
const SELLER = 'GSELLER7FIXTURE234567890123456789012345678901234567890';
const TESTNET = 'Test SDF Network ; September 2015';

function readyPreview() {
  return buildTransactionPreview({
    intent: {
      action: 'approve_release',
      signerAddress: SIGNER,
      networkPassphrase: TESTNET,
      token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
      amounts: [{ label: 'Release amount', amountRaw: '1250000000' }],
      destination: SELLER,
      destinationLabel: 'Release to seller',
    },
  });
}

describe('TransactionPreviewDialog (PACT-105)', () => {
  it('shows signer, network, token, amount, destination and warnings accessibly', () => {
    const html = renderToStaticMarkup(
      <TransactionPreviewDialog
        preview={readyPreview()}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Approve and release payment');
    expect(html).toContain(SIGNER);
    expect(html).toContain('Stellar Testnet');
    expect(html).toContain('XLM (native)');
    expect(html).toContain('125 XLM');
    expect(html).toContain(SELLER);
    expect(html).toContain('cannot be reversed');
    expect(html).toContain('Confirm in wallet');
    expect(html).not.toContain('disabled=""');
  });

  it('disables confirmation and explains blocked and disconnected states', () => {
    const disconnected = buildTransactionPreview({
      intent: {
        action: 'fund',
        signerAddress: null,
        networkPassphrase: TESTNET,
        token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
        amounts: [{ label: 'Escrow amount', amountRaw: '10000000' }],
        destination: SELLER,
      },
    });
    const html = renderToStaticMarkup(
      <TransactionPreviewDialog preview={disconnected} onConfirm={() => {}} onCancel={() => {}} />,
    );
    expect(html).toContain('data-status="wallet-disconnected"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Wallet disconnected');
    expect(html).toContain('WALLET_DISCONNECTED');
    expect(html).toContain('disabled=""');
  });

  it('renders loading, empty, error and stale summaries', () => {
    for (const [preview, text] of [
      [buildTransactionPreview({ intent: null, phase: 'loading' }), 'Preparing'],
      [buildTransactionPreview({ intent: null }), 'No transaction'],
      [buildTransactionPreview({ intent: null, phase: 'error' }), 'could not be prepared'],
      [
        buildTransactionPreview({
          intent: {
            action: 'refund',
            signerAddress: SIGNER,
            networkPassphrase: TESTNET,
            token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
            amounts: [{ label: 'Refund amount', amountRaw: '10000000' }],
            destination: SIGNER,
            preparedAtMs: 0,
          },
          nowMs: 120_000,
        }),
        'stale',
      ],
    ] as const) {
      const html = renderToStaticMarkup(<TransactionPreviewSummary preview={preview} />);
      expect(html).toContain(text);
      expect(html).toContain(`data-status="${preview.status}"`);
    }
  });
});
