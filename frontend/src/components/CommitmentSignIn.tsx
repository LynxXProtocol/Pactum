import { useState } from 'react';
import { useWallet } from '@/context/WalletContext';
import { walletSession } from '@/lib/wallet';
import { signInWithFreighter } from '@/lib/walletSession';
import { useIndexerMode } from '@/context/IndexerModeContext';

export function CommitmentSignIn() {
  const {
    address,
    provider,
    networkPassphrase,
    sessionEpoch,
    supportedNetwork,
    authToken,
    setAuthSession,
  } = useWallet();
  const { mode } = useIndexerMode();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (mode === 'local' || authToken) return null;
  if (!address) return <p>Connect a wallet to view your commitments.</p>;
  if (!supportedNetwork)
    return <p>Switch your wallet to Stellar Testnet to sign in and view your commitments.</p>;
  if (provider !== 'freighter')
    return <p>Connect Freighter to sign in and view your commitments.</p>;

  const signIn = async () => {
    const capturedAddress = address;
    const capturedEpoch = sessionEpoch;
    const capturedNetwork = networkPassphrase ?? undefined;
    setBusy(true);
    setError(null);
    try {
      const session = await signInWithFreighter(capturedAddress, {
        expectedEpoch: capturedEpoch,
        expectedNetworkPassphrase: capturedNetwork,
        session: walletSession,
      });
      setAuthSession(session.token, session.linkedAddresses, {
        address: session.address,
        networkPassphrase: session.networkPassphrase,
        expectedEpoch: capturedEpoch,
      });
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
