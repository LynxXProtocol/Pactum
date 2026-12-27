import type { WalletProvider } from './wallet';

const SESSION_KEY = 'pactum_auth_session';
const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

export interface StoredAuthSession {
  address: string;
  token: string;
  linkedAddresses: string[];
}

export function readAuthSession(address?: string | null): StoredAuthSession | null {
  if (typeof sessionStorage === 'undefined' || address === null) return null;
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as StoredAuthSession;
    if (!session.address || !session.token || (address && session.address !== address)) return null;
    return session;
  } catch {
    return null;
  }
}

export function clearAuthSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* Storage unavailable. */
  }
}

export function saveAuthSession(session: StoredAuthSession): void {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

async function authRequest<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${API_BASE_URL}/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Wallet sign-in failed. Please try again.');
  return response.json() as Promise<T>;
}

export async function signInForStorage(
  address: string,
  provider: WalletProvider,
): Promise<StoredAuthSession> {
  const { signMessageWithWallet } = await import('./wallet-adapters/capability-adapter');
  const challenge = await authRequest<{ challengeId: string; message: string }>('challenge', {
    address,
    purpose: 'auth_session',
  });
  const signature = await signMessageWithWallet(provider, challenge.message, { address });
  if (signature.signerAddress && signature.signerAddress !== address) {
    throw new Error('The signing wallet does not match the connected account.');
  }
  const result = await authRequest<{
    token: string;
    subject: { primaryAddress: string; linkedAddresses?: string[] };
  }>('verify', { address, challengeId: challenge.challengeId, signature: signature.signedMessage });
  if (
    result.subject.primaryAddress !== address &&
    !result.subject.linkedAddresses?.includes(address)
  ) {
    throw new Error('Unexpected sign-in account.');
  }
  const session = {
    address,
    token: result.token,
    linkedAddresses: result.subject.linkedAddresses ?? [],
  };
  return session;
}
