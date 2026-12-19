import { useState } from 'react';
import { useWallet } from '@/context/WalletContext';
import { signInWithFreighter } from '@/lib/walletSession';
import { useIndexerMode } from '@/context/IndexerModeContext';

export function CommitmentSignIn() {
  const { address, provider, authToken, setAuthSession } = useWallet();
  const { mode } = useIndexerMode();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (mode === 'local' || authToken) return null;
  if (!address) return <p>Connect a wallet to view your commitments.</p>;
  if (provider !== 'freighter')
    return <p>Connect Freighter to sign in and view your commitments.</p>;

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const session = await signInWithFreighter(address);
      setAuthSession(session.token, session.linkedAddresses);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Wallet sign-in failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <button type="button" onClick={() => void signIn()} disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in to view commitments'}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
