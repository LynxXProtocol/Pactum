/** Fail-closed diagnostics for settlement capabilities. */
export interface ReviewExpiry {
  commitmentId: bigint;
  expiryAt: bigint;
  expired: boolean;
}
export interface EscalationResolutionAction {
  commitmentId: bigint;
  action: string;
  treatsSilenceAsDelivery: boolean;
}
export interface SettlementDiagnostic {
  code: string;
  recoverable: boolean;
  requiresRevalidation: boolean;
  message: string;
}
export type TokenRestrictionFailure = SettlementDiagnostic;
export interface SettlementRevalidationResult {
  commitmentId: bigint;
  canRetry: boolean;
  diagnostic: TokenRestrictionFailure | null;
}
export class PactumSettlementError extends Error {
  constructor(public readonly code: string, message: string, public readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'PactumSettlementError';
  }
}
export function classifySettlementFailure(_error: unknown): SettlementDiagnostic {
  return {
    code: 'UNKNOWN_SETTLEMENT_FAILURE',
    recoverable: false,
    requiresRevalidation: true,
    message: 'Settlement could not be verified. Revalidation is required.',
  };
}
