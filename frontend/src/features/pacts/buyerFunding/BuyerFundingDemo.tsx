import { useMemo, useState } from 'react';
import { BuyerFundingJourney } from './BuyerFundingJourney';
import {
  FIXTURE_BUYER,
  FIXTURE_OTHER_ACCOUNT,
  FIXTURE_PACT_ID,
  FIXTURE_SCENARIOS,
  FIXTURE_TERMS_DIGEST,
  createFixtureBuyerFundingGateway,
  type FixtureScenario,
} from './fixtureGateway';
import { createDemoClock } from './demoRoute';
import type { FundingNetwork } from './types';
import './BuyerFundingJourney.css';

interface DemoWallet {
  readonly address: string | null;
  readonly network: FundingNetwork | null;
}

export interface BuyerFundingDemoProps {
  readonly scenario: FixtureScenario;
  readonly onSelectScenario?: (scenario: FixtureScenario) => void;
  readonly onExit?: () => void;
}

/**
 * Walkthrough of the buyer journey against the deterministic fixture gateway.
 * Uses a simulated wallet: no real wallet, account or network is touched.
 */
export function BuyerFundingDemo({ scenario, onSelectScenario, onExit }: BuyerFundingDemoProps) {
  const [wallet, setWallet] = useState<DemoWallet>({ address: null, network: null });
  // The host keys this component by scenario, so each scenario gets a fresh clock and wallet.
  const clock = useMemo(() => createDemoClock(), []);
  const gateway = useMemo(
    () => createFixtureBuyerFundingGateway({ scenario, now: clock.now }),
    [scenario, clock],
  );
  const link = useMemo(
    () => ({ pactId: FIXTURE_PACT_ID, pinnedTermsDigest: FIXTURE_TERMS_DIGEST }),
    [],
  );

  return (
    <main className="pacts-demo" style={{ padding: '24px clamp(12px, 4vw, 48px) 48px' }}>
      <div className="bfj" style={{ gap: 12 }}>
        <div className="bfj-notice bfj-notice--info" role="note">
          <p>
            <strong>Demo.</strong> Synthetic testnet fixture with a simulated wallet. No real wallet
            is used and no funds move.
          </p>
          {onExit ? (
            <button type="button" className="bfj-link-button" onClick={onExit}>
              Exit demo
            </button>
          ) : null}
        </div>

        <div className="bfj-card">
          <label htmlFor="bfj-demo-scenario" className="bfj-title">
            Scenario
          </label>
          <select
            id="bfj-demo-scenario"
            className="bfj-button"
            value={scenario}
            onChange={(event) => {
              onSelectScenario?.(event.target.value as FixtureScenario);
            }}
          >
            {FIXTURE_SCENARIOS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="bfj-muted">
            {FIXTURE_SCENARIOS.find((option) => option.id === scenario)?.description}
          </p>
          <div className="bfj-actions" role="group" aria-label="Simulated wallet">
            <button
              type="button"
              className="bfj-button"
              onClick={() => setWallet({ address: FIXTURE_BUYER, network: 'testnet' })}
            >
              Connect as buyer
            </button>
            <button
              type="button"
              className="bfj-button"
              onClick={() =>
                setWallet((current) => ({
                  address: FIXTURE_OTHER_ACCOUNT,
                  network: current.network ?? 'testnet',
                }))
              }
            >
              Switch account
            </button>
            <button
              type="button"
              className="bfj-button"
              onClick={() =>
                setWallet((current) => ({
                  address: current.address ?? FIXTURE_BUYER,
                  network: current.network === 'mainnet' ? 'testnet' : 'mainnet',
                }))
              }
            >
              Toggle network
            </button>
            <button
              type="button"
              className="bfj-button"
              onClick={() => setWallet({ address: null, network: null })}
            >
              Disconnect
            </button>
            <button type="button" className="bfj-button" onClick={() => clock.skip(2 * 60_000)}>
              Skip ahead 2 minutes
            </button>
          </div>
          <p className="bfj-muted">
            Wallet:{' '}
            {wallet.address
              ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}`
              : 'disconnected'}
            {wallet.network ? ` on ${wallet.network}` : ''}
          </p>
        </div>

        <BuyerFundingJourney
          key={scenario}
          link={link}
          walletAddress={wallet.address}
          walletNetwork={wallet.network}
          gateway={gateway}
          now={clock.now}
          statusPollMs={1500}
          onConnectWallet={() => setWallet({ address: FIXTURE_BUYER, network: 'testnet' })}
        />
      </div>
    </main>
  );
}

export default BuyerFundingDemo;
