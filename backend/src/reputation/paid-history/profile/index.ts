export {
  PROFILE_OWNERSHIP_POLICY_VERSION,
  ProfileError,
  type AccountLinkChallenge,
  type Clock,
  type LinkedWalletRecord,
  type LinkedWalletStatus,
  type ProfileAuditEvent,
  type ProfileErrorCode,
  type PublicProfile,
  type SignedActionProof,
  type WalletSignatureVerifier,
} from './types';

export {
  buildCreateProfilePayload,
  buildLinkChallengePayload,
  buildRevokeLinkPayload,
  buildUpdateProfilePayload,
  DEFAULT_CHALLENGE_TTL_SECONDS,
  normalizeHandle,
  normalizeWallet,
  ProfileOwnershipService,
  type ProfileOwnershipDeps,
} from './profileStore';

export {
  evaluateLinkedProfileHistory,
  type LinkedProfileHistoryResult,
} from './profileHistory';
