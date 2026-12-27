import { useMemo, type ReactNode } from 'react';
import { Link2, Lock, RefreshCw, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useWallet } from '@/context/WalletContext';
import WalletConnectButton from '@/components/WalletConnectButton';
import { buildPactPath, type PactRoute } from './routing';
import { usePactCommitment } from './usePactCommitment';
import { buildPactViewModel, type PactRouteKind } from './viewModel';
import './pacts.css';

interface PactRoutePageProps {
  route: PactRoute;
  onNavigate: (route: PactRoute) => void;
}

function RouteLink({
  route,
  onNavigate,
  children,
}: {
  route: PactRoute;
  onNavigate: (route: PactRoute) => void;
  children: ReactNode;
}) {
  const href = buildPactPath(route);
  return (
    <a
      href={href}
      className="pact-link"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onNavigate(route);
      }}
    >
      {children}
    </a>
  );
}

function formatTimestamp(timestamp: number | null): string {
  return timestamp ? new Date(timestamp).toLocaleString() : 'an unknown time';
}

function PactDetailView({
  kind,
  pactId,
  onNavigate,
}: {
  kind: PactRouteKind;
  pactId: string;
  onNavigate: (route: PactRoute) => void;
}) {
  const wallet = useWallet();
  const shouldFetch = kind !== 'pact' || Boolean(wallet.address);
  const { loading, revalidating, error, commitment, origin, cachedAt, revalidatedAt, online, revalidate } =
    usePactCommitment(pactId, shouldFetch);

  const view = useMemo(
    () =>
      buildPactViewModel({
        kind,
        pactId,
        walletAddress: wallet.address,
        loading,
        error,
        commitment,
        nowMs: Date.now(),
        online,
        origin,
        cachedAt,
        revalidatedAt,
      }),
    [
      kind,
      pactId,
      wallet.address,
      loading,
      error,
      commitment,
      online,
      origin,
      cachedAt,
      revalidatedAt,
    ],
  );

  const handleRevalidate = () => {
    void revalidate();
  };

  const heading =
    kind === 'invite'
      ? 'Pact Invite'
      : kind === 'receipt'
        ? 'Settlement Receipt'
        : 'Private Pact';

  const subtitle =
    kind === 'invite'
      ? 'A shared invite link. Private terms stay encrypted and are never part of this URL.'
      : kind === 'receipt'
        ? 'A durable proof of the recorded pact outcome. It never includes private terms.'
        : 'This pact is visible only to its issuer and counterparty.';

  const readOnlyTitle =
    view.state === 'ready' && view.dataFreshness === 'offline-cache'
      ? 'Offline — showing a read-only cached copy.'
      : view.state === 'ready' && view.dataFreshness === 'stale-cache'
        ? 'Cached data is stale — read-only.'
        : 'Cached copy — read-only.';

  return (
    <section className="pact-page" aria-labelledby="pact-page-title">
      <div className="pact-card">
        <div className="pact-eyebrow">
          <Link2 size={14} aria-hidden="true" /> Pact #{pactId}
        </div>
        <h1 id="pact-page-title" className="pact-title">
          {heading}
        </h1>
        <p className="pact-subtitle">{subtitle}</p>

        {view.state === 'wallet-required' && (
          <div className="pact-state" role="status" aria-live="polite">
            <Lock size={20} aria-hidden="true" />
            <div>
              <strong>Connect your wallet to open this private pact.</strong>
              <p>
                No pact details are shown before you connect. Only the issuer or counterparty can
                see this page.
              </p>
              <WalletConnectButton variant="light" />
            </div>
          </div>
        )}

        {view.state === 'loading' && (
          <div className="pact-state" role="status" aria-live="polite">
            <RefreshCw size={18} aria-hidden="true" className="pact-spin" />
            <div>
              <strong>Loading pact information…</strong>
              <p>Public metadata only. Private terms are not loaded.</p>
            </div>
          </div>
        )}

        {view.state === 'restricted' && (
          <div className="pact-state" role="alert">
            <Lock size={18} aria-hidden="true" />
            <div>
              <strong>This private pact is not shared with this wallet.</strong>
              <p>
                Connected wallet: {wallet.address}. Switch to the issuer or counterparty wallet to
                view details.
              </p>
            </div>
          </div>
        )}

        {view.state === 'empty' && (
          <div className="pact-state" role="status">
            <AlertTriangle size={18} aria-hidden="true" />
            <div>
              <strong>No pact found for this link.</strong>
              <p>The link is valid, but no indexed pact exists with ID #{pactId}.</p>
            </div>
          </div>
        )}

        {view.state === 'offline' && (
          <div className="pact-state" role="status" aria-live="polite">
            <AlertTriangle size={18} aria-hidden="true" />
            <div>
              <strong>You are offline and no cached copy is available.</strong>
              <p>
                Connect to the network to revalidate live data. Cached data never authorizes
                signing or reporting settlement.
              </p>
              {error && (
                <p className="pact-state-detail" role="alert">
                  {error}
                </p>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleRevalidate}
                disabled={revalidating}
                aria-busy={revalidating}
              >
                {revalidating ? 'Checking live data…' : 'Revalidate live data'}
              </button>
            </div>
          </div>
        )}

        {view.state === 'error' && (
          <div className="pact-state pact-state-error" role="alert">
            <AlertTriangle size={18} aria-hidden="true" />
            <div>
              <strong>Could not load this pact.</strong>
              <p>{view.message}</p>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleRevalidate}
                disabled={revalidating}
                aria-busy={revalidating}
              >
                {revalidating ? 'Checking live data…' : 'Revalidate live data'}
              </button>
            </div>
          </div>
        )}

        {view.state === 'ready' && (
          <div className="pact-details">
            {view.readOnly ? (
              <div className="pact-state pact-state-warning" role="status" aria-live="polite">
                <AlertTriangle size={18} aria-hidden="true" />
                <div>
                  <strong>{readOnlyTitle}</strong>
                  <p>
                    This copy was saved {formatTimestamp(view.cachedAt)}. Cached information cannot
                    authorize signing or reporting settlement. Revalidate live data before you
                    continue.
                  </p>
                  {!online && (
                    <p className="pact-state-detail">
                      You are offline. Connect to the network to revalidate.
                    </p>
                  )}
                  {view.notice && (
                    <p className="pact-state-detail" role="alert">
                      Last live check failed: {view.notice}
                    </p>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleRevalidate}
                    disabled={revalidating}
                    aria-busy={revalidating}
                  >
                    {revalidating ? 'Checking live data…' : 'Revalidate live data'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="pact-live-status" role="status" aria-live="polite">
                <ShieldCheck size={16} aria-hidden="true" />
                <span>
                  Live data checked {formatTimestamp(view.revalidatedAt)}.
                  {view.notice ? ` Last live check failed: ${view.notice}` : ''}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleRevalidate}
                  disabled={revalidating}
                  aria-busy={revalidating}
                >
                  {revalidating ? 'Checking…' : 'Revalidate'}
                </button>
              </div>
            )}

            <div className="pact-badges">
              <span className={`badge ${view.summary.status.toLowerCase()}`}>
                <span className="badge-dot"></span>
                {view.summary.status}
              </span>
              {view.summary.outcome && (
                <span className="pact-chip">Outcome: {view.summary.outcome}</span>
              )}
              {view.summary.stale && (
                <span className="pact-chip pact-chip-warning">Overdue — awaiting attestation</span>
              )}
              {view.readOnly && <span className="pact-chip pact-chip-warning">Read-only cache</span>}
            </div>

            <dl className="pact-facts">
              <div>
                <dt>Pact ID</dt>
                <dd>#{view.summary.id}</dd>
              </div>
              <div>
                <dt>Due</dt>
                <dd>{new Date(view.summary.dueAt * 1000).toLocaleString()}</dd>
              </div>
              {view.summary.parties && (
                <>
                  <div>
                    <dt>Issuer</dt>
                    <dd className="pact-mono">
                      <RouteLink
                        route={{ kind: 'profile', address: view.summary.parties[0].address }}
                        onNavigate={onNavigate}
                      >
                        {view.summary.parties[0].address}
                      </RouteLink>
                    </dd>
                  </div>
                  <div>
                    <dt>Counterparty</dt>
                    <dd className="pact-mono">
                      <RouteLink
                        route={{ kind: 'profile', address: view.summary.parties[1].address }}
                        onNavigate={onNavigate}
                      >
                        {view.summary.parties[1].address}
                      </RouteLink>
                    </dd>
                  </div>
                </>
              )}
              {view.summary.settlementRef && (
                <div>
                  <dt>Receipt reference</dt>
                  <dd className="pact-mono">{view.summary.settlementRef}</dd>
                </div>
              )}
            </dl>

            <div className="pact-note" role="note">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>
                Terms are not included in shared URLs. Encrypted terms are fetched separately and
                decrypted only in your browser by a pact party.
              </span>
            </div>

            <div className="pact-live-actions" role="group" aria-label="Actions that need live data">
              <strong>Actions that need live data</strong>
              <ul>
                <li>
                  Sign transaction:{' '}
                  {view.liveActions.sign.allowed
                    ? 'available with the current live data.'
                    : view.liveActions.sign.message}
                </li>
                <li>
                  Report settlement:{' '}
                  {view.liveActions['report-settlement'].allowed
                    ? 'available with the current live data.'
                    : view.liveActions['report-settlement'].message}
                </li>
              </ul>
            </div>

            {kind === 'invite' && !wallet.address && (
              <div className="pact-state" role="status">
                <Lock size={18} aria-hidden="true" />
                <div>
                  <strong>Connect a wallet to see the parties on this invite.</strong>
                  <WalletConnectButton variant="light" />
                </div>
              </div>
            )}

            <div className="pact-actions">
              {kind === 'invite' && (
                <RouteLink route={{ kind: 'pact', pactId }} onNavigate={onNavigate}>
                  Open private pact
                </RouteLink>
              )}
              {kind === 'pact' && (
                <RouteLink route={{ kind: 'receipt', pactId }} onNavigate={onNavigate}>
                  View receipt
                </RouteLink>
              )}
              {kind !== 'receipt' && (
                <RouteLink route={{ kind: 'dashboard-page', page: 'attest' }} onNavigate={onNavigate}>
                  Attest or report outcome
                </RouteLink>
              )}
              <RouteLink route={{ kind: 'support', caseId: null }} onNavigate={onNavigate}>
                Need help?
              </RouteLink>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function SupportView({
  caseId,
  onNavigate,
}: {
  caseId: string | null;
  onNavigate: (route: PactRoute) => void;
}) {
  const wallet = useWallet();

  return (
    <section className="pact-page" aria-labelledby="support-title">
      <div className="pact-card">
        <div className="pact-eyebrow">
          <ShieldCheck size={14} aria-hidden="true" /> Support
        </div>
        <h1 id="support-title" className="pact-title">
          Pact support and recovery
        </h1>
        <p className="pact-subtitle">
          Use this page when a shared link, wallet session or receipt does not load as expected.
          Support references never include private agreement text.
        </p>

        {caseId ? (
          <div className="pact-state" role="status">
            <ShieldCheck size={18} aria-hidden="true" />
            <div>
              <strong>Support case reference: {caseId}</strong>
              <p>
                The reference format is valid. Case details need an authenticated support session
                and are not shown on this public route.
              </p>
            </div>
          </div>
        ) : (
          <div className="pact-state" role="status">
            <div>
              <strong>No support case selected.</strong>
              <p>Choose one of the recovery steps below.</p>
            </div>
          </div>
        )}

        <dl className="pact-facts">
          <div>
            <dt>Wallet</dt>
            <dd>{wallet.address ? `Connected (${wallet.address})` : 'Disconnected'}</dd>
          </div>
          <div>
            <dt>Link behavior</dt>
            <dd>Shared links reload on this device and keep their pact ID.</dd>
          </div>
        </dl>

        <div className="pact-actions">
          <RouteLink route={{ kind: 'dashboard-page', page: 'lookup' }} onNavigate={onNavigate}>
            Look up a pact by ID
          </RouteLink>
          <RouteLink route={{ kind: 'docs' }} onNavigate={onNavigate}>
            Read the docs
          </RouteLink>
          <RouteLink route={{ kind: 'landing' }} onNavigate={onNavigate}>
            Go to home
          </RouteLink>
        </div>
      </div>
    </section>
  );
}

function InvalidRouteView({
  route,
  onNavigate,
}: {
  route: Extract<PactRoute, { kind: 'malformed' | 'not-found' }>;
  onNavigate: (route: PactRoute) => void;
}) {
  const malformed = route.kind === 'malformed';
  return (
    <section className="pact-page" aria-labelledby="route-error-title">
      <div className="pact-card">
        <div className="pact-eyebrow">
          <AlertTriangle size={14} aria-hidden="true" /> {malformed ? 'Invalid link' : 'Not found'}
        </div>
        <h1 id="route-error-title" className="pact-title">
          {malformed ? 'This link is not valid.' : 'This page does not exist.'}
        </h1>
        <p className="pact-subtitle" role="alert">
          {malformed
            ? route.reason
            : 'The address is not part of Pactum. No pact details were loaded.'}
        </p>
        <div className="pact-actions">
          <RouteLink route={{ kind: 'landing' }} onNavigate={onNavigate}>
            Go to home
          </RouteLink>
          <RouteLink route={{ kind: 'support', caseId: null }} onNavigate={onNavigate}>
            Get support
          </RouteLink>
        </div>
      </div>
    </section>
  );
}

export default function PactRoutePage({ route, onNavigate }: PactRoutePageProps) {
  if (route.kind === 'invite' || route.kind === 'pact' || route.kind === 'receipt') {
    return <PactDetailView kind={route.kind} pactId={route.pactId} onNavigate={onNavigate} />;
  }
  if (route.kind === 'support') {
    return <SupportView caseId={route.caseId} onNavigate={onNavigate} />;
  }
  if (route.kind === 'malformed' || route.kind === 'not-found') {
    return <InvalidRouteView route={route} onNavigate={onNavigate} />;
  }
  return null;
}
