import { CommitmentSignIn } from '@/components/CommitmentSignIn';
import { formatOnChainId } from '@pactum/domain';
import { useState, useEffect, useMemo, lazy, Suspense, type FormEvent } from 'react';

import './App.css';
import './WorkspaceTheme.css';
import LandingPage from './components/LandingPage';
import DocsPage from './components/DocsPage';
import PaymentPactFlows from './components/PaymentPactFlows';
import StatusAndMoneyReference from './components/StatusAndMoneyReference';
import { LegacyStatusBadge } from './components/StatusBadge';
import RemoteErrorBoundary from './components/RemoteErrorBoundary';
import FreighterInstallModal from './components/FreighterInstallModal';
import WalletConnectButton from './components/WalletConnectButton';
import DecryptTermsModal from './components/DecryptTermsModal';
import {
  ExperimentalFeatureErrorNotice,
  ExperimentalFeatureGate,
} from './components/ExperimentalFeature';
import { ErrorBoundary } from './components/ErrorBoundary';
import { experimentalFeatures, retireMeshServiceWorker } from './lib/experimentalFeatures';
import { useCommitments } from './hooks/useCommitments';
import { fetchEncryptedTerms, fetchCommitmentById } from './lib/api';
import type { Commitment, CommitmentStatus } from './lib/api';
import { useWallet } from './context/WalletContext';
import { wsClient } from './lib/wsClient';
import type { WalletProvider } from './lib/wallet';
import {
  submitAttest,
  submitDispute,
  submitResolve,
  submitInitRegistry,
  lookupSorobanTransaction,
} from './lib/sorobanTxHelpers';
import { IndexerModeToggle, useIndexerMode } from './context/IndexerModeContext';
import { Menu, X, User, Lock } from 'lucide-react';
import { SentryErrorBoundary } from './components/SentryErrorBoundary';
import FundingPrerequisitesPage from './features/pacts/FundingPrerequisitesPage';
import PublicReceiptPage from './features/pacts/PublicReceiptPage';
import ExplorerLink from './features/pacts/ExplorerLink';
import SessionRecoveryPanel from './features/pacts/SessionRecoveryPanel';
import { createHttpRoleEligibilityChecker } from './features/pacts/sessionRecoveryApi';
import SellerDeliveryPanel from './features/pacts/SellerDeliveryPanel';
import { FeatureErrorBoundary } from './features/pacts/components/FeatureErrorBoundary';
import { MoneyActionNotice } from './features/pacts/components/MoneyActionNotice';
import { UnsettledMoneyActions } from './features/pacts/components/UnsettledMoneyActions';
import { useMoneyAction } from './features/pacts/useMoneyAction';
import ReceiptPanel from './features/pacts/ReceiptPanel';
import { PactDetailPage } from './features/pacts/PactDetailPage';
import PactRoutePage from './features/pacts/PactRoutePage';
import { buildPactPath, parsePactRoute, pageToPactRoute, routeToPage, type PactRoute } from './features/pacts/routing';
import DeviceAuthorityPanel from './components/DeviceAuthorityPanel';
import {
  DisputeRefundJourneyPanel,
  PactsDemoMode,
  PrivateClaimPresentationPanel,
  SELLER_DEMO_PREFIX,
  SellerAgreementDemo,
  SellerAgreementPanel,
  SellerProfilePanel,
  createHttpSellerAgreementTransport,
  isValidSellerAddress,
  normalizeSellerAddress,
  parseDemoRoute,
  type DemoRole,
  type SellerDemoScenario,
} from './features/pacts';
import { signInWithFreighter } from './lib/walletSession';
import {
  BUYER_FUNDING_DEMO_PREFIX,
  BuyerFundingDemo,
  parseBuyerFundingDemoRoute,
  type FixtureScenario,
} from './features/pacts/buyerFunding';
import { fetchArbitrator, fetchCommitmentStatusFromRpc } from './lib/soroban';
import { formatDeadline } from './lib/deadlinePresentation';
import { useTransactionPreviewGate } from './features/pacts/components/TransactionPreviewDialog';

const sessionRoleChecker = createHttpRoleEligibilityChecker();

interface CommitmentItemProps {
  commitment: Commitment;
  connectedAddress: string | null;
  provider: WalletProvider | null;
  onViewDetail?: (id: string) => void;
}

function CommitmentItem({
  commitment,
  connectedAddress,
  provider,
  onViewDetail,
}: CommitmentItemProps) {
  const [showDecryptModal, setShowDecryptModal] = useState(false);
  const [ciphertext, setCiphertext] = useState<string | null>(null);
  const [loadingCiphertext, setLoadingCiphertext] = useState(false);

  const handleDecryptClick = async () => {
    if (ciphertext) {
      setShowDecryptModal(true);
      return;
    }
    setLoadingCiphertext(true);
    try {
      const res = await fetchEncryptedTerms(String(commitment.id));
      setCiphertext(res.ciphertext);
      setShowDecryptModal(true);
    } catch (err) {
      console.error('[CommitmentItem] Failed to fetch ciphertext:', err);
    } finally {
      setLoadingCiphertext(false);
    }
  };

  return (
    <>
      <div
        className="commitment-item"
        key={commitment.id}
        data-testid={`commitment-item-${commitment.id}`}
        style={{ cursor: onViewDetail ? 'pointer' : 'default' }}
        onClick={() => onViewDetail?.(commitment.id)}
      >
        <div className="commitment-avatar" style={{ background: '#e8e4f3', color: '#5b4d8a' }}>
          {commitment.issuer.charAt(0)}
        </div>
        <div className="commitment-info">
          <div
            className="commitment-id"
            style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            Commitment #{commitment.id}
            {commitment.encrypted && (
              <span
                title="Terms are end-to-end encrypted"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '3px',
                  fontSize: '10px',
                  fontWeight: '700',
                  color: '#4f46e5',
                  background: '#eef2ff',
                  padding: '1px 6px',
                  borderRadius: '100px',
                  border: '1px solid #a5b4fc',
                }}
              >
                <Lock size={9} /> E2E Encrypted
              </span>
            )}
          </div>
          <div className="commitment-parties">
            {commitment.issuer} &rarr; {commitment.counterparty}
          </div>
          <div className="commitment-due">{formatDeadline(commitment.due_at)}</div>
        </div>
        <div
          className="commitment-status"
          style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' }}
        >
          <LegacyStatusBadge status={commitment.status} />
          {commitment.encrypted && (
            <button
              type="button"
              id={`decrypt-btn-${commitment.id}`}
              onClick={(event) => {
                event.stopPropagation();
                void handleDecryptClick();
              }}
              disabled={loadingCiphertext}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '11px',
                fontWeight: '700',
                color: '#4f46e5',
                background: '#eef2ff',
                border: '1px solid #a5b4fc',
                borderRadius: '6px',
                padding: '3px 8px',
                cursor: loadingCiphertext ? 'wait' : 'pointer',
              }}
            >
              <Lock size={10} />
              {loadingCiphertext ? 'Loading…' : 'Decrypt Terms'}
            </button>
          )}
        </div>
      </div>

      {showDecryptModal && ciphertext && connectedAddress && (
        <DecryptTermsModal
          commitmentId={commitment.id}
          ciphertext={ciphertext}
          issuerAddress={commitment.issuer}
          counterpartyAddress={commitment.counterparty}
          viewerAddress={connectedAddress}
          isFreighter={provider === 'freighter'}
          onClose={() => setShowDecryptModal(false)}
        />
      )}
    </>
  );
}

function renderCommitmentItem(
  commitment: Commitment,
  connectedAddress: string | null,
  provider: WalletProvider | null,
  onViewDetail?: (id: string) => void,
) {
  return (
    <CommitmentItem
      key={commitment.id}
      commitment={commitment}
      connectedAddress={connectedAddress}
      provider={provider}
      onViewDetail={onViewDetail}
    />
  );
}

function LocalIndexerNotice() {
  const { mode, syncState, lastError, retentionGapDetected } = useIndexerMode();
  if (mode !== 'local') return null;

  if (syncState === 'error') {
    return (
      <div className="inline-alert warning">
        Local Indexer error: {lastError ?? 'unknown error'}. Switch back to Cloud Indexer if this
        persists.
      </div>
    );
  }

  return (
    <div className="inline-alert info">
      Local Indexer is active — commitments are read directly from Soroban RPC via this browser's
      IndexedDB, bypassing the backend.
      {retentionGapDetected &&
        " Some older history may be missing (outside the RPC provider's event retention window) — switch to Cloud Indexer for full history."}
    </div>
  );
}

function InlineWalletError() {
  const { error, errorCode, clearError } = useWallet();
  return errorCode === 'NOT_INSTALLED' ? (
    <FreighterInstallModal error={error} onDismiss={clearError} />
  ) : null;
}

// Loaded at runtime from independently compiled/deployed remotes over Module Federation, not
// bundled into the host — see vite.config.ts `remotes` and docs/module-federation.md.
const CreateCommitmentWizard = lazy(() => import('wizard/CreateCommitmentWizard'));
const ReputationDashboard = lazy(() => import('dashboard/ReputationDashboard'));

// Experimental entrypoints (Issue #401): mesh, optimistic rollup, and the CRDT
// sync bridge are disabled by default (see lib/experimentalFeatures.ts) and
// must not be part of the payment shell's startup graph. They are therefore
// only ever reached through these lazy imports, and only rendered when their
// explicit opt-in flag is on — a disabled feature loads no module, starts no
// worker/service worker/interval, and shows an explicit disabled notice at
// its entrypoint instead.
const MeshNetworkMonitor = lazy(() =>
  import('./components/MeshNetworkMonitor').then((m) => ({ default: m.MeshNetworkMonitor })),
);
const RollupStatusPanel = lazy(() => import('./components/RollupStatusPanel'));
const ExperimentalSyncCache = lazy(() => import('./components/ExperimentalSyncCache'));

function RemoteFallback({ label }: { label: string }) {
  return <div className="inline-alert info">Loading {label}…</div>;
}

export default function App() {
  const wallet = useWallet();
  const handlePactSignIn = async () => {
    if (!wallet.address || wallet.provider !== 'freighter') {
      throw new Error('Connect Freighter to sign in to Payment Pacts.');
    }
    const session = await signInWithFreighter(wallet.address);
    wallet.setAuthSession(session.token, session.linkedAddresses);
  };
  const connectedAddress = wallet.address;
  const reauthenticateWallet =
    connectedAddress && wallet.provider === 'freighter'
      ? () => signInWithFreighter(connectedAddress, {
          expectedEpoch: wallet.sessionEpoch,
          expectedNetworkPassphrase: wallet.networkPassphrase ?? undefined,
        })
      : undefined;
  // Experimental CRDT sync bridge (Issue #401): mounted only when explicitly
  // enabled, via a lazy chunk, so production-default builds never load the
  // Yjs/IndexedDB/BroadcastChannel/WebRTC stack at startup. When enabled,
  // WebRTC peer sync still needs a wallet that can sign an arbitrary message
  // to attest its session key (SEP-53 `signMessage`) — today that's Freighter
  // only, same gating the encryption flow already uses; wallet-disconnected
  // (address null) keeps the offline cache bridge without peer sync.
  // The bridge sits behind its own error boundary: Suspense alone does not
  // catch a rejected lazy chunk, and without a local boundary that failure
  // would reach the app-level boundary and replace/unmount the whole shell
  // (landing, docs, payments) — the opposite of the isolation this flag is
  // meant to provide. A rejected lazy import is cached, so the contained
  // notice offers a page reload rather than an in-place retry.
  const syncCacheBridge = experimentalFeatures.crdtBridge ? (
    <ErrorBoundary
      fallback={({ error }) => (
        <ExperimentalFeatureErrorNotice
          feature="crdtBridge"
          loadingLabel="CRDT sync bridge"
          error={error}
        />
      )}
    >
      <Suspense fallback={null}>
        <ExperimentalSyncCache address={wallet.provider === 'freighter' ? wallet.address : null} />
      </Suspense>
    </ErrorBoundary>
  ) : null;

  const [route, setRoute] = useState<PactRoute>(() =>
    typeof window !== 'undefined' ? parsePactRoute(window.location.href) : { kind: 'landing' },
  );
  const navigate = (next: PactRoute) => {
    const nextPath = buildPactPath(next);
    if (typeof window !== 'undefined') {
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (current !== nextPath) {
        window.history.pushState({}, '', nextPath);
      }
      window.scrollTo({ top: 0 });
    }
    setRoute(next);
    setPage(routeToPage(next) ?? 'pact-route');
  };
  const [activePage, setPage] = useState(() => {
    const initial = routeToPage(route);
    return initial ?? (route.kind === 'not-found' ? 'landing' : 'pact-route');
  });
  const setActivePage = (page: string) => {
    setPage(page);
    const next = pageToPactRoute(page);
    if (next) navigate(next);
  };
  const [commitmentStatus, setCommitmentStatus] = useState<CommitmentStatus>();
  const [reputationAddress, setReputationAddress] = useState(() =>
    route.kind === 'profile'
      ? route.address
      : 'GBY54VG5G4A7DC4D6YJ6GHD4X4QW2AR43JLYZ2QVWSHKACWK3BLDR5IX',
  );
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);
  const [selectedPactId, setSelectedPactId] = useState<string | null>(null);
  const [deliveryPactId, setDeliveryPactId] = useState('1');
  const [receiptPactId, setReceiptPactId] = useState('1');
  const [sellerAddressInput, setSellerAddressInput] = useState('');
  const [sellerLookupAddress, setSellerLookupAddress] = useState<string | null>(null);
  const [sellerFormError, setSellerFormError] = useState<string | null>(null);
  const [demoRole, setDemoRole] = useState<DemoRole>('buyer');
  const [buyerFundingScenario, setBuyerFundingScenario] = useState<FixtureScenario>('happy');
  const [sellerAgreementScenario, setSellerAgreementScenario] =
    useState<SellerDemoScenario>('ready');
  const sellerAgreementTransport = useMemo(() => createHttpSellerAgreementTransport(), []);

  const [isSubmitting, setIsSubmitting] = useState(false);
  // PACT-105: one preview gate for every money action in the host.
  const { confirmTransactionPreview, transactionPreviewDialog } = useTransactionPreviewGate();
  const previewOptions = { onPreview: confirmTransactionPreview };

  // ── PAGE: Get Commitment (id lookup) ──────────────────────────────────────
  const [lookupResult, setLookupResult] = useState<Commitment | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);

  const handleLookup = async () => {
    const raw = (document.getElementById('lookup-id') as HTMLInputElement)?.value?.trim();
    let id: string;
    try {
      id = formatOnChainId(raw ?? '');
    } catch {
      setLookupError('Enter a valid commitment id.');
      setLookupResult(null);
      return;
    }

    setLookupLoading(true);
    setLookupError(null);
    setLookupResult(null);
    try {
      const commitment = await fetchCommitmentById(id);
      if (!commitment) {
        setLookupError(`No commitment found with id ${id}.`);
      } else {
        setLookupResult(commitment);
      }
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Lookup failed.');
    } finally {
      setLookupLoading(false);
    }
  };

  // PACT-111: on-chain actions run through one guard. A failure is classified
  // (shown by <MoneyActionNotice>), never retried automatically, and an unknown
  // outcome anywhere in the app (here or in a journey panel) blocks every new
  // submission until its status has been checked.
  const onChainAction = useMoneyAction({
    operation: 'On-chain action',
    scope: 'app:on-chain',
    lookupTransaction: lookupSorobanTransaction,
  });
  const actionsLocked = isSubmitting || !onChainAction.canSubmit;

  const handleGenericSubmit = async (actionName: string, actionFn: () => Promise<any>) => {
    if (!wallet.address || !wallet.provider) {
      alert('Please connect your wallet first.');
      return;
    }
    if (actionsLocked) return;
    setIsSubmitting(true);
    try {
      const ok = await onChainAction.run(actionFn, actionName);
      if (ok) alert(`${actionName} successful!`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const commitmentsQuery = useCommitments(commitmentStatus ? { status: commitmentStatus } : {});

  const handleNavigateReputation = (addr: string) => {
    setReputationAddress(addr);
    navigate({ kind: 'profile', address: addr });
    setIsMobileMenuOpen(false);
  };

  const handleMyProfile = () => {
    if (wallet.address) {
      handleNavigateReputation(wallet.address);
    } else {
      setActivePage('profile');
      setIsMobileMenuOpen(false);
    }
  };

  const handleNavigateDemo = (role: DemoRole) => {
    setDemoRole(role);
    setActivePage('demo');
    setIsMobileMenuOpen(false);
    window.history.pushState({}, '', `/demo/pacts/${role}`);
  };

  // Seller profile lookup (PACT-123 / #455). An explicit lookup address wins;
  // otherwise the panel falls back to the connected wallet's public address.
  const effectiveSellerAddress =
    sellerLookupAddress ?? (wallet.address ? normalizeSellerAddress(wallet.address) : null);

  const handleNavigateSellerProfile = (address: string) => {
    const normalized = normalizeSellerAddress(address);
    setSellerLookupAddress(normalized);
    setSellerAddressInput(normalized);
    setSellerFormError(null);
    setActivePage('seller-profile');
    setIsMobileMenuOpen(false);
    window.history.pushState({}, '', `/seller/${encodeURIComponent(normalized)}`);
  };

  const handleSellerLookupSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = normalizeSellerAddress(sellerAddressInput);
    if (!isValidSellerAddress(normalized)) {
      setSellerFormError(
        'Enter a valid Stellar seller address: 56 characters, starting with G (no spaces).',
      );
      return;
    }
    handleNavigateSellerProfile(normalized);
  };

  const handleUseConnectedSellerWallet = () => {
    if (!wallet.address) return;
    handleNavigateSellerProfile(wallet.address);
  };

  const handleClearSellerLookup = () => {
    setSellerLookupAddress(null);
    setSellerAddressInput(wallet.address ? normalizeSellerAddress(wallet.address) : '');
    setSellerFormError(null);
  };

  useEffect(() => {
    const handleUrlChange = () => {
      const path = window.location.pathname;
      const buyerFundingScenarioFromPath = parseBuyerFundingDemoRoute(path);
      if (buyerFundingScenarioFromPath) {
        setBuyerFundingScenario(buyerFundingScenarioFromPath);
        setActivePage('buyer-funding-demo');
        return;
      }
      if (path === SELLER_DEMO_PREFIX || path.startsWith(`${SELLER_DEMO_PREFIX}/`)) {
        const seg = path.slice(SELLER_DEMO_PREFIX.length).replace(/^\/+/, '');
        const valid: SellerDemoScenario[] = [
          'ready',
          'wallet_disconnected',
          'wrong_network',
          'stale',
          'rejected',
        ];
        setSellerAgreementScenario(
          valid.includes(seg as SellerDemoScenario) ? (seg as SellerDemoScenario) : 'ready',
        );
        setActivePage('seller-agreement-demo');
        return;
      }
      if (path === '/pacts/seller' || path === '/pacts/create') {
        setActivePage('seller-create');
        return;
      }
      if (path === '/receipt' || path.startsWith('/receipt/')) {
        setActivePage('public-receipt');
        return;
      }
      const demoRoleFromPath = parseDemoRoute(path);
      if (demoRoleFromPath) {
        setDemoRole(demoRoleFromPath);
        setActivePage('demo');
        return;
      }
      if (path.startsWith('/reputation/')) {
        const addr = path.replace('/reputation/', '').trim();
        if (addr) {
          setReputationAddress(addr);
          setActivePage('reputation');
        }
      }
      if (path === '/seller' || path.startsWith('/seller/')) {
        const rawAddr = path.startsWith('/seller/')
          ? path.slice('/seller/'.length).split('/')[0]
          : '';
        let addr = rawAddr;
        try {
          addr = decodeURIComponent(rawAddr);
        } catch {
          // Keep the raw segment; the panel rejects malformed addresses explicitly.
        }
        addr = addr.trim();
        setSellerAddressInput(addr);
        setSellerLookupAddress(addr || null);
        setSellerFormError(null);
        setActivePage('seller-profile');
      }
      if (path === '/design/payment-pacts') {
        setActivePage('mobile-flows');
      }
      if (path === '/design/status-and-money') {
        setActivePage('status-money');
      }
    };
    const isLegacyPath = () => {
      const path = window.location.pathname;
      return path === '/pacts/seller' || path === '/pacts/create' ||
        path === '/receipt' || path.startsWith('/receipt/') ||
        path === '/seller' || path.startsWith('/seller/') ||
        path === '/design/payment-pacts' || Boolean(parseDemoRoute(path)) ||
        Boolean(parseBuyerFundingDemoRoute(path)) ||
        path === SELLER_DEMO_PREFIX || path.startsWith(`${SELLER_DEMO_PREFIX}/`);
    };
    const handlePopState = () => {
      const next = parsePactRoute(window.location.href);
      if (isLegacyPath()) {
        handleUrlChange();
        return;
      }
      setRoute(next);
      setPage(routeToPage(next) ?? 'pact-route');
    };
    if (isLegacyPath()) handleUrlChange();
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (route.kind === 'profile') {
      setReputationAddress(route.address);
    }
  }, [route]);

  useEffect(() => {
    wsClient.connect();
    return () => wsClient.disconnect();
  }, []);

  // Mesh disabled (production default): the flag stops new registration,
  // but a browser that registered the root-scope mesh worker under an
  // earlier opted-in/pre-flag build stays controlled by it. Retire that
  // registration on startup so the disabled build is actually isolated;
  // already-controlled pages are replaced on their next navigation/reload.
  useEffect(() => {
    if (experimentalFeatures.mesh) return;
    retireMeshServiceWorker().catch((err: unknown) => {
      console.warn('[mesh] Failed to retire existing mesh service worker:', err);
    });
  }, []);

  if (activePage === 'pact-route') return <PactRoutePage route={route} onNavigate={navigate} />;
  if (activePage === 'public-receipt') return <PublicReceiptPage />;

  if (activePage === 'landing') {
    return (
      <>
        {syncCacheBridge}
        <LandingPage
          onLaunchApp={() => setActivePage('dashboard')}
          onOpenDocs={() => setActivePage('docs')}
          onOpenDemo={handleNavigateDemo}
        />
      </>
    );
  }

  if (activePage === 'docs') {
    return (
      <>
        {syncCacheBridge}
        <DocsPage
          onBack={() => setActivePage('landing')}
          onLaunchApp={() => setActivePage('dashboard')}
        />
      </>
    );
  }

  if (activePage === 'buyer-funding-demo') {
    return (
      <BuyerFundingDemo
        key={buyerFundingScenario}
        scenario={buyerFundingScenario}
        onSelectScenario={(scenario) => {
          setBuyerFundingScenario(scenario);
          window.history.pushState({}, '', `${BUYER_FUNDING_DEMO_PREFIX}/${scenario}`);
        }}
        onExit={() => {
          window.history.pushState({}, '', '/');
          setActivePage('landing');
        }}
      />
    );
  }

  if (activePage === 'seller-agreement-demo') {
    return (
      <SellerAgreementDemo
        key={sellerAgreementScenario}
        scenario={sellerAgreementScenario}
        onSelectScenario={(scenario) => {
          setSellerAgreementScenario(scenario);
          window.history.pushState({}, '', `${SELLER_DEMO_PREFIX}/${scenario}`);
        }}
        onExit={() => {
          window.history.pushState({}, '', '/');
          setActivePage('landing');
        }}
      />
    );
  }

  if (activePage === 'demo') {
    return (
      <PactsDemoMode
        role={demoRole}
        onSelectRole={handleNavigateDemo}
        onExit={() => {
          window.history.pushState({}, '', '/');
          setActivePage('landing');
        }}
      />
    );
  }

  return (
    <SentryErrorBoundary>
      {syncCacheBridge}
      {transactionPreviewDialog}
      <div className="app-shell">
        {/* Keep the backdrop in the same stacking context as the drawer. */}
        {isMobileMenuOpen && (
          <div className="mobile-backdrop" onClick={() => setIsMobileMenuOpen(false)} />
        )}
        {/* ── Sidebar / Off-Canvas Mobile Drawer ── */}
        <aside className={`sidebar ${isMobileMenuOpen ? 'mobile-open' : ''}`}>
          <button className="sidebar-logo sidebar-brand" onClick={() => { setActivePage('landing'); setIsMobileMenuOpen(false); }} aria-label="Pactum home">
            <span className="workspace-brand-mark" aria-hidden="true">✳</span><span>pactum</span>
          </button>

          <nav className="sidebar-nav" aria-label="Dashboard navigation">
            <span className="nav-section-label">Overview</span>

            <button
              className={`nav-item ${activePage === 'dashboard' ? 'active' : ''}`}
              id="nav-dashboard"
              onClick={() => {
                setActivePage('dashboard');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="1" y="1" width="6" height="6" rx="1.5" />
                  <rect x="9" y="1" width="6" height="6" rx="1.5" />
                  <rect x="1" y="9" width="6" height="6" rx="1.5" />
                  <rect x="9" y="9" width="6" height="6" rx="1.5" />
                </svg>
              </span>
              Dashboard
            </button>

            <button
              className={`nav-item ${activePage === 'commitments' ? 'active' : ''}`}
              id="nav-commitments"
              onClick={() => {
                setActivePage('commitments');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2 4h12M2 8h12M2 12h8" />
                </svg>
              </span>
              Commitments
            </button>

            <span className="nav-section-label">Commitment workflow</span>

            <button
              className={`nav-item ${activePage === 'seller-create' ? 'active' : ''}`}
              id="nav-seller-create"
              aria-label="Seller Agreement navigation"
              onClick={() => {
                setActivePage('seller-create');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 2.5h7l3 3v8H3z" />
                  <path d="M5.5 8.5h5M5.5 11h3.5" />
                </svg>
              </span>
              Seller Agreement
            </button>

            <button
              className={`nav-item ${activePage === 'create' ? 'active' : ''}`}
              id="nav-create"
              aria-label="Create Commitment navigation"
              onClick={() => {
                setActivePage('create');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                >
                  <path d="M8 2v12M2 8h12" />
                </svg>
              </span>
              Create Commitment
            </button>

            <button
              className={`nav-item ${activePage === 'funding' ? 'active' : ''}`}
              id="nav-funding"
              aria-label="Funding Prerequisites navigation"
              onClick={() => {
                setActivePage('funding');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="8" cy="8" r="6" />
                  <path d="M8 5v6M5 8h6" />
                </svg>
              </span>
              Funding Prerequisites
            </button>

            <button
              className={`nav-item ${activePage === 'delivery' ? 'active' : ''}`}
              id="nav-delivery"
              aria-label="Proof of Delivery navigation"
              onClick={() => {
                setActivePage('delivery');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 8l3 3 7-7" />
                  <rect x="1.5" y="2" width="13" height="12" rx="2" />
                </svg>
              </span>
              Proof of Delivery
            </button>

            <button
              className={`nav-item ${activePage === 'receipt' ? 'active' : ''}`}
              id="nav-receipt"
              aria-label="Receipt and export navigation"
              onClick={() => {
                setActivePage('receipt');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 2.5h10v11l-2-1.2-2 1.2-2-1.2-2 1.2z" />
                  <path d="M5.5 5.5h5M5.5 8h5" />
                </svg>
              </span>
              Receipt &amp; Export
            </button>

            <button
              className={`nav-item ${activePage === 'session' ? 'active' : ''}`}
              id="nav-session"
              aria-label="Session and drafts navigation"
              onClick={() => {
                setActivePage('session');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="3" y="2" width="10" height="12" rx="2" />
                  <path d="M5.5 5.5h5M5.5 8.5h3" />
                </svg>
              </span>
              Session &amp; Drafts
            </button>

            <button
              className={`nav-item ${activePage === 'attest' ? 'active' : ''}`}
              id="nav-attest"
              onClick={() => {
                setActivePage('attest');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2.5 8.5l3.5 3.5 7.5-7.5" />
                </svg>
              </span>
              Attest
            </button>

            <button
              className={`nav-item ${activePage === 'dispute' ? 'active' : ''}`}
              id="nav-dispute"
              onClick={() => {
                setActivePage('dispute');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M8 2L1 14h14L8 2z" />
                  <path d="M8 6v4M8 11.5v.5" />
                </svg>
              </span>
              Raise Dispute
            </button>

            <button
              className={`nav-item ${activePage === 'resolve' ? 'active' : ''}`}
              id="nav-resolve"
              onClick={() => {
                setActivePage('resolve');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="8" cy="8" r="6" />
                  <path d="M5 8l2 2 4-4" />
                </svg>
              </span>
              Resolve Dispute
            </button>

            <span className="nav-section-label">Identity</span>

            <button className={`nav-item ${activePage === 'profile' ? 'active' : ''}`} id="nav-my-profile" onClick={handleMyProfile}>
              <span className="nav-icon">
                <User size={16} />
              </span>
              My Profile
            </button>

            <button
              className={`nav-item ${activePage === 'reputation' ? 'active' : ''}`}
              id="nav-reputation"
              onClick={() => {
                setActivePage('reputation');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="8" cy="5" r="3" />
                  <path d="M2 14c0-3.3 2.7-6 6-6s6 2.7 6 6" />
                </svg>
              </span>
              Reputation Lookup
            </button>

            <button
              className={`nav-item ${activePage === 'seller-profile' ? 'active' : ''}`}
              id="nav-seller-profile"
              onClick={() => {
                setActivePage('seller-profile');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M8 1.5l5 2v4c0 3.2-2.1 5.7-5 7-2.9-1.3-5-3.8-5-7v-4l5-2z" />
                  <path d="M5.8 8l1.6 1.6 3-3" />
                </svg>
              </span>
              Seller Profile
            </button>

            <button
              className={`nav-item ${activePage === 'lookup' ? 'active' : ''}`}
              id="nav-lookup"
              onClick={() => {
                setActivePage('lookup');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="6.5" cy="6.5" r="4.5" />
                  <path d="M14 14l-3-3" />
                </svg>
              </span>
              Get Commitment
            </button>

            <span className="nav-section-label">Design</span>

            <button
              className={`nav-item ${activePage === 'mobile-flows' ? 'active' : ''}`}
              id="nav-mobile-flows"
              onClick={() => {
                setActivePage('mobile-flows');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="4" y="1" width="8" height="14" rx="2" />
                  <path d="M7 12.5h2" />
                </svg>
              </span>
              Mobile Flows
            </button>

            <button
              className={`nav-item ${activePage === 'status-money' ? 'active' : ''}`}
              id="nav-status-money"
              onClick={() => {
                setActivePage('status-money');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="2" y="3" width="12" height="10" rx="2" />
                  <path d="M5 8h6M8 5.5v5" />
                </svg>
              </span>
              Status &amp; Money
            </button>

            <span className="nav-section-label">System</span>

            <button
              className={`nav-item ${activePage === 'demo' ? 'active' : ''}`}
              id="nav-demo"
              onClick={() => handleNavigateDemo('buyer')}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="2" y="2.5" width="12" height="11" rx="2" />
                  <path d="M6.5 5.5l4 2.5-4 2.5z" />
                </svg>
              </span>
              Demo Mode
            </button>

            <button
              className={`nav-item ${activePage === 'docs' ? 'active' : ''}`}
              id="nav-docs"
              onClick={() => {
                setActivePage('docs');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 2.5h10a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-9.5a1 1 0 0 1 1-1z" />
                  <path d="M5 5.5h6M5 8.5h6M5 11.5h4" />
                </svg>
              </span>
              Docs
            </button>

            <button
              className={`nav-item ${route.kind === 'support' ? 'active' : ''}`}
              id="nav-support"
              onClick={() => {
                navigate({ kind: 'support', caseId: null });
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="8" cy="8" r="6" />
                  <path d="M6 6a2 2 0 1 1 3 1.7c-.6.4-1 .9-1 1.6M8 11.5v.5" />
                </svg>
              </span>
              Support
            </button>

            <button
              className={`nav-item ${activePage === 'mesh' ? 'active' : ''}`}
              id="nav-mesh"
              onClick={() => {
                setActivePage('mesh');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="8" cy="8" r="6" />
                  <path d="M2 8h12M8 2a10 10 0 010 12M8 2a10 10 0 000 12" />
                </svg>
              </span>
              BFT Mesh Network
            </button>

            <button
              className={`nav-item ${activePage === 'initialize' ? 'active' : ''}`}
              id="nav-initialize"
              onClick={() => {
                setActivePage('initialize');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="8" cy="8" r="2.5" />
                  <path d="M8 1v2M8 13v2M1 8h2M13 8h2M3.05 3.05l1.42 1.42M11.54 11.54l1.41 1.41M3.05 12.95l1.42-1.42M11.54 4.46l1.41-1.41" />
                </svg>
              </span>
              Initialize
            </button>
          </nav>

          <div className="sidebar-footer">
            <button
              className="nav-item"
              style={{
                width: '100%',
                marginBottom: '8px',
                color: 'var(--text-secondary)',
                fontSize: '13px',
              }}
              onClick={() => {
                setActivePage('landing');
                setIsMobileMenuOpen(false);
              }}
            >
              <span className="nav-icon">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M1 6.5L8 1l7 5.5V14a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V6.5z" />
                </svg>
              </span>
              Home
            </button>
            <IndexerModeToggle />
            <div className="sidebar-network">
              <span className="network-dot"></span>
              <span className="network-name">Stellar Testnet</span>
              <span className="network-sub">Live</span>
            </div>
          </div>
        </aside>

        {/* ── Main Content ── */}
        <main className="main-content">
          <MoneyActionNotice action={onChainAction} />
          <UnsettledMoneyActions lookupTransaction={lookupSorobanTransaction} />
          {/* Topbar */}
          <header
            className="topbar"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              {/* Mobile Hamburger Toggle Button */}
              <button
                className="hamburger-btn"
                onClick={() => setIsMobileMenuOpen((prev: boolean) => !prev)}
                aria-label="Toggle Navigation Menu"
              >
                {isMobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
              </button>

              <button
                onClick={() => setActivePage('landing')}
                className="btn btn-secondary btn-sm"
                title="Back to Landing Page"
              >
                ← Home
              </button>

              <span className="topbar-title" id="topbar-title" style={{ margin: 0 }}>
                {activePage === 'profile' ? 'My Profile' : activePage === 'reputation'
                  ? 'Reputation Lookup'
                  : activePage === 'session'
                    ? 'Session & Drafts'
                  : activePage === 'private-claim'
                    ? 'Private Claim'
                    : activePage === 'seller-profile'
                      ? 'Seller Profile'
                      : activePage === 'commitments'
                        ? 'Commitments'
                        : activePage === 'seller-create'
                          ? 'Seller Agreement'
                          : activePage === 'create'
                            ? 'Create Commitment'
                            : activePage === 'funding'
                              ? 'Funding Prerequisites'
                              : activePage === 'delivery'
                                ? 'Proof of Delivery'
                                : activePage === 'receipt'
                                  ? 'Receipt & Export'
                                  : activePage === 'attest'
                                    ? 'Attest'
                                    : activePage === 'dispute'
                                      ? 'Raise Dispute'
                                      : activePage === 'resolve'
                                        ? 'Resolve Dispute'
                                        : activePage === 'lookup'
                                          ? 'Get Commitment'
                                          : activePage === 'pact-detail'
                                            ? `Pact #${selectedPactId ?? ''}`
                                            : activePage === 'initialize'
                                              ? 'Initialize'
                                              : activePage === 'mobile-flows'
                                                ? 'Payment Pacts Flows'
                                                : activePage === 'status-money'
                                                  ? 'Status & Money'
                                                  : activePage === 'mesh'
                                                  ? 'BFT Mesh Network'
                                                  : activePage === 'initialize'
                                                    ? 'Initialize'
                                                    : activePage === 'demo'
                                                      ? 'Demo Mode'
                                                      : 'Dashboard'}
              </span>
            </div>
            <div
              className="topbar-actions"
              style={{ display: 'flex', alignItems: 'center', gap: '12px' }}
            >
              <div className="search-bar">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                >
                  <circle cx="6.5" cy="6.5" r="4.5" />
                  <path d="M14 14l-3-3" />
                </svg>
                <input type="text" placeholder="Search commitments..." id="global-search" />
              </div>

              {/* Topbar Wallet Connect Component */}
              <WalletConnectButton variant="light" />

              <button className="btn btn-primary btn-sm" onClick={() => setActivePage('create')}>
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M8 2v12M2 8h12" />
                </svg>
                <span className="btn-text">New</span>
              </button>
            </div>
          </header>

          {/* Inline On-Screen Wallet Error / Installation Alert Banner */}
          <InlineWalletError />

          <section className={`page ${activePage === 'profile' ? 'active' : ''}`} id="page-profile">
            <div className="profile-heading">
              <div>
                <span className="profile-eyebrow">YOUR WORK. YOUR RECORD.</span>
                <h1>My profile</h1>
                <p>Your account, recorded outcomes, and the work you build on.</p>
              </div>
              <span className="profile-network">Stellar Testnet</span>
            </div>
            {activePage === 'profile' && wallet.address ? (
              <RemoteErrorBoundary remoteName="dashboard">
                <Suspense fallback={<RemoteFallback label="Your profile" />}>
                  <ReputationDashboard
                    initialAddress={wallet.address}
                    onNavigateAddress={handleNavigateReputation}
                    onLaunchCreate={() => setActivePage('create')}
                    onPactSignIn={handlePactSignIn}
                  />
                </Suspense>
              </RemoteErrorBoundary>
            ) : (
              <div className="profile-welcome">
                <div className="profile-identity-art" aria-hidden="true">
                  <span className="profile-orbit" />
                  <span className="profile-orbit second" />
                  <div className="profile-avatar">
                    <User size={36} strokeWidth={1} />
                  </div>
                  <span className="profile-art-label">A record that grows with you</span>
                </div>
                <div className="profile-welcome-copy">
                  <span className="profile-eyebrow">A PLACE FOR YOUR NEXT CHAPTER</span>
                  <h2>
                    Every good collaboration
                    <br />
                    starts with you.
                  </h2>
                  <p>
                    Connect your wallet to open your own account profile, explore your commitment
                    history, and follow your recorded outcomes.
                  </p>
                  <WalletConnectButton />
                  <span className="profile-helper">
                    Your connected Stellar account identifies your profile.
                  </span>
                </div>
              </div>
            )}
            <div className="profile-guide">
              <article>
                <span>01 / YOUR ACCOUNT</span>
                <h3>One place to begin.</h3>
                <p>Your wallet connects you to your account and the agreements you take part in.</p>
              </article>
              <article>
                <span>02 / YOUR HISTORY</span>
                <h3>Let the record speak.</h3>
                <p>Follow recorded outcomes from the commitments associated with your account.</p>
              </article>
              <article>
                <span>03 / YOUR NEXT STEP</span>
                <h3>Keep moving forward.</h3>
                <p>
                  Create a new agreement or look up a counterparty before your next collaboration.
                </p>
              </article>
            </div>
          </section>

          {/* Toast Container */}
          <div className="toast-container" id="toast-container"></div>

          {/* ──────────────────────────────────────────────
         PAGE: Dashboard
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'dashboard' ? 'active' : ''}`}
            id="page-dashboard"
          >
            <div className="section-header">
              <div>
                <div className="section-title">Overview</div>
                <div className="section-sub">Your commitment registry at a glance</div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => {}}>
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M13.7 6A6 6 0 1 0 12 12" />
                  <path d="M14 2v4h-4" />
                </svg>
                Refresh
              </button>
            </div>

            <div className="stats-grid">
              <div className="stat-card">
                <div className="stat-label">Total Commitments</div>
                <div className="stat-value" id="stat-total">
                  4
                </div>
                <div className="stat-change">On Stellar Testnet</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Fulfilled</div>
                <div className="stat-value green" id="stat-fulfilled">
                  2
                </div>
                <div className="stat-change">Kept on time</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Pending</div>
                <div className="stat-value" id="stat-pending" style={{ color: 'var(--gray)' }}>
                  1
                </div>
                <div className="stat-change">Awaiting attestation</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Breached</div>
                <div className="stat-value red" id="stat-breached">
                  1
                </div>
                <div className="stat-change">Not fulfilled</div>
              </div>
            </div>

            {/* PACT-057: device authority, second-device enrollment, and recovery */}
            <div style={{ marginBottom: '20px' }}>
              <DeviceAuthorityPanel />
            </div>

            <div className="two-col">
              {/* Recent Commitments */}
              <div className="card">
                <div className="card-header">
                  <div className="card-title">Recent Commitments</div>
                  <button className="btn btn-ghost btn-sm" onClick={() => {}}>
                    View All
                  </button>
                </div>
                <div className="card-body" style={{ padding: 0 }}>
                  <div
                    className="commitment-list h-[340px] overflow-auto"
                    style={{ padding: '16px' }}
                  >
                    <div className="commitment-item">
                      <div
                        className="commitment-avatar"
                        style={{ background: '#e8e4f3', color: '#5b4d8a' }}
                      >
                        G
                      </div>
                      <div className="commitment-info">
                        <div className="commitment-id">Commitment #4</div>
                        <div className="commitment-parties">GCJUKU...A6V4 &rarr; GB4UFB...HHZX</div>
                        <div className="commitment-due">Due in 8d</div>
                      </div>
                      <div className="commitment-status">
                        <LegacyStatusBadge status="Pending" />
                      </div>
                    </div>

                    <div className="commitment-item">
                      <div
                        className="commitment-avatar"
                        style={{ background: '#dde8f5', color: '#3060a0' }}
                      >
                        G
                      </div>
                      <div className="commitment-info">
                        <div className="commitment-id">Commitment #3</div>
                        <div className="commitment-parties">GB4UFB...HHZX &rarr; GAJKUM...7S4C</div>
                        <div className="commitment-due">Due 2d ago</div>
                      </div>
                      <div className="commitment-status">
                        <LegacyStatusBadge status="Fulfilled" />
                      </div>
                    </div>

                    <div className="commitment-item">
                      <div
                        className="commitment-avatar"
                        style={{ background: '#fae8dc', color: '#a0522d' }}
                      >
                        G
                      </div>
                      <div className="commitment-info">
                        <div className="commitment-id">Commitment #2</div>
                        <div className="commitment-parties">GAJKUM...7S4C &rarr; GCJUKU...A6V4</div>
                        <div className="commitment-due">Due Jul 26</div>
                      </div>
                      <div className="commitment-status">
                        <LegacyStatusBadge status="Breached" />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Side Panel */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {/* Contract Info */}
                <div className="card">
                  <div className="card-header">
                    <div className="card-title">Contract</div>
                    <LegacyStatusBadge status="Fulfilled" label="Deployed" />
                  </div>
                  <div className="card-body" style={{ paddingTop: '14px' }}>
                    <div className="detail-panel">
                      <div className="detail-row">
                        <span className="detail-key">Network</span>
                        <span className="detail-val">Stellar Testnet</span>
                      </div>
                      <div className="detail-row">
                        <span className="detail-key">Contract ID</span>
                        <span
                          className="detail-val mono"
                          style={{ fontSize: '11px', wordBreak: 'break-all' }}
                        >
                          CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E
                        </span>
                      </div>
                      <div className="detail-row">
                        <span className="detail-key">Dispute Window</span>
                        <span className="detail-val">7 days</span>
                      </div>
                    </div>
                    <ExplorerLink
                      network="testnet"
                      target="contract"
                      id="CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E"
                      className="btn btn-secondary btn-sm btn-full"
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M7 3H3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-4" />
                        <path d="M14 2H9m5 0v5M8 8l6-6" />
                      </svg>
                      View on Stellar Expert
                    </ExplorerLink>
                  </div>
                </div>

                {/* Activity Timeline */}
                <div className="card">
                  <div className="card-header">
                    <div className="card-title">Recent Activity</div>
                  </div>
                  <div className="card-body" style={{ paddingTop: '14px' }}>
                    <div className="timeline">
                      <div className="timeline-item">
                        <div className="timeline-dot-wrap">
                          <div
                            className="timeline-dot"
                            style={{
                              background: 'var(--green)',
                              boxShadow: '0 0 0 2px rgba(52,199,89,0.2)',
                            }}
                          ></div>
                          <div className="timeline-line"></div>
                        </div>
                        <div className="timeline-body">
                          <div className="timeline-label">Commitment #3 Attested</div>
                          <div className="timeline-date">Marked as Fulfilled</div>
                        </div>
                      </div>
                      <div className="timeline-item">
                        <div className="timeline-dot-wrap">
                          <div
                            className="timeline-dot"
                            style={{
                              background: 'var(--accent)',
                              boxShadow: '0 0 0 2px rgba(0,113,227,0.2)',
                            }}
                          ></div>
                          <div className="timeline-line"></div>
                        </div>
                        <div className="timeline-body">
                          <div className="timeline-label">Commitment #4 Created</div>
                          <div className="timeline-date">New pending commitment</div>
                        </div>
                      </div>
                      <div className="timeline-item">
                        <div className="timeline-dot-wrap">
                          <div
                            className="timeline-dot"
                            style={{
                              background: 'var(--red)',
                              boxShadow: '0 0 0 2px rgba(255,59,48,0.2)',
                            }}
                          ></div>
                          <div className="timeline-line"></div>
                        </div>
                        <div className="timeline-body">
                          <div className="timeline-label">Commitment #2 Breached</div>
                          <div className="timeline-date">Attested as Breached</div>
                        </div>
                      </div>
                      <div className="timeline-item">
                        <div className="timeline-dot-wrap">
                          <div className="timeline-dot"></div>
                        </div>
                        <div className="timeline-body">
                          <div className="timeline-label">Contract Initialized</div>
                          <div className="timeline-date">Arbitrator set</div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Commitments List
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'commitments' ? 'active' : ''}`}
            id="page-commitments"
          >
            <div className="section-header">
              <div>
                <div className="section-title">Commitments</div>
                <div className="section-sub">All registered commitments on the registry</div>
              </div>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <div className="tabs" id="filter-tabs">
                  {[
                    { label: 'All', value: undefined as CommitmentStatus | undefined },
                    { label: 'Pending', value: 'Pending' as CommitmentStatus },
                    { label: 'Fulfilled', value: 'Fulfilled' as CommitmentStatus },
                    { label: 'Late', value: 'Late' as CommitmentStatus },
                    { label: 'Breached', value: 'Breached' as CommitmentStatus },
                    { label: 'Disputed', value: 'Disputed' as CommitmentStatus },
                  ].map((tab) => (
                    <button
                      key={tab.label}
                      className={`tab-btn ${commitmentStatus === tab.value ? 'active' : ''}`}
                      onClick={() => setCommitmentStatus(tab.value)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <button className="btn btn-primary btn-sm" onClick={() => {}}>
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <path d="M8 2v12M2 8h12" />
                  </svg>
                  Create
                </button>
              </div>
            </div>
            <div className="commitment-list" id="commitments-list-page">
              <CommitmentSignIn />
              <LocalIndexerNotice />
              {commitmentsQuery.isLoading && (
                <div className="inline-alert info">Loading commitments...</div>
              )}
              {commitmentsQuery.isError && (
                <div className="inline-alert warning">
                  Failed to load commitments from the backend.
                </div>
              )}
              {commitmentsQuery.data?.map((c) =>
                renderCommitmentItem(c, wallet.address, wallet.provider, (id) => {
                  setSelectedPactId(id);
                  setActivePage('pact-detail');
                  setIsMobileMenuOpen(false);
                }),
              )}
            </div>
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Pact Detail & Event Timeline
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'pact-detail' ? 'active' : ''}`}
            id="page-pact-detail"
          >
            <div className="section-header">
              <div>
                <div className="section-title">Pact Detail</div>
                <div className="section-sub">
                  Authoritative ledger state and full event timeline
                </div>
              </div>
            </div>
            <PactDetailPage
              pactId={selectedPactId}
              onBack={() => {
                setActivePage('commitments');
                setIsMobileMenuOpen(false);
              }}
            />
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Seller Proof of Delivery (PACT-100 / #442)
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'delivery' ? 'active' : ''}`}
            id="page-delivery"
          >
            <div className="section-header">
              <div>
                <div className="section-title">Proof of Delivery</div>
                <div className="section-sub">
                  Upload private delivery evidence, track revisions, and confirm a submission
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <label htmlFor="delivery-pact-id" style={{ fontSize: '13px', fontWeight: 700 }}>
                  Pact ID
                </label>
                <input
                  id="delivery-pact-id"
                  className="form-input"
                  value={deliveryPactId}
                  onChange={(event) => setDeliveryPactId(event.target.value.trim())}
                  inputMode="numeric"
                  style={{ width: '110px' }}
                />
              </div>
            </div>
            {activePage === 'delivery' &&
              (deliveryPactId ? (
                <FeatureErrorBoundary
                  feature="Proof of delivery"
                  resetKeys={[deliveryPactId, wallet.address]}
                >
                  <SellerDeliveryPanel
                    key={`${deliveryPactId}:${wallet.address ?? 'guest'}`}
                    pactId={deliveryPactId}
                    sellerAddress={wallet.address}
                  />
                </FeatureErrorBoundary>
              ) : (
                <div className="inline-alert warning">
                  Enter a pact ID to manage proof of delivery.
                </div>
              ))}
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Private Receipt and Export (PACT-102 / #444)
         ────────────────────────────────────────────── */}
          <section className={`page ${activePage === 'receipt' ? 'active' : ''}`} id="page-receipt">
            <div className="section-header">
              <div>
                <div className="section-title">Payment Receipt</div>
                <div className="section-sub">
                  Review amounts, fees, outcome and the public explorer reference, then export a
                  private-safe record
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <label htmlFor="receipt-pact-id" style={{ fontSize: '13px', fontWeight: 700 }}>
                  Pact ID
                </label>
                <input
                  id="receipt-pact-id"
                  className="form-input"
                  value={receiptPactId}
                  onChange={(event) => setReceiptPactId(event.target.value.trim())}
                  inputMode="numeric"
                  style={{ width: '110px' }}
                />
              </div>
            </div>
            {activePage === 'receipt' &&
              (receiptPactId ? (
                <ReceiptPanel
                  key={`${receiptPactId}:${wallet.address ?? 'guest'}`}
                  pactId={receiptPactId}
                  viewerAddress={wallet.address}
                />
              ) : (
                <div className="inline-alert warning">
                  Enter a pact ID to view its payment receipt.
                </div>
              ))}
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Session recovery and safe drafts (PACT-106 / #448)
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'session' ? 'active' : ''}`}
            id="page-session"
          >
            <div className="section-header">
              <div>
                <div className="section-title">Session &amp; Drafts</div>
                <div className="section-sub">
                  Recover after session expiry or account changes without exposing another account's
                  drafts
                </div>
              </div>
            </div>
            {activePage === 'session' && (
              <SessionRecoveryPanel
                key={wallet.address ?? 'guest'}
                viewerAddress={wallet.address}
                authToken={wallet.authToken}
                onReauthenticate={reauthenticateWallet}
                onSetAuthSession={wallet.setAuthSession}
                onLogout={wallet.disconnectWallet}
                checkRoleEligibility={sessionRoleChecker}
              />
            )}
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Seller Agreement Creation & Sharing (PACT-094 / #502)
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'seller-create' ? 'active' : ''}`}
            id="page-seller-create"
          >
            {activePage === 'seller-create' && (
              <SellerAgreementPanel
                walletAddress={wallet.address}
                supportedNetwork={wallet.supportedNetwork}
                networkLabel={wallet.network ?? 'Stellar Testnet'}
                networkPassphrase={wallet.networkPassphrase ?? undefined}
                authToken={wallet.authToken}
                sessionEpoch={wallet.sessionEpoch}
                transport={sellerAgreementTransport}
                onConnectWallet={() => void wallet.connectWallet()}
                onAuthenticateWallet={async () => {
                  if (!wallet.address) return;
                  const result = await signInWithFreighter(wallet.address, {
                    expectedEpoch: wallet.sessionEpoch,
                    expectedNetworkPassphrase: wallet.networkPassphrase ?? undefined,
                  });
                  wallet.setAuthSession(result.token, result.linkedAddresses, {
                    address: result.address,
                    networkPassphrase: result.networkPassphrase,
                    expectedEpoch: result.epoch,
                  });
                }}
              />
            )}
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Create Commitment
         ────────────────────────────────────────────── */}
          <section className={`page ${activePage === 'create' ? 'active' : ''}`} id="page-create">
            <div className="section-header">
              <div>
                <div className="section-title">Create Commitment</div>
                <div className="section-sub">
                  Register a new on-chain promise between two parties
                </div>
              </div>
            </div>

            <div className="inline-alert info">
              <span>
                Preparing a funded Payment Pact? Review the{' '}
                <button
                  type="button"
                  className="funding-link"
                  onClick={() => setActivePage('funding')}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    font: 'inherit',
                  }}
                >
                  funding prerequisites
                </button>{' '}
                first. You only need a public Stellar address, a connected wallet, and Testnet XLM
                from Friendbot. No secret key is needed.
              </span>
            </div>

            <RemoteErrorBoundary remoteName="wizard">
              <Suspense fallback={<RemoteFallback label="Create Commitment wizard" />}>
                <CreateCommitmentWizard
                  onSubmit={(payload) => console.log('commitment payload', payload)}
                  onSuccess={(result) => {
                    console.log('Transaction successful:', result);
                    if (wallet.address) {
                      handleNavigateReputation(wallet.address);
                    } else {
                      setActivePage('reputation');
                    }
                  }}
                />
              </Suspense>
            </RemoteErrorBoundary>
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Funding Prerequisites
         ────────────────────────────────────────────── */}
          <section className={`page ${activePage === 'funding' ? 'active' : ''}`} id="page-funding">
            <FundingPrerequisitesPage onContinueToCreate={() => setActivePage('create')} />
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Attest
         ────────────────────────────────────────────── */}
          <section className={`page ${activePage === 'attest' ? 'active' : ''}`} id="page-attest">
            <div className="section-header">
              <div>
                <div className="section-title">Attest Commitment</div>
                <div className="section-sub">
                  Record the outcome of a commitment after its due date
                </div>
              </div>
            </div>

            <div className="two-col">
              <div className="card">
                <div className="card-header">
                  <div className="card-title">Attestation</div>
                </div>
                <div className="card-body">
                  <div className="inline-alert warning">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M8 2L1 14h14L8 2z" />
                      <path d="M8 6v4M8 11.5v.5" />
                    </svg>
                    Only the issuer or counterparty may attest. You have 7 days after attestation to
                    raise a dispute.
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="attest-caller">
                      Your Address (Caller)
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      id="attest-caller"
                      placeholder="G..."
                      autoComplete="off"
                      spellCheck="false"
                    />
                    <div className="form-hint">
                      Must be the issuer or counterparty of this commitment.
                    </div>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="attest-id">
                      Commitment ID
                    </label>
                    <input
                      type="number"
                      className="form-input"
                      id="attest-id"
                      placeholder="1"
                      min="1"
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="attest-outcome">
                      Outcome
                    </label>
                    <select className="form-select" id="attest-outcome">
                      <option value="">Select outcome...</option>
                      <option value="Fulfilled">Fulfilled — Delivered on time</option>
                      <option value="Late">Late — Delivered after due date</option>
                      <option value="Breached">Breached — Not delivered</option>
                    </select>
                    <div className="form-hint">
                      This is permanent and cannot be changed unless disputed.
                    </div>
                  </div>

                  <button
                    className="btn btn-primary btn-full"
                    id="btn-attest"
                    onClick={() => {
                      const idStr = (document.getElementById('attest-id') as HTMLInputElement)
                        ?.value;
                      const outcome = (
                        document.getElementById('attest-outcome') as HTMLSelectElement
                      )?.value;
                      if (!idStr || !outcome) {
                        alert('Please provide Commitment ID and Outcome');
                        return;
                      }
                      handleGenericSubmit('Attest Commitment', () =>
                        submitAttest(
                          Number(idStr),
                          outcome,
                          wallet.address!,
                          wallet.provider!,
                          undefined,
                          previewOptions,
                        ),
                      );
                    }}
                    disabled={actionsLocked}
                  >
                    {isSubmitting && <div className="spinner"></div>}
                    <span className="btn-text">
                      {isSubmitting ? 'Submitting...' : 'Submit Attestation'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Outcome Guide */}
              <div className="card">
                <div className="card-header">
                  <div className="card-title">Outcome Guide</div>
                </div>
                <div className="card-body" style={{ paddingTop: '14px' }}>
                  <div className="detail-panel">
                    <div className="detail-row" style={{ flexDirection: 'column', gap: '6px' }}>
                      <LegacyStatusBadge status="Fulfilled" style={{ alignSelf: 'flex-start' }} />
                      <span
                        className="detail-val"
                        style={{ fontSize: '13px', color: 'var(--text-secondary)' }}
                      >
                        The commitment was completed successfully and on time. Boosts the issuer's
                        reputation score.
                      </span>
                    </div>
                    <div className="detail-row" style={{ flexDirection: 'column', gap: '6px' }}>
                      <LegacyStatusBadge status="Late" style={{ alignSelf: 'flex-start' }} />
                      <span
                        className="detail-val"
                        style={{ fontSize: '13px', color: 'var(--text-secondary)' }}
                      >
                        The commitment was eventually completed, but after the agreed due date.
                      </span>
                    </div>
                    <div className="detail-row" style={{ flexDirection: 'column', gap: '6px' }}>
                      <LegacyStatusBadge status="Breached" style={{ alignSelf: 'flex-start' }} />
                      <span
                        className="detail-val"
                        style={{ fontSize: '13px', color: 'var(--text-secondary)' }}
                      >
                        The commitment was not fulfilled. Negatively impacts the issuer's reputation
                        score.
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Dispute
         ────────────────────────────────────────────── */}
          <section className={`page ${activePage === 'dispute' ? 'active' : ''}`} id="page-dispute">
            <div className="section-header">
              <div>
                <div className="section-title">Raise Dispute</div>
                <div className="section-sub">
                  Contest an attested outcome within the 7-day dispute window
                </div>
              </div>
            </div>

            <div className="two-col">
              <div className="card">
                <div className="card-header">
                  <div className="card-title">Dispute Details</div>
                </div>
                <div className="card-body">
                  <div className="inline-alert warning">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M8 2L1 14h14L8 2z" />
                      <path d="M8 6v4M8 11.5v.5" />
                    </svg>
                    Disputes must be raised within 7 days of the attestation. Once flagged as
                    Disputed, an arbitrator must resolve it.
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="dispute-caller">
                      Your Address (Caller)
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      id="dispute-caller"
                      placeholder="G..."
                      autoComplete="off"
                      spellCheck="false"
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="dispute-id">
                      Commitment ID
                    </label>
                    <input
                      type="number"
                      className="form-input"
                      id="dispute-id"
                      placeholder="1"
                      min="1"
                    />
                    <div className="form-hint">
                      The ID of the commitment whose attestation you wish to contest.
                    </div>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="dispute-reason">
                      Dispute Reason &amp; Evidence Reference
                    </label>
                    <textarea
                      className="form-textarea"
                      id="dispute-reason"
                      rows={3}
                      placeholder="Describe the disagreement or reference delivery evidence digest..."
                    />
                  </div>

                  <button
                    className="btn btn-destructive btn-full"
                    id="btn-dispute"
                    disabled={actionsLocked}
                    onClick={() => {
                      const idStr = (document.getElementById('dispute-id') as HTMLInputElement)
                        ?.value;
                      const reason = (
                        document.getElementById('dispute-reason') as HTMLTextAreaElement
                      )?.value;
                      if (!idStr || !reason) {
                        alert('Please provide Commitment ID and Reason');
                        return;
                      }
                      handleGenericSubmit('Raise Dispute', () =>
                        submitDispute(
                          Number(idStr),
                          reason,
                          wallet.address!,
                          wallet.provider!,
                          undefined,
                          previewOptions,
                        ),
                      );
                    }}
                  >
                    {isSubmitting ? (
                      <div className="spinner"></div>
                    ) : (
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M8 2L1 14h14L8 2z" />
                        <path d="M8 6v4" />
                      </svg>
                    )}
                    <span className="btn-text">
                      {isSubmitting ? 'Submitting...' : 'Raise Dispute'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <div className="card-title">Dispute Process</div>
                </div>
                <div className="card-body" style={{ paddingTop: '14px' }}>
                  <div className="timeline">
                    <div className="timeline-item">
                      <div className="timeline-dot-wrap">
                        <div
                          className="timeline-dot"
                          style={{
                            background: 'var(--orange)',
                            boxShadow: '0 0 0 2px rgba(255,159,10,0.2)',
                          }}
                        ></div>
                        <div className="timeline-line"></div>
                      </div>
                      <div className="timeline-body">
                        <div className="timeline-label">Dispute Raised</div>
                        <div className="timeline-date">Commitment flagged as Disputed on-chain</div>
                      </div>
                    </div>
                    <div className="timeline-item">
                      <div className="timeline-dot-wrap">
                        <div
                          className="timeline-dot"
                          style={{
                            background: 'var(--purple)',
                            boxShadow: '0 0 0 2px rgba(175,82,222,0.2)',
                          }}
                        ></div>
                        <div className="timeline-line"></div>
                      </div>
                      <div className="timeline-body">
                        <div className="timeline-label">Arbitrator Review</div>
                        <div className="timeline-date">Designated arbitrator reviews the case</div>
                      </div>
                    </div>
                    <div className="timeline-item">
                      <div className="timeline-dot-wrap">
                        <div
                          className="timeline-dot"
                          style={{
                            background: 'var(--green)',
                            boxShadow: '0 0 0 2px rgba(52,199,89,0.2)',
                          }}
                        ></div>
                      </div>
                      <div className="timeline-body">
                        <div className="timeline-label">Resolution</div>
                        <div className="timeline-date">Final outcome recorded permanently</div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <FeatureErrorBoundary feature="Dispute and refund">
              <DisputeRefundJourneyPanel
                viewerAddress={wallet.address}
                lookupTransaction={lookupSorobanTransaction}
                visible={activePage === 'dispute'}
                onRaiseDispute={async (commitmentId, reason) => {
                  if (!wallet.address || !wallet.provider) {
                    throw new Error('Connect a Stellar wallet to raise a dispute.');
                  }
                  await submitDispute(
                    commitmentId,
                    reason,
                    wallet.address,
                    wallet.provider,
                    undefined,
                    previewOptions,
                  );
                }}
              />
            </FeatureErrorBoundary>
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Resolve Dispute
         ────────────────────────────────────────────── */}
          <section className={`page ${activePage === 'resolve' ? 'active' : ''}`} id="page-resolve">
            <div className="section-header">
              <div>
                <div className="section-title">Resolve Dispute</div>
                <div className="section-sub">Arbitrator-only — settle a contested commitment</div>
              </div>
            </div>

            <div className="two-col">
              <div className="card">
                <div className="card-header">
                  <div className="card-title">Arbitrator Decision</div>
                </div>
                <div className="card-body">
                  <div className="inline-alert info">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="8" cy="8" r="6" />
                      <path d="M8 6v4M8 11.5v.5" />
                    </svg>
                    Only the designated arbitrator address (set at contract initialization) can call
                    this function.
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="resolve-arbitrator">
                      Arbitrator Address
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      id="resolve-arbitrator"
                      placeholder="G..."
                      autoComplete="off"
                      spellCheck="false"
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="resolve-id">
                      Commitment ID
                    </label>
                    <input
                      type="number"
                      className="form-input"
                      id="resolve-id"
                      placeholder="1"
                      min="1"
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="resolve-outcome">
                      Final Outcome
                    </label>
                    <select className="form-select" id="resolve-outcome">
                      <option value="">Select final outcome...</option>
                      <option value="Fulfilled">Fulfilled</option>
                      <option value="Late">Late</option>
                      <option value="Breached">Breached</option>
                    </select>
                  </div>

                  <button
                    className="btn btn-primary btn-full"
                    id="btn-resolve"
                    disabled={actionsLocked}
                    onClick={() => {
                      const idStr = (document.getElementById('resolve-id') as HTMLInputElement)
                        ?.value;
                      const outcome = (
                        document.getElementById('resolve-outcome') as HTMLSelectElement
                      )?.value;
                      if (!idStr || !outcome) {
                        alert('Please provide Commitment ID and Outcome');
                        return;
                      }
                      handleGenericSubmit('Resolve Dispute', () =>
                        submitResolve(
                          Number(idStr),
                          outcome,
                          wallet.address!,
                          wallet.provider!,
                          undefined,
                          previewOptions,
                        ),
                      );
                    }}
                  >
                    {isSubmitting && <div className="spinner"></div>}
                    <span className="btn-text">
                      {isSubmitting ? 'Submitting...' : 'Submit Resolution'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <div className="card-title">Arbitrator Info</div>
                </div>
                <div className="card-body" style={{ paddingTop: '14px' }}>
                  <div className="detail-panel">
                    <div className="detail-row">
                      <span className="detail-key">Role</span>
                      <span className="detail-val">Designated Arbitrator</span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Set At</span>
                      <span className="detail-val">Contract initialization</span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Authority</span>
                      <span className="detail-val">Can only resolve Disputed commitments</span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Finality</span>
                      <span className="detail-val">
                        Resolution is permanent and cannot be overridden
                      </span>
                    </div>
                  </div>
                  <div style={{ marginTop: '14px' }}>
                    <button
                      className="btn btn-secondary btn-full"
                      onClick={async () => {
                        try {
                          const arb = await fetchArbitrator();
                          const el = document.getElementById(
                            'resolve-arbitrator',
                          ) as HTMLInputElement | null;
                          if (el) el.value = arb;
                        } catch (err) {
                          alert(err instanceof Error ? err.message : 'Failed to fetch arbitrator');
                        }
                      }}
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      >
                        <circle cx="6.5" cy="6.5" r="4.5" />
                        <path d="M14 14l-3-3" />
                      </svg>
                      Fetch Current Arbitrator
                    </button>
                    <div id="arbitrator-result" style={{ marginTop: '10px' }}></div>
                  </div>
                </div>
              </div>
            </div>
            <FeatureErrorBoundary feature="Dispute and refund">
              <DisputeRefundJourneyPanel
                commitmentStatus="Disputed"
                lookupTransaction={lookupSorobanTransaction}
                readCommitmentStatus={(id) => fetchCommitmentStatusFromRpc(id)}
                visible={activePage === 'resolve'}
                viewerAddress={wallet.address}
                resolverAddress={wallet.address ?? ''}
                onResolveDispute={async (commitmentId, outcome) => {
                  if (!wallet.address || !wallet.provider) {
                    throw new Error('Connect the designated resolver wallet to execute.');
                  }
                  await submitResolve(
                    commitmentId,
                    outcome,
                    wallet.address,
                    wallet.provider,
                    undefined,
                    previewOptions,
                  );
                }}
              />
            </FeatureErrorBoundary>
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Payment Pacts Mobile Flows (Design Reference)
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'mobile-flows' ? 'active' : ''}`}
            id="page-mobile-flows"
          >
            <PaymentPactFlows />
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Shared Status Badges & Money Formatting (PACT-022 / #364)
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'status-money' ? 'active' : ''}`}
            id="page-status-money"
          >
            <StatusAndMoneyReference />
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Seller Profile (PACT-123 / #455)
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'seller-profile' ? 'active' : ''}`}
            id="page-seller-profile"
          >
            <div className="section-header">
              <div>
                <div className="section-title">Seller Profile</div>
                <div className="section-sub">
                  Policy-verified paid history, sample-size eligibility, limitations and legacy data
                </div>
              </div>
            </div>

            <div className="card" style={{ marginBottom: '16px' }}>
              <div className="card-body">
                <form
                  id="seller-profile-form"
                  onSubmit={handleSellerLookupSubmit}
                  noValidate
                  style={{ display: 'grid', gap: '8px' }}
                >
                  <label className="form-label" htmlFor="seller-address-input">
                    Seller Stellar address
                  </label>
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '8px',
                      alignItems: 'center',
                    }}
                  >
                    <input
                      id="seller-address-input"
                      className="form-input"
                      type="text"
                      value={sellerAddressInput}
                      onChange={(event) => {
                        setSellerAddressInput(event.target.value);
                        if (sellerFormError) setSellerFormError(null);
                      }}
                      placeholder="G... (56-character public Stellar address)"
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      aria-invalid={sellerFormError ? true : undefined}
                      aria-describedby={
                        sellerFormError ? 'seller-address-error' : 'seller-address-help'
                      }
                      style={{
                        flex: '1 1 280px',
                        minWidth: 0,
                        fontFamily: 'monospace',
                      }}
                    />
                    <button type="submit" className="btn btn-primary" id="seller-profile-submit">
                      Load seller profile
                    </button>
                    {wallet.address && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        id="seller-profile-use-wallet"
                        onClick={handleUseConnectedSellerWallet}
                      >
                        Use connected wallet
                      </button>
                    )}
                    {sellerLookupAddress && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        id="seller-profile-clear"
                        onClick={handleClearSellerLookup}
                      >
                        Clear lookup
                      </button>
                    )}
                  </div>
                  {sellerFormError ? (
                    <div
                      id="seller-address-error"
                      className="inline-alert warning"
                      role="alert"
                      style={{ marginTop: 0 }}
                    >
                      {sellerFormError}
                    </div>
                  ) : (
                    <p
                      id="seller-address-help"
                      style={{
                        margin: 0,
                        fontSize: '12px',
                        color: 'var(--text-secondary, #64748b)',
                      }}
                    >
                      Public address lookup only. Private terms, pact IDs, counterparty addresses,
                      amounts and evidence references are never shown.
                      {!sellerLookupAddress && wallet.address
                        ? ' No lookup address entered; showing your connected wallet profile below.'
                        : ''}
                    </p>
                  )}
                </form>
              </div>
            </div>

            {activePage === 'seller-profile' && (
              <FeatureErrorBoundary feature="Seller profile" resetKeys={[effectiveSellerAddress]}>
                <SellerProfilePanel address={effectiveSellerAddress} />
              </FeatureErrorBoundary>
            )}
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Reputation Lookup
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'reputation' ? 'active' : ''}`}
            id="page-reputation"
          >
            {activePage === 'reputation' && <RemoteErrorBoundary remoteName="dashboard">
              <Suspense fallback={<RemoteFallback label="Reputation Dashboard" />}>
                <ReputationDashboard
                  initialAddress={reputationAddress}
                  onNavigateAddress={(addr) => handleNavigateReputation(addr)}
                  onLaunchCreate={() => setActivePage('create')}
                  onPactSignIn={handlePactSignIn}
                />
              </Suspense>
            </RemoteErrorBoundary>}
            {/* Experimental rollup (Issue #401): mounted only on this page and
                only when explicitly enabled, so its engine interval never runs
                during payment-shell startup. Disabled builds get an explicit
                notice instead of the panel. */}
            {activePage === 'reputation' && (
              <>
                <PrivateClaimPresentationPanel walletAddress={wallet.address} />
                <ExperimentalFeatureGate feature="rollup" loadingLabel="Optimistic Rollup">
                  <RollupStatusPanel demoMode />
                </ExperimentalFeatureGate>
              </>
            )}
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Get Commitment
         ────────────────────────────────────────────── */}
          <section className={`page ${activePage === 'lookup' ? 'active' : ''}`} id="page-lookup">
            <div className="section-header">
              <div>
                <div className="section-title">Get Commitment</div>
                <div className="section-sub">
                  Fetch the full details of any commitment by its ID
                </div>
              </div>
            </div>

            <div className="two-col">
              <div>
                <div className="card" style={{ marginBottom: '16px' }}>
                  <div className="card-header">
                    <div className="card-title">Commitment ID Lookup</div>
                  </div>
                  <div className="card-body">
                    <div className="form-group">
                      <label className="form-label" htmlFor="lookup-id">
                        Commitment ID
                      </label>
                      <input
                        type="number"
                        className="form-input"
                        id="lookup-id"
                        placeholder="e.g. 1"
                        min="1"
                      />
                    </div>
                    {lookupError && (
                      <div
                        style={{ color: '#dc2626', fontSize: '13px', marginBottom: '10px' }}
                        role="alert"
                      >
                        {lookupError}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: '10px' }}>
                      <button
                        className="btn btn-secondary"
                        disabled={!lookupResult}
                        title={
                          lookupResult
                            ? undefined
                            : 'Fetch a commitment first to check whether it is overdue'
                        }
                        onClick={() => {
                          if (!lookupResult) return;
                          const overdue =
                            lookupResult.status === 'Pending' &&
                            lookupResult.due_at * 1000 < Date.now();
                          alert(
                            overdue
                              ? `Commitment #${lookupResult.id} is overdue (due ${formatDeadline(lookupResult.due_at)}).`
                              : `Commitment #${lookupResult.id} is not overdue.`,
                          );
                        }}
                      >
                        Check Overdue
                      </button>
                      <button
                        className="btn btn-primary"
                        style={{ flex: '1' }}
                        id="btn-lookup"
                        disabled={lookupLoading}
                        onClick={handleLookup}
                      >
                        {lookupLoading && <div className="spinner"></div>}
                        <span className="btn-text">
                          {lookupLoading ? 'Fetching...' : 'Fetch Commitment'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Result */}
                {lookupResult && (
                  <div className="card" id="lookup-result-card">
                    <div className="card-header">
                      <div className="card-title">Commitment Details</div>
                      <LegacyStatusBadge id="lookup-status-badge" status={lookupResult.status} />
                    </div>
                    <div className="card-body" style={{ paddingTop: '14px' }}>
                      <div className="detail-panel" id="lookup-details">
                        <div>
                          <strong>ID:</strong> #{lookupResult.id}
                        </div>
                        <div>
                          <strong>Issuer:</strong> {lookupResult.issuer}
                        </div>
                        <div>
                          <strong>Counterparty:</strong> {lookupResult.counterparty}
                        </div>
                        <div>
                          <strong>Due:</strong> {formatDeadline(lookupResult.due_at)}
                        </div>
                        {lookupResult.outcome && (
                          <div>
                            <strong>Outcome:</strong> {lookupResult.outcome}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Sample IDs */}
              <div className="card">
                <div className="card-header">
                  <div className="card-title">Sample Commitments</div>
                </div>
                <div className="card-body" style={{ paddingTop: '14px' }}>
                  <div className="commitment-list" id="sample-commitments"></div>
                </div>
              </div>
            </div>
          </section>

          {/* ──────────────────────────────────────────────
         PAGE: Initialize
         ────────────────────────────────────────────── */}
          <section
            className={`page ${activePage === 'initialize' ? 'active' : ''}`}
            id="page-initialize"
          >
            <div className="section-header">
              <div>
                <div className="section-title">Initialize Contract</div>
                <div className="section-sub">One-time setup — designate the arbitrator address</div>
              </div>
            </div>

            <div className="two-col">
              <div className="card">
                <div className="card-header">
                  <div className="card-title">Initialization</div>
                </div>
                <div className="card-body">
                  <div className="inline-alert warning">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M8 2L1 14h14L8 2z" />
                      <path d="M8 6v4M8 11.5v.5" />
                    </svg>
                    This can only be called once. Once an arbitrator is set it cannot be changed
                    without redeploying the contract.
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="init-arbitrator">
                      Arbitrator Address
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      id="init-arbitrator"
                      placeholder="G..."
                      autoComplete="off"
                      spellCheck="false"
                    />
                    <div className="form-hint">
                      This address will be the sole entity able to resolve disputed commitments. It
                      must authorize this transaction.
                    </div>
                  </div>

                  <button
                    className="btn btn-primary btn-full"
                    id="btn-init"
                    disabled={actionsLocked}
                    onClick={() => {
                      handleGenericSubmit('Initialize Contract', () =>
                        submitInitRegistry(
                          wallet.address!,
                          wallet.provider!,
                          undefined,
                          previewOptions,
                        ),
                      );
                    }}
                  >
                    {isSubmitting && <div className="spinner"></div>}
                    <span className="btn-text">
                      {isSubmitting ? 'Initializing...' : 'Initialize Contract'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <div className="card-title">Contract Status</div>
                </div>
                <div className="card-body" style={{ paddingTop: '14px' }}>
                  <div className="detail-panel">
                    <div className="detail-row">
                      <span className="detail-key">Contract ID</span>
                      <span className="detail-val mono" style={{ fontSize: '11px' }}>
                        CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E
                      </span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Network</span>
                      <span className="detail-val">Stellar Testnet</span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Status</span>
                      <span className="detail-val">
                        <LegacyStatusBadge status="Fulfilled" label="Already Initialized" />
                      </span>
                    </div>
                  </div>
                  <button
                    className="btn btn-secondary btn-full"
                    style={{ marginTop: '12px' }}
                    onClick={() => {}}
                  >
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    >
                      <circle cx="6.5" cy="6.5" r="4.5" />
                      <path d="M14 14l-3-3" />
                    </svg>
                    Check Current Arbitrator
                  </button>
                  <div id="init-arbitrator-result" style={{ marginTop: '10px' }}></div>
                </div>
              </div>
            </div>
          </section>

          {/* ──────────────────────────────────────────────
               PAGE: BFT Mesh Network
               ────────────────────────────────────────────── */}
          <section className={`page ${activePage === 'mesh' ? 'active' : ''}`} id="page-mesh">
            {/* Experimental mesh (Issue #401): mounted only when this page is
                open and the feature is explicitly enabled, so its WebRTC
                transport and service worker never start during payment-shell
                startup. Disabled builds get an explicit notice instead. */}
            {activePage === 'mesh' && (
              <ExperimentalFeatureGate feature="mesh" loadingLabel="BFT Mesh Network">
                <MeshNetworkMonitor />
              </ExperimentalFeatureGate>
            )}
          </section>
        </main>
      </div>
    </SentryErrorBoundary>
  );
}
