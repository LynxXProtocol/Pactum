import { KmsService } from '../kms/KmsService';
import type { PaidHistorySummary } from '../reputation/paid-history';

export class CertificateService {
  /**
   * Generates a W3C-compliant Verifiable Credential in JWT format
   * containing the user's DID and verified reputation data.
   *
   * PACT-088: Credentials now contain only versioned verified facts:
   * - On-chain trust score from Soroban (if available, null if archived/unavailable)
   * - Paid-history eligibility evaluation per PACT-005 policy
   * - Explicit policy version for forward compatibility
   *
   * Includes a short expiry time (1 hour) to prevent replay attacks.
   */
  public static async generateReputationCertificate(
    did: string,
    trustScore: number | null,
    paidHistory: PaidHistorySummary,
  ): Promise<string> {
    const kms = await KmsService.getInstance();

    // Calculate timestamps in seconds
    const now = Math.floor(Date.now() / 1000);
    const ONE_HOUR = 3600;
    const exp = now + ONE_HOUR;

    // Construct the W3C Verifiable Credential payload with verified data only
    const payload = {
      iss: 'did:pactum:issuer',
      sub: did,
      vc: {
        '@context': ['https://www.w3.org/2018/credentials/v1'],
        type: ['VerifiableCredential', 'ReputationCredential'],
        credentialSubject: {
          id: did,
          // On-chain trust score (null if entry is archived or Soroban unavailable)
          trustScore: trustScore,
          // Verified paid-history evaluation per PACT-005
          paidHistory: {
            policyVersion: paidHistory.policyVersion,
            eligible: paidHistory.eligible,
            reasonCodes: paidHistory.reasonCodes,
            categories: paidHistory.categories,
            qualifying: paidHistory.qualifying,
          },
        },
      },
      iat: now,
      exp: exp,
    };

    return kms.signJwt(payload);
  }
}
