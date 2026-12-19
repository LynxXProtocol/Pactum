import { signPayloadWithFreighter } from './crypto';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

export async function signInWithFreighter(address: string): Promise<{
  token: string;
  linkedAddresses: string[];
}> {
  const challengeResponse = await fetch(`${API_BASE_URL}/auth/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, purpose: 'auth_session' }),
  });
  if (!challengeResponse.ok) throw new Error('Could not request a wallet sign-in challenge.');
  const challenge = (await challengeResponse.json()) as { challengeId: string; message: string };
  const { signatureBytes, signerAddress } = await signPayloadWithFreighter(
    challenge.message,
    address,
  );
  if (signerAddress !== address)
    throw new Error('The signing wallet does not match the connected account.');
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
  return { token: result.token, linkedAddresses: result.subject.linkedAddresses ?? [] };
}
