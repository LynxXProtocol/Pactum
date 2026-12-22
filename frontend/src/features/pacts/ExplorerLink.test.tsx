// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ExplorerLink from './ExplorerLink';
import PublicReceiptPage from './PublicReceiptPage';

const CONTRACT_ID = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const TX_HASH = 'ab'.repeat(32);
const TOKEN = 'A'.repeat(43);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

describe('ExplorerLink', () => {
  it('renders a trusted explorer anchor for valid identifiers', () => {
    render(<ExplorerLink network="mainnet" target="tx" id={TX_HASH} />);
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe(`https://stellar.expert/explorer/public/tx/${TX_HASH}`);
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('renders an explicit unknown state and no link for unknown networks or bad hashes', () => {
    const { rerender } = render(<ExplorerLink network="unknown" target="tx" id={TX_HASH} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Unknown network');

    rerender(<ExplorerLink network="testnet" target="tx" id="not-a-hash" />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Invalid transaction hash');
  });

  it('renders pending state without a fabricated link', () => {
    render(<ExplorerLink network="testnet" target="tx" id={null} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Transaction pending');
  });
});

describe('PublicReceiptPage', () => {
  function mockReceipt(receipt: Record<string, unknown>) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => receipt }),
    );
  }

  it('renders network-safe explorer links for a verified testnet receipt', async () => {
    window.history.replaceState({}, '', `/receipt/${TOKEN}`);
    mockReceipt({
      version: 'pact-public-receipt.v1',
      network: 'testnet',
      contractId: CONTRACT_ID,
      outcome: 'paid',
      transactionHash: TX_HASH,
    });
    render(<PublicReceiptPage />);
    const contractLink = await screen.findByRole('link', { name: CONTRACT_ID });
    const txLink = await screen.findByRole('link', { name: TX_HASH });
    expect(contractLink.getAttribute('href')).toBe(
      `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`,
    );
    expect(txLink.getAttribute('href')).toBe(`https://stellar.expert/explorer/testnet/tx/${TX_HASH}`);
  });

  it('renders mainnet receipts against the public explorer slug', async () => {
    window.history.replaceState({}, '', `/receipt/${TOKEN}`);
    mockReceipt({
      version: 'pact-public-receipt.v1',
      network: 'mainnet',
      contractId: CONTRACT_ID,
      outcome: 'late',
      transactionHash: TX_HASH,
    });
    render(<PublicReceiptPage />);
    const txLink = await screen.findByRole('link', { name: TX_HASH });
    expect(txLink.getAttribute('href')).toBe(`https://stellar.expert/explorer/public/tx/${TX_HASH}`);
  });
});
