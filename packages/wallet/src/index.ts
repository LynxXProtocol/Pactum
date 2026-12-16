/**
 * @pactum/wallet
 *
 * Shared wallet readiness contract for Pactum. Callers inject deterministic
 * account snapshots and an asset policy; the package performs fail-closed
 * balance, reserve, trustline, and recipient-readiness checks without network
 * or wallet dependencies.
 */
export {
  WalletReadinessError,
  assertReadiness,
  evaluateReadiness,
  walletAssetKey,
  type AccountBalance,
  type AccountKind,
  type AccountSnapshot,
  type ContractAsset,
  type CorrectiveAction,
  type CreditAsset,
  type NativeAsset,
  type ReadinessDetails,
  type ReadinessIssue,
  type ReadinessIssueCode,
  type ReadinessPolicy,
  type ReadinessRequest,
  type ReadinessResult,
  type WalletAsset,
  type WalletNetwork,
} from './readiness.ts';
