import type { ContractCall } from '../transaction.js';
import { encodeAddress, encodeU64 } from '../xdr.js';

/**
 * Optional deployed-contract extensions not present in the pinned Registry source interface.
 * The existing client probes these capabilities and reports unsupported deployments explicitly.
 */
export const OptionalPaymentExtensions = {
  get_review_expiry(id: bigint): ContractCall<'get_review_expiry'> {
    return { method: 'get_review_expiry', args: [encodeU64(id)] };
  },
  get_escalation_resolution_action(id: bigint): ContractCall<'get_escalation_resolution_action'> {
    return { method: 'get_escalation_resolution_action', args: [encodeU64(id)] };
  },
  escalate_buyer_silence(caller: string, id: bigint): ContractCall<'escalate_buyer_silence'> {
    return {
      method: 'escalate_buyer_silence',
      args: [encodeAddress(caller), encodeU64(id)],
    };
  },
} as const;
