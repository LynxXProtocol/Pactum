import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { useWallet } from 'host/WalletContext';
import {
  acceptInvitation,
  createDraft,
  createInvitation,
  getPact,
  listPacts,
  PactRequestError,
  previewInvitation,
  type InvitationPreview,
  type PactRecord,
  type PactTerms,
} from '../lib/repeatPacts';
import './RepeatClientPacts.css';

interface RepeatClientPactsProps {
  onSignIn?: () => Promise<void>;
}

function defaultDeadline(): string {
  const date = new Date(Date.now() + 7 * 86400_000);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function errorMessage(error: unknown): string {
  if (error instanceof PactRequestError && error.code === 'STALE_VERSION') {
    return 'These terms changed after the invitation was created. Ask the seller for a current invitation.';
  }
  if (error instanceof PactRequestError && error.status === 401) {
    return 'Your wallet session expired. Sign in again to continue.';
  }
  if (error instanceof Error) return error.message;
  return 'The Payment Pacts service could not complete this request.';
}

function shortenAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export default function RepeatClientPacts({ onSignIn }: RepeatClientPactsProps) {
  const wallet = useWallet();
  const [invitationToken] = useState(() =>
    new URLSearchParams(window.location.search).get('pactInvite'),
  );
  const [pacts, setPacts] = useState<PactRecord[]>([]);
  const [loading, setLoading] = useState(Boolean(wallet.authToken));
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<PactRecord | null>(null);
  const [draft, setDraft] = useState<PactRecord | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [amountMinor, setAmountMinor] = useState('');
  const [currency, setCurrency] = useState('');
  const [dueAt, setDueAt] = useState(defaultDeadline);
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [acceptedPact, setAcceptedPact] = useState<PactRecord | null>(null);

  useEffect(() => {
    if (!invitationToken) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('pactInvite');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }, [invitationToken]);

  useEffect(() => {
    if (invitationToken) {
      setLoading(false);
      return;
    }
    if (!wallet.authToken) {
      setLoading(false);
      setPacts([]);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void listPacts(wallet.authToken, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted) setPacts(items);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [invitationToken, wallet.authToken]);

  useEffect(() => {
    if (!invitationToken || !wallet.authToken) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void previewInvitation(wallet.authToken, invitationToken)
      .then((result) => {
        if (!controller.signal.aborted) setPreview(result);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [invitationToken, wallet.authToken]);

  const sellerAddresses = new Set(
    [wallet.address, ...wallet.linkedAddresses]
      .filter((address): address is string => Boolean(address))
      .map((address) => address.toUpperCase()),
  );
  const repeatablePacts = pacts.filter(
    (pact) =>
      sellerAddresses.has(pact.seller.toUpperCase()) &&
      pact.buyer &&
      (pact.status === 'accepted' || pact.status === 'frozen'),
  );

  const choosePact = (pact: PactRecord) => {
    setSelected(pact);
    setDraft(null);
    setShareUrl(null);
    setError(null);
    setTitle(pact.terms.title);
    setDescription(pact.terms.description);
    setAmountMinor(String(pact.terms.amountMinor));
    setCurrency(pact.terms.currency);
    setDueAt(defaultDeadline());
  };

  const handleCreateDraft = async (event: FormEvent) => {
    event.preventDefault();
    if (!wallet.authToken || !selected) return;
    const parsedAmount = Number(amountMinor);
    const deadline = new Date(dueAt);
    if (
      title.trim().length === 0 ||
      description.trim().length === 0 ||
      !Number.isSafeInteger(parsedAmount) ||
      parsedAmount <= 0 ||
      !currency.trim() ||
      Number.isNaN(deadline.getTime()) ||
      deadline <= new Date()
    ) {
      setError(
        'Enter a title, delivery summary, positive whole minor-unit amount, currency and future deadline.',
      );
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const terms: PactTerms = {
        title: title.trim(),
        description: description.trim(),
        amountMinor: parsedAmount,
        currency: currency.trim(),
        dueAt: deadline.toISOString(),
      };
      setDraft(await createDraft(wallet.authToken, terms));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvitation = async () => {
    if (!wallet.authToken || !draft || !selected?.buyer) return;
    setBusy(true);
    setError(null);
    try {
      const result = await createInvitation(wallet.authToken, draft.id, selected.buyer);
      const url = new URL(
        `/reputation/${encodeURIComponent(draft.seller)}`,
        window.location.origin,
      );
      url.searchParams.set('pactInvite', result.token);
      setShareUrl(url.toString());
      setCopyState('idle');
      setDraft({ ...draft, currentVersion: result.invitation.version });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleAccept = async () => {
    if (!wallet.authToken || !invitationToken || !preview) return;
    setBusy(true);
    setError(null);
    try {
      setAcceptedPact(await acceptInvitation(wallet.authToken, invitationToken, preview.version));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const refreshDraftStatus = async () => {
    if (!wallet.authToken || !draft) return;
    setRefreshing(true);
    setError(null);
    try {
      setDraft(await getPact(wallet.authToken, draft.id));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setRefreshing(false);
    }
  };

  const copyInvitation = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  };

  const handleSignIn = async () => {
    setError(null);
    try {
      if (!onSignIn) throw new Error('Sign-in is unavailable in this dashboard context.');
      await onSignIn();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const handleConnect = async () => {
    setError(null);
    try {
      await wallet.connectWallet('freighter');
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const panelStyle: CSSProperties = {
    padding: '20px 24px',
    marginBottom: '24px',
    border: '1px solid #cbd5e1',
    borderRadius: '20px',
    background: '#fff',
    boxShadow: '0 4px 20px -2px rgba(0,0,0,0.05)',
  };
  const buttonStyle: CSSProperties = {
    minHeight: 40,
    padding: '8px 14px',
    border: 0,
    borderRadius: 10,
    background: '#4f46e5',
    color: '#fff',
    font: 'inherit',
    fontWeight: 700,
    cursor: 'pointer',
  };

  if (invitationToken) {
    return (
      <section
        className="repeat-pacts-panel"
        style={panelStyle}
        aria-labelledby="repeat-pacts-title"
      >
        <h2 id="repeat-pacts-title">Review repeat-client pact</h2>
        {!wallet.address ? (
          <div>
            <p role="status">Connect the buyer wallet to review this invitation.</p>
            <button
              type="button"
              style={buttonStyle}
              disabled={wallet.isConnecting}
              onClick={() => void handleConnect()}
            >
              {wallet.isConnecting ? 'Connecting…' : 'Connect Freighter'}
            </button>
            {error && <p role="alert">{error}</p>}
          </div>
        ) : !wallet.authToken ? (
          <div>
            <p role="status">Sign in with the buyer wallet to inspect the pinned terms.</p>
            {wallet.provider === 'freighter' && (
              <button type="button" style={buttonStyle} onClick={() => void handleSignIn()}>
                Sign in
              </button>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        ) : loading ? (
          <p role="status" aria-live="polite">
            Loading invitation terms…
          </p>
        ) : preview ? (
          acceptedPact ? (
            <div role="status" aria-live="polite">
              <strong>Terms version {acceptedPact.acceptedVersion} accepted.</strong>
              <p>
                Funding required — this pact is awaiting funding. No escrow or payment operation is
                available through the current pact API.
              </p>
            </div>
          ) : (
            <>
              <dl className="repeat-pacts-terms">
                <div>
                  <dt>Seller</dt>
                  <dd>{shortenAddress(preview.seller)}</dd>
                </div>
                <div>
                  <dt>Title</dt>
                  <dd>{preview.terms.title}</dd>
                </div>
                <div>
                  <dt>Delivery</dt>
                  <dd>{preview.terms.description}</dd>
                </div>
                <div>
                  <dt>Amount</dt>
                  <dd>
                    {preview.terms.amountMinor} {preview.terms.currency} (minor units)
                  </dd>
                </div>
                <div>
                  <dt>Due</dt>
                  <dd>{new Date(preview.terms.dueAt).toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Terms version</dt>
                  <dd>v{preview.version}</dd>
                </div>
              </dl>
              <p>Acceptance freezes this version. Review the terms before accepting.</p>
              <button
                type="button"
                style={buttonStyle}
                disabled={busy || !wallet.isConnected}
                onClick={() => void handleAccept()}
              >
                {busy ? 'Accepting…' : 'Accept pact terms'}
              </button>
            </>
          )
        ) : error ? (
          <div role="alert">
            <p>{error}</p>
            {error.includes('session expired') && wallet.provider === 'freighter' && (
              <button type="button" style={buttonStyle} onClick={() => void handleSignIn()}>
                Sign in again
              </button>
            )}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section className="repeat-pacts-panel" style={panelStyle} aria-labelledby="repeat-pacts-title">
      <h2 id="repeat-pacts-title">Repeat a Payment Pact</h2>
      <p>
        Start a new pact for a previous buyer. Only the title, delivery summary, amount and currency
        are copied; the deadline is new and metadata is not copied.
      </p>
      {!wallet.address ? (
        <div>
          <p role="status">Connect a seller wallet to manage Payment Pacts.</p>
          <button
            type="button"
            style={buttonStyle}
            disabled={wallet.isConnecting}
            onClick={() => void handleConnect()}
          >
            {wallet.isConnecting ? 'Connecting…' : 'Connect Freighter'}
          </button>
          {error && <p role="alert">{error}</p>}
        </div>
      ) : !wallet.authToken ? (
        <div>
          <p role="status">Sign in with Freighter to load your pacts.</p>
          {wallet.provider === 'freighter' && (
            <button type="button" style={buttonStyle} onClick={() => void handleSignIn()}>
              Sign in
            </button>
          )}
        </div>
      ) : loading ? (
        <p role="status" aria-live="polite">
          Loading your pacts…
        </p>
      ) : error ? (
        <div role="alert">
          <p>{error}</p>
          {error.includes('session expired') && wallet.provider === 'freighter' ? (
            <button type="button" style={buttonStyle} onClick={() => void handleSignIn()}>
              Sign in again
            </button>
          ) : (
            <button type="button" style={buttonStyle} onClick={() => window.location.reload()}>
              Retry
            </button>
          )}
        </div>
      ) : selected ? (
        <>
          {!draft ? (
            <form className="repeat-pacts-form" onSubmit={(event) => void handleCreateDraft(event)}>
              <p>
                New pact with buyer{' '}
                <span className="repeat-pacts-address">{shortenAddress(selected.buyer ?? '')}</span>
              </p>
              <label>
                Title
                <input
                  required
                  maxLength={200}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
              <label>
                Public delivery summary
                <textarea
                  required
                  maxLength={4000}
                  rows={3}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </label>
              <div className="repeat-pacts-grid">
                <label>
                  Amount (minor units)
                  <input
                    required
                    inputMode="numeric"
                    value={amountMinor}
                    onChange={(event) => setAmountMinor(event.target.value)}
                  />
                </label>
                <label>
                  Currency
                  <input
                    required
                    maxLength={16}
                    value={currency}
                    onChange={(event) => setCurrency(event.target.value)}
                  />
                </label>
                <label>
                  New deadline
                  <input
                    required
                    type="datetime-local"
                    value={dueAt}
                    onChange={(event) => setDueAt(event.target.value)}
                  />
                </label>
              </div>
              <p className="repeat-pacts-note">
                Private terms, resolver details and metadata are not copied.
              </p>
              {error && <p role="alert">{error}</p>}
              <button type="submit" style={buttonStyle} disabled={busy || !wallet.isConnected}>
                {busy ? 'Creating draft…' : 'Create new pact draft'}
              </button>
              <button
                type="button"
                className="repeat-pacts-secondary"
                onClick={() => setSelected(null)}
              >
                Cancel
              </button>
            </form>
          ) : (
            <div className="repeat-pacts-result" aria-live="polite">
              <p>
                New pact <strong>{draft.id}</strong> · terms version v{draft.currentVersion} ·
                awaiting buyer acceptance.
              </p>
              {!shareUrl ? (
                <>
                  <p>Only the previous buyer can accept this invitation.</p>
                  {error && <p role="alert">{error}</p>}
                  <button
                    type="button"
                    style={buttonStyle}
                    disabled={busy || !wallet.isConnected}
                    onClick={() => void handleCreateInvitation()}
                  >
                    {busy ? 'Creating invitation…' : 'Create buyer invitation'}
                  </button>
                </>
              ) : (
                <>
                  {draft.status === 'accepted' || draft.status === 'frozen' ? (
                    <p role="status">
                      Buyer accepted version v{draft.acceptedVersion}. Funding is required before
                      work starts; the connected pact API does not expose a funding operation.
                    </p>
                  ) : (
                    <>
                      <label>
                        Share this one-time invitation link
                        <input
                          readOnly
                          value={shareUrl}
                          onFocus={(event) => event.currentTarget.select()}
                        />
                      </label>
                      <button
                        type="button"
                        style={buttonStyle}
                        onClick={() => void copyInvitation()}
                      >
                        {copyState === 'copied' ? 'Copied' : 'Copy invitation link'}
                      </button>
                      {copyState === 'failed' && (
                        <p role="alert">Clipboard access failed. Select and copy the link above.</p>
                      )}
                      <p role="status">
                        Waiting for the buyer to accept version v{draft.currentVersion}. Funding is
                        required after acceptance.
                      </p>
                      <button
                        type="button"
                        className="repeat-pacts-secondary"
                        disabled={refreshing}
                        onClick={() => void refreshDraftStatus()}
                      >
                        {refreshing ? 'Checking…' : 'Refresh acceptance status'}
                      </button>
                    </>
                  )}
                </>
              )}
              <button
                type="button"
                className="repeat-pacts-secondary"
                onClick={() => setSelected(null)}
              >
                Choose another previous pact
              </button>
            </div>
          )}
        </>
      ) : repeatablePacts.length ? (
        <ul className="repeat-pacts-list">
          {repeatablePacts.map((pact) => (
            <li key={pact.id}>
              <div>
                <strong>{pact.terms.title}</strong>
                <span>Buyer: {shortenAddress(pact.buyer ?? '')}</span>
                <small>
                  {pact.status} · version {pact.acceptedVersion}
                </small>
              </div>
              <button
                type="button"
                className="repeat-pacts-secondary"
                onClick={() => choosePact(pact)}
              >
                Repeat
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status">No accepted pacts with a buyer are available to repeat yet.</p>
      )}
    </section>
  );
}
