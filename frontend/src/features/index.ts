/**
 * Features module — public exports for stuck payment guidance and escalation UI.
 *
 * Usage:
 *   import { StuckPaymentGuidance, EscalationRemedy } from '@/features';
 */

export { StuckPaymentGuidance, type CommitmentWithAssessment } from './StuckPaymentGuidance';
export { EscalationRemedy, AVAILABLE_REMEDIES, type RemedyType } from './EscalationRemedy';
export {
  getErrorHelp,
  getEscalationHelp,
  statusToEscalationHint,
  errorCodeHelp,
  escalationHelp,
  type SettlementErrorCode,
  type EscalationEligibility,
  type HelpContext,
} from './helpContext';
