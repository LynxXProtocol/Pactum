import { publicEnv } from './publicEnv';
import { signPayloadWithFreighter } from './crypto';
import {
  PACTUM_NETWORK_PASSPHRASE,
  WalletSessionError,
  type WalletSessionCoordinator,
} from './wallet';

const API_BASE_URL = publicEnv.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';

export interface SignInWithFreighterOptions {
  /** Expected wallet session epoch captured before requesting the challenge. */
  expectedEpoch?: number;
  /** Expected Stellar network passphrase for this sign-in session. */
  expectedNetworkPassphrase?: string;
  /** Optional coordinator to assert freshness before verifying & returning the token. */
  session?: WalletSessionCoordinator;
}

export interface FreighterAuthSessionResult {
  token: string;
  linkedAddresses: string[];
  address: string;
  networkPassphrase: string;
  epoch?: number;
}

export async function signInWithFreighter(
  address: string,
  options: SignInWithFreighterOptions = {},
): Promise<FreighterAuthSessionResult> {
  const networkPassphrase = options.expectedNetworkPassphrase ?? PACTUM_NETWORK_PASSPHRASE;
  const session = options.session;

  const assertFresh = () => {
    if (session) {
      session.assertSessionMatches({
        epoch: options.expectedEpoch,
        address,
        networkPassphrase,
      });
    }
  };

  assertFresh();

  const challengeResponse = await fetch(`${API_BASE_URL}/auth/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, purpose: 'auth_session' }),
  });
  if (!challengeResponse.ok) throw new Error('Could not request a wallet sign-in challenge.');
  const challenge = (await challengeResponse.json()) as { challengeId: string; message: string };

  assertFresh();

  const { signatureBytes, signerAddress } = await signPayloadWithFreighter(
    challenge.message,
    address,
  );
  if (signerAddress !== address) {
    throw new WalletSessionError(
      'AUTH_SESSION_MISMATCH',
      'The signing wallet does not match the connected account.',
    );
  }

  assertFresh();

  const signature = btoa(Array.from(signatureBytes, (byte) => String.fromCharCode(byte)).join(''));
  const response = await fetch(`${API_BASE_URL}/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId: challenge.challengeId, address, signature }),
  });
  if (!response.ok) throw new Error('Wallet sign-in could not be verified. Please try again.');
  const result = (await response.json()) as {
    token: string;
    subject: { linkedAddresses: string[] };
  };
  if (!result.token) throw new Error('The sign-in response did not include a session.');

  assertFresh();

  return {
    token: result.token,
    linkedAddresses: result.subject.linkedAddresses ?? [],
    address,
    networkPassphrase,
    epoch: options.expectedEpoch,
  };
}
