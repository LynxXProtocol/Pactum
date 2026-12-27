import { useState } from 'react';
import { useWallet } from '../context/WalletContext';
import WalletConnectButton from './WalletConnectButton';

export default function StorageSignIn() {
  const { address, storageSession, signInForStorage } = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!address)
    return (
      <div className="inline-alert info">
        Connect your wallet to view your commitments. <WalletConnectButton />
      </div>
    );
  if (storageSession) return null;
  return (
    <div className="inline-alert info" role="status">
      <p>Sign in with your wallet to load your stored commitments.</p>
      <button
        className="btn btn-secondary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await signInForStorage();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Wallet sign-in failed.');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Signing in…' : 'Sign in to storage'}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function StorageSessionError() {
  const { clearStorageSession } = useWallet();
  return (
    <div className="inline-alert warning" role="alert">
      Could not load your commitments. Check your connection or sign in again.
      <button className="btn btn-secondary" onClick={clearStorageSession}>
        Sign in again
      </button>
    </div>
  );
}
