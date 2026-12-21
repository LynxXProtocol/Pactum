import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import FundingPrerequisitesPanel, {
  type FundingPrerequisitesPanelProps,
} from './FundingPrerequisitesPanel';

const BUYER = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
const SELLER = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';

function baseProps(
  overrides: Partial<FundingPrerequisitesPanelProps> = {},
): FundingPrerequisitesPanelProps {
  return {
    walletAddress: BUYER,
    isConnected: true,
    network: 'testnet',
    recipientAddress: SELLER,
    onRecipientAddressChange: vi.fn(),
    recipientAccount: {
      status: 'ready',
      checkedAddress: SELLER,
      detail: 'Recipient account is active on Stellar Testnet and can receive XLM.',
    },
    recipientCheckState: 'done',
    recipientCheckError: null,
    onCheckRecipient: vi.fn(),
    onConnectWallet: vi.fn(),
    fundState: 'idle',
    fundMessage: null,
    onFundTestnet: vi.fn(),
    onContinueToCreate: vi.fn(),
    ...overrides,
  };
}

function render(overrides: Partial<FundingPrerequisitesPanelProps> = {}) {
  return renderToStaticMarkup(<FundingPrerequisitesPanel {...baseProps(overrides)} />);
}

describe('FundingPrerequisitesPanel', () => {
  it('shows the disconnected wallet state with a connect action and no secret-key input', () => {
    const html = render({
      walletAddress: null,
      isConnected: false,
      network: null,
      recipientAddress: '',
      recipientAccount: null,
      recipientCheckState: 'idle',
    });
    expect(html).toContain('Action needed: wallet disconnected');
    expect(html).toContain('Connect Wallet');
    expect(html).toContain('Never enter a secret key');
    expect(html).not.toMatch(/type="password"/);
  });

  it('shows supported asset, testnet funding and fiat cash-out guidance', () => {
    const html = render();
    expect(html).toContain('Supported asset');
    expect(html).toContain('XLM (Stellar native asset)');
    expect(html).toContain('Stellar Testnet');
    expect(html).toContain('Friendbot');
    expect(html).toContain('Fiat cash-out is not supported');
    expect(html).toMatch(/no fiat off-ramp/i);
    expect(html).toContain('Ready: all funding prerequisites are met');
    expect(html).toContain('Continue to Create Commitment');
  });

  it('shows recipient loading, error and missing-account states with text status', () => {
    const loading = render({ recipientCheckState: 'loading', recipientAccount: null });
    expect(loading).toContain('Checking recipient');
    expect(loading).toContain('Checking recipient…');

    const error = render({
      recipientCheckState: 'error',
      recipientAccount: null,
      recipientCheckError: 'Stellar Horizon returned 503 Unavailable. Try again.',
    });
    expect(error).toContain('Could not check recipient');
    expect(error).toContain('503 Unavailable');

    const missing = render({
      recipientCheckState: 'done',
      recipientAccount: {
        status: 'missing',
        checkedAddress: SELLER,
        detail: 'Recipient account is not active on Stellar Testnet yet.',
      },
    });
    expect(missing).toContain('Action needed: recipient account is not active');
    expect(missing).not.toContain('Ready: all funding prerequisites are met');
  });

  it('shows testnet funding success and error messages', () => {
    const success = render({
      fundState: 'success',
      fundMessage: 'Friendbot accepted the request for 10,000 Testnet XLM.',
    });
    expect(success).toContain('Testnet funding requested');
    expect(success).toContain('10,000 Testnet XLM');

    const error = render({
      fundState: 'error',
      fundMessage: 'Friendbot did not accept the request.',
    });
    expect(error).toContain('Could not request Testnet XLM');
    expect(error).toContain('Friendbot did not accept the request.');
  });
});
