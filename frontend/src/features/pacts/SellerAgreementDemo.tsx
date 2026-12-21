import { useMemo, useState } from 'react';
import { SellerAgreementPanel } from './SellerAgreementPanel';
import { createFixtureSellerAgreementTransport } from './sellerAgreementApi';
import { SellerAgreementApiError } from './sellerAgreementTypes';
import './SellerAgreementPanel.css';

export const SELLER_DEMO_PREFIX = '/demo/pacts/seller-create';

export const FIXTURE_SELLER_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
export const FIXTURE_BUYER_ADDRESS = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB43G';
export const FIXTURE_RESOLVER_ADDRESS = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC76D';

export type SellerDemoScenario =
  | 'ready'
  | 'wallet_disconnected'
  | 'wrong_network'
  | 'stale'
  | 'rejected';

export interface SellerAgreementDemoProps {
  readonly scenario?: SellerDemoScenario;
  readonly onSelectScenario?: (scenario: SellerDemoScenario) => void;
  readonly onExit?: () => void;
}

export function SellerAgreementDemo({
  scenario = 'ready',
  onSelectScenario,
  onExit,
}: SellerAgreementDemoProps) {
  const [walletConnected, setWalletConnected] = useState(scenario !== 'wallet_disconnected');
  const [supportedNetwork, setSupportedNetwork] = useState(scenario !== 'wrong_network');
  const [sessionEpoch, setSessionEpoch] = useState(1);

  const fixtureHandle = useMemo(() => {
    const seedPact =
      scenario === 'stale'
        ? {
            id: 'pact-stale-seed-1',
            seller: FIXTURE_SELLER_ADDRESS,
            buyer: null,
            resolver: FIXTURE_RESOLVER_ADDRESS,
            status: 'draft' as const,
            currentVersion: 2,
            acceptedVersion: null,
            termsHash: 'a'.repeat(64),
            termsHashVersion: 'pact-terms.v1',
            terms: {
              title: 'Mobile checkout audit (server v2)',
              description: 'Updated delivery checklist synced from another tab.',
              amountMinor: 3_000_000_000,
              currency: 'XLM',
              dueAt: '2026-12-28T12:00:00.000Z',
              metadata: {
                decimals: 7,
                publicSummaryOnly: true,
                reviewAt: '2026-12-31T12:00:00.000Z',
                reviewWindowHours: 72,
              },
            },
            createdAt: '2026-12-21T10:00:00.000Z',
            updatedAt: '2026-12-21T11:30:00.000Z',
            acceptedAt: null,
          }
        : undefined;

    return createFixtureSellerAgreementTransport({
      now: () => Date.parse('2026-12-21T12:00:00.000Z'),
      seedPact,
      failNextWith:
        scenario === 'rejected'
          ? [
              new SellerAgreementApiError(
                'UNAVAILABLE',
                'Simulated temporary server outage. Retry is safe.',
                { status: 503, retryable: true },
              ),
            ]
          : scenario === 'stale'
            ? [
                new SellerAgreementApiError(
                  'STALE_VERSION',
                  'Draft version mismatch: server already moved to v2.',
                  { status: 409, retryable: true },
                ),
              ]
            : [],
    });
  }, [scenario]);

  return (
    <main className="pacts-demo" style={{ padding: '24px clamp(12px, 4vw, 48px) 48px' }}>
      <div className="sap">
        <div className="sap-banner sap-banner--info" role="note">
          <span>
            <strong>Seller Walkthrough Demo.</strong> Synthetic deterministic fixture with no live network calls or funds moved.
          </span>
          <div className="sap-actions">
            <select
              aria-label="Seller demo scenario"
              className="sap-select"
              style={{ width: 'auto', minHeight: '36px' }}
              value={scenario}
              onChange={(event) => {
                const next = event.target.value as SellerDemoScenario;
                setWalletConnected(next !== 'wallet_disconnected');
                setSupportedNetwork(next !== 'wrong_network');
                setSessionEpoch((n) => n + 1);
                onSelectScenario?.(next);
              }}
            >
              <option value="ready">Ready / Happy Path</option>
              <option value="wallet_disconnected">Wallet Disconnected</option>
              <option value="wrong_network">Wrong Network</option>
              <option value="stale">Stale Version Recovery</option>
              <option value="rejected">Rejected + Safe Retry</option>
            </select>
            {onExit && (
              <button type="button" className="sap-btn" onClick={onExit}>
                Exit demo
              </button>
            )}
          </div>
        </div>

        <SellerAgreementPanel
          key={scenario}
          walletAddress={walletConnected ? FIXTURE_SELLER_ADDRESS : null}
          supportedNetwork={supportedNetwork}
          authToken={walletConnected ? 'demo-bearer-token' : null}
          sessionEpoch={sessionEpoch}
          requireAuthToken={false}
          transport={fixtureHandle.transport}
          onConnectWallet={() => {
            setWalletConnected(true);
            setSessionEpoch((n) => n + 1);
          }}
          now={() => Date.parse('2026-12-21T12:00:00.000Z')}
        />
      </div>
    </main>
  );
}

export default SellerAgreementDemo;
