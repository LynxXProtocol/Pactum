import { publicEnv } from '../../lib/publicEnv';
import { useEffect, useState, type FormEvent } from 'react';
import { isReceiptToken, parsePublicReceipt, type PublicReceipt } from './publicReceipt';
import ExplorerLink from './ExplorerLink';
import './PublicReceiptPage.css';

type State = { kind: 'empty' | 'loading' | 'missing' | 'error' } | { kind: 'ready'; receipt: PublicReceipt };

export default function PublicReceiptPage() {
  const [token, setToken] = useState(() => window.location.pathname.split('/')[2] ?? '');
  const [input, setInput] = useState(token);
  const [state, setState] = useState<State>({ kind: 'empty' });
  const [attempt, setAttempt] = useState(0);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    const onPop = () => {
      const next = window.location.pathname.split('/')[2] ?? '';
      setToken(next); setInput(next); setInvalid(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (!token) { setState({ kind: 'empty' }); return; }
    if (!isReceiptToken(token)) { setState({ kind: 'missing' }); return; }
    const controller = new AbortController();
    setState({ kind: 'loading' });
    const base = (publicEnv.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
    fetch(`${base}/pacts/public-receipts/${token}`, {
      signal: controller.signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    }).then(async response => {
      if (response.status === 404 || response.status === 410) return { kind: 'missing' } as State;
      if (!response.ok) return { kind: 'error' } as State;
      const receipt = parsePublicReceipt(await response.json());
      return receipt ? { kind: 'ready', receipt } as State : { kind: 'error' } as State;
    }).then(next => { if (!controller.signal.aborted) setState(next); })
      .catch(() => { if (!controller.signal.aborted) setState({ kind: 'error' }); });
    return () => controller.abort();
  }, [token, attempt]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = input.trim();
    if (!isReceiptToken(next)) { setInvalid(true); return; }
    setInvalid(false);
    window.history.pushState(null, '', '/receipt/' + next);
    setToken(next);
    setAttempt(n => n + 1);
  }

  return <main className="receipt-page">
    <a href="/" className="receipt-back">← Back to Pactum</a>
    <article className="receipt-card">
      <p className="receipt-eyebrow">Payment Pacts · Public verification</p>
      <h1>Verify a completion receipt</h1>
      <p>Inspect the public settlement reference shared by its owner. A settlement outcome does not certify work quality. The linked chain transaction is public and may reveal additional information.</p>
      <form onSubmit={submit}>
        <label htmlFor="receipt-token">Receipt token</label>
        <div className="receipt-input-row">
          <input id="receipt-token" value={input} onChange={e => { setInput(e.target.value); setInvalid(false); }}
            autoComplete="off" spellCheck={false} aria-invalid={invalid} aria-describedby={invalid ? 'receipt-invalid' : undefined} />
          <button type="submit">Verify receipt</button>
        </div>
        {invalid && <p id="receipt-invalid" role="alert">Enter a valid 43-character receipt token.</p>}
      </form>
      <section aria-live="polite" aria-busy={state.kind === 'loading'}>
        {state.kind === 'empty' && <p>Enter a shared token to view its evidence. No wallet connection is required.</p>}
        {state.kind === 'loading' && <p>Checking receipt…</p>}
        {state.kind === 'missing' && <p>Receipt unavailable. The link may be invalid, revoked, or no longer supported.</p>}
        {state.kind === 'error' && <><p>Unable to verify the receipt right now.</p>
          <button onClick={() => setAttempt(n => n + 1)}>Retry</button></>}
        {state.kind === 'ready' && <>
          <h2>Public settlement evidence</h2>
          <dl><dt>Network</dt><dd>{state.receipt.network}</dd>
            <dt>Outcome</dt><dd>{state.receipt.outcome === 'paid' ? 'Paid' : 'Paid late'}</dd>
            <dt>Contract</dt><dd><ExplorerLink network={state.receipt.network} target="contract" id={state.receipt.contractId} /></dd>
            <dt>Transaction</dt><dd><ExplorerLink network={state.receipt.network} target="tx" id={state.receipt.transactionHash} /></dd></dl>
        </>}
      </section>
    </article>
  </main>;
}
