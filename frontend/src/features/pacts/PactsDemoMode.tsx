import { useEffect, useState } from 'react';
import './PactsDemoMode.css';
import {
  DEMO_DISCLAIMER,
  DEMO_EMPTY_MESSAGE,
  DEMO_LOADING_MESSAGE,
  DEMO_WALLET_STATUS,
  applyDemoAction,
  createInitialDemoState,
  createReadyDemoState,
  dismissDemoError,
  getAvailableActions,
  getDemoSummary,
  getRoleGuidance,
  getStatusMeta,
  getWalkthroughLinks,
  resetDemoState,
  selectDemoAgreement,
  type DemoActionId,
  type DemoRole,
  type DemoState,
} from './demoEngine';

interface PactsDemoModeProps {
  role: DemoRole;
  onSelectRole: (role: DemoRole) => void;
  onExit: () => void;
}

const ROLE_LABELS: Record<DemoRole, string> = {
  buyer: 'Buyer walkthrough',
  seller: 'Seller walkthrough',
};

export default function PactsDemoMode({ role, onSelectRole, onExit }: PactsDemoModeProps) {
  const [state, setState] = useState<DemoState>(() => createInitialDemoState(role));
  const links = getWalkthroughLinks();
  const guidance = getRoleGuidance(role);

  useEffect(() => {
    setState(createInitialDemoState(role));
    const timer = window.setTimeout(() => {
      setState(createReadyDemoState(role));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [role]);

  const selected =
    state.agreements.find((agreement) => agreement.id === state.selectedId) ??
    state.agreements[0] ??
    null;
  const summary = getDemoSummary(state.agreements);
  const actions = selected ? getAvailableActions(role, selected.status) : [];
  const selectedStatusMeta = selected ? getStatusMeta(selected.status) : null;

  const handleAction = (actionId: DemoActionId) => {
    if (!selected) return;
    setState((current) => applyDemoAction(current, selected.id, actionId));
  };

  const handleSelectAgreement = (agreementId: string) => {
    setState((current) => selectDemoAgreement(current, agreementId));
  };

  const handleReset = () => {
    setState(resetDemoState(role));
  };

  return (
    <div className="pacts-demo" data-demo-mode="simulated">
      <header className="pacts-demo-header">
        <button type="button" className="pacts-demo-back" onClick={onExit}>
          ← Back to Pactum
        </button>
        <div className="pacts-demo-heading">
          <span className="pacts-demo-kicker">Payment Pacts</span>
          <h1>Simulated demo mode</h1>
        </div>
        <span className="pacts-demo-flag" role="note">
          SIMULATED · NO WALLET · NO FUNDS
        </span>
      </header>

      <div className="pacts-demo-banner" role="note">
        <span className="pacts-demo-banner-icon" aria-hidden="true">
          ⓘ
        </span>
        <p>{DEMO_DISCLAIMER}</p>
      </div>

      <nav className="pacts-demo-roles" aria-label="Demo walkthroughs">
        {(['buyer', 'seller'] as DemoRole[]).map((candidate) => (
          <a
            key={candidate}
            href={links[candidate]}
            className={`pacts-demo-role-link ${role === candidate ? 'active' : ''}`}
            aria-current={role === candidate ? 'page' : undefined}
            onClick={(event) => {
              event.preventDefault();
              onSelectRole(candidate);
            }}
          >
            <span className="pacts-demo-role-icon" aria-hidden="true">
              {candidate === 'buyer' ? '◆' : '◇'}
            </span>
            {ROLE_LABELS[candidate]}
          </a>
        ))}
      </nav>

      <div className="pacts-demo-wallet" role="status">
        <span className="pacts-demo-wallet-icon" aria-hidden="true">
          ⚿
        </span>
        <span>{DEMO_WALLET_STATUS}</span>
      </div>

      <section className="pacts-demo-card pacts-demo-guidance" aria-labelledby="pacts-demo-guidance-title">
        <h2 id="pacts-demo-guidance-title">{guidance.title}</h2>
        <p>{guidance.intro}</p>
        <ol>
          {guidance.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </section>

      {state.error && (
        <div className="pacts-demo-alert" role="alert">
          <span aria-hidden="true">!</span>
          <div>
            <strong>Demo action failed.</strong>
            <p>{state.error}</p>
            <div className="pacts-demo-alert-actions">
              <button
                type="button"
                className="pacts-demo-btn"
                onClick={() => setState((current) => dismissDemoError(current))}
              >
                Dismiss
              </button>
              <button type="button" className="pacts-demo-btn" onClick={handleReset}>
                Reset demo
              </button>
            </div>
          </div>
        </div>
      )}

      {state.status === 'loading' && (
        <div className="pacts-demo-state" role="status" aria-live="polite">
          <span className="pacts-demo-spinner" aria-hidden="true"></span>
          {DEMO_LOADING_MESSAGE}
        </div>
      )}

      {state.status === 'ready' && state.agreements.length === 0 && (
        <div className="pacts-demo-state" role="status">
          <p>{DEMO_EMPTY_MESSAGE}</p>
          <button type="button" className="pacts-demo-btn primary" onClick={handleReset}>
            Reset demo
          </button>
        </div>
      )}

      {state.status === 'ready' && state.agreements.length > 0 && (
        <>
          <div className="pacts-demo-summary" aria-label="Simulated agreement summary">
            <span>
              <strong>{summary.total}</strong> simulated agreements
            </span>
            <span>
              <strong>{summary.open}</strong> open
            </span>
            <span>
              <strong>{summary.completed}</strong> completed
            </span>
          </div>

          {state.lastMessage && (
            <div className="pacts-demo-success" role="status" aria-live="polite">
              <span aria-hidden="true">✓</span>
              <p>{state.lastMessage}</p>
            </div>
          )}

          <div className="pacts-demo-layout">
            <section className="pacts-demo-card" aria-labelledby="pacts-demo-list-title">
              <div className="pacts-demo-card-head">
                <h2 id="pacts-demo-list-title">Simulated agreements</h2>
                <button type="button" className="pacts-demo-btn" onClick={handleReset}>
                  Reset demo
                </button>
              </div>
              <ul className="pacts-demo-list">
                {state.agreements.map((agreement) => {
                  const meta = getStatusMeta(agreement.status);
                  const isSelected = selected?.id === agreement.id;
                  return (
                    <li key={agreement.id}>
                      <button
                        type="button"
                        className={`pacts-demo-item ${isSelected ? 'selected' : ''}`}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectAgreement(agreement.id)}
                      >
                        <span className="pacts-demo-item-title">{agreement.title}</span>
                        <span className="pacts-demo-item-parties">
                          {agreement.buyerName} → {agreement.sellerName}
                        </span>
                        <span className={`pacts-demo-status tone-${meta.tone}`}>
                          <span aria-hidden="true">{meta.icon}</span>
                          {meta.label}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>

            {selected && selectedStatusMeta && (
              <section className="pacts-demo-card pacts-demo-detail" aria-labelledby="pacts-demo-detail-title">
                <div className="pacts-demo-card-head">
                  <div>
                    <span className="pacts-demo-sim-label">Simulated agreement</span>
                    <h2 id="pacts-demo-detail-title">{selected.title}</h2>
                  </div>
                  <span className={`pacts-demo-status tone-${selectedStatusMeta.tone}`}>
                    <span aria-hidden="true">{selectedStatusMeta.icon}</span>
                    {selectedStatusMeta.label}
                  </span>
                </div>

                <p className="pacts-demo-status-desc">{selectedStatusMeta.description}</p>

                <dl className="pacts-demo-details">
                  <div>
                    <dt>Buyer</dt>
                    <dd>{selected.buyerName}</dd>
                  </div>
                  <div>
                    <dt>Seller</dt>
                    <dd>{selected.sellerName}</dd>
                  </div>
                  <div>
                    <dt>Deliverable</dt>
                    <dd>{selected.deliverable}</dd>
                  </div>
                  <div>
                    <dt>Timing</dt>
                    <dd>{selected.dueLabel}</dd>
                  </div>
                </dl>

                <h3>Simulated terms</h3>
                <ul className="pacts-demo-terms">
                  {selected.terms.map((term) => (
                    <li key={term}>{term}</li>
                  ))}
                </ul>

                <div className="pacts-demo-actions">
                  {actions.length > 0 ? (
                    actions.map((action) => (
                      <button
                        key={action.id}
                        type="button"
                        className="pacts-demo-btn primary"
                        onClick={() => handleAction(action.id)}
                      >
                        <span>{action.label}</span>
                        <small>{action.description}</small>
                      </button>
                    ))
                  ) : (
                    <p className="pacts-demo-no-action">
                      No {role} action is available at this step. Switch to the{' '}
                      <a
                        href={role === 'buyer' ? links.seller : links.buyer}
                        onClick={(event) => {
                          event.preventDefault();
                          onSelectRole(role === 'buyer' ? 'seller' : 'buyer');
                        }}
                      >
                        {role === 'buyer' ? 'seller' : 'buyer'} walkthrough
                      </a>{' '}
                      to move this simulated agreement forward.
                    </p>
                  )}
                </div>
              </section>
            )}
          </div>
        </>
      )}

      <footer className="pacts-demo-footer">
        <p>
          This demo runs only in this browser tab. Reloading or resetting restores the example
          agreements. No wallet, signature, network request, or contract call is used.
        </p>
      </footer>
    </div>
  );
}
