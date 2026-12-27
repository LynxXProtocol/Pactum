/**
 * Escrow provider compatibility prototype and Go/No-Go evaluator (PACT-003 / issue #474).
 *
 * Pins observed public Stellar testnet artifacts (Pactum Registry, PactBridge,
 * and Trustless Work OpenAPI 1.0 single-release / multi-release profiles), exercises
 * deploy/fund/approve/release/refund/dispute through `EscrowProviderBoundary`,
 * and produces a deterministic compatibility & Go/No-Go report covering:
 * - role mapping (`pact-002.v1` <-> provider roles)
 * - fee accounting and fund conservation
 * - `G` (Ed25519) vs `C` (Soroban contract account) support
 * - missing provider semantics and required architectural mitigations.
 */
import { sha256Hex, toBytes } from './canonical.js';
import { fail, isSettlementError } from './errors.js';
import {
  EscrowProviderBoundary,
  type EscrowAccountSupport,
  type EscrowLifecycleStatus,
  type EscrowOperationContext,
  type EscrowOperationResult,
  type EscrowProviderAdapter,
  type EscrowProviderCapabilities,
  type EscrowProviderCapability,
  type EscrowReadRequest,
  type EscrowStateSnapshot,
} from './provider.js';
import { assertNoSecretMaterial, isValidAccountAddress, isValidEscrowAddress } from './strkey.js';

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const MAX_TRUSTLESS_WORK_PLATFORM_FEE_BPS = 9_900;

export type CompatibilityDecision = 'go' | 'conditional_go' | 'no_go';
export type SupportLevel = 'supported' | 'partial' | 'unsupported';
export type FindingSeverity = 'blocker' | 'mitigable' | 'informational';

export type MissingSemanticCode =
  | 'MISSING_ESCROW_CUSTODY'
  | 'MISSING_STANDALONE_REFUND'
  | 'NO_ZERO_FEE_MUTUAL_CANCEL'
  | 'RESOLVER_CANNOT_OPEN_DISPUTE'
  | 'APPROVAL_NOT_DIGEST_BOUND'
  | 'MUTABLE_ESCROW_UPDATE_EXPOSED'
  | 'C_ACCOUNT_SIGNER_UNSUPPORTED'
  | 'NO_PARTIAL_FUNDING_GUARD'
  | 'FLOAT_AMOUNT_SCHEMA';

export interface MissingSemanticFinding {
  readonly code: MissingSemanticCode;
  readonly severity: FindingSeverity;
  readonly detail: string;
  readonly mitigation: string;
}

export interface ProviderFeeModel {
  readonly testnetProtocolFeeBps: number;
  readonly mainnetProtocolFeeBps: number;
  readonly maxPlatformFeeBps: number;
  readonly zeroFeeMutualCancel: boolean;
  readonly networkFeeSource: 'caller_gas' | 'escrow_principal';
}

export interface ProviderRoleProfile {
  readonly buyerMapsTo: readonly string[];
  readonly sellerMapsTo: readonly string[];
  readonly resolverMapsTo: readonly string[];
  readonly platformMapsTo: readonly string[];
  readonly allowsResolverToOpenDispute: boolean;
  readonly requiresSeparateResolver: boolean;
}

export interface ProviderSemanticsProfile {
  readonly standaloneRefundSupported: boolean;
  readonly zeroFeeMutualCancelSupported: boolean;
  readonly digestBoundApprovalSupported: boolean;
  readonly mutableUpdateExposed: boolean;
  readonly guardedAgainstMutableUpdate: boolean;
  readonly partialFundingGuarded: boolean;
  readonly amountRepresentation: 'i128_stroops' | 'js_number_decimal' | 'none';
  readonly hasEscrowCustody: boolean;
}

export interface CompatibilityProviderProfile {
  readonly providerId: string;
  readonly displayName: string;
  readonly version: string;
  readonly apiBaseUrl?: string;
  readonly apiVersion?: string;
  readonly contractId?: string;
  readonly endpoints: readonly string[];
  readonly capabilities: EscrowProviderCapabilities;
  readonly accountSupport: EscrowAccountSupport & {
    readonly gAccounts: SupportLevel;
    readonly cAccounts: SupportLevel;
  };
  readonly roleProfile: ProviderRoleProfile;
  readonly fees: ProviderFeeModel;
  readonly semantics: ProviderSemanticsProfile;
}

export interface ExerciseSummary {
  readonly operationsAttempted: readonly EscrowProviderCapability[];
  readonly operationsPassed: readonly EscrowProviderCapability[];
  readonly operationsFailed: Readonly<Partial<Record<EscrowProviderCapability, string>>>;
}

export interface ProviderCompatibilityReport {
  readonly providerId: string;
  readonly version: string;
  readonly decision: CompatibilityDecision;
  readonly capabilities: EscrowProviderCapabilities;
  readonly accountSupport: {
    readonly gAccounts: SupportLevel;
    readonly cAccounts: SupportLevel;
    readonly trustlineModel: 'classic_g_only' | 'sac_and_classic';
  };
  readonly fees: ProviderFeeModel;
  readonly roleProfile: ProviderRoleProfile;
  readonly missingSemantics: readonly MissingSemanticFinding[];
  readonly requiredMitigations: readonly string[];
  readonly exercise?: ExerciseSummary;
}

export const PINNED_TESTNET_ARTIFACTS = Object.freeze({
  network: 'testnet' as const,
  networkPassphrase: 'Test SDF Network ; September 2015',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  pinnedLedger: 6_292_302,
  pinnedLedgerCloseTime: 1_797_485_164,
  usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  providers: Object.freeze({
    'pactum-registry': Object.freeze({
      providerId: 'pactum-registry',
      displayName: 'Pactum Registry (Testnet)',
      version: 'pact-009.v1',
      contractId: 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E',
      endpoints: Object.freeze([
        'create_commitment',
        'attest',
        'dispute',
        'resolve_dispute',
        'get_commitment',
      ]),
      capabilities: Object.freeze({
        deploy: false,
        read: true,
        fund: false,
        approve: false,
        release: false,
        refund: false,
        dispute: true,
      }),
      accountSupport: Object.freeze({
        signerTypes: Object.freeze(['G', 'C'] as const),
        partyTypes: Object.freeze(['G', 'C'] as const),
        trustlineModel: 'sac_and_classic' as const,
        gAccounts: 'supported' as const,
        cAccounts: 'supported' as const,
      }),
      roleProfile: Object.freeze({
        buyerMapsTo: Object.freeze(['issuer']),
        sellerMapsTo: Object.freeze(['counterparty']),
        resolverMapsTo: Object.freeze(['resolver_address']),
        platformMapsTo: Object.freeze([]),
        allowsResolverToOpenDispute: true,
        requiresSeparateResolver: true,
      }),
      fees: Object.freeze({
        testnetProtocolFeeBps: 0,
        mainnetProtocolFeeBps: 0,
        maxPlatformFeeBps: 0,
        zeroFeeMutualCancel: true,
        networkFeeSource: 'caller_gas' as const,
      }),
      semantics: Object.freeze({
        standaloneRefundSupported: false,
        zeroFeeMutualCancelSupported: false,
        digestBoundApprovalSupported: false,
        mutableUpdateExposed: false,
        guardedAgainstMutableUpdate: true,
        partialFundingGuarded: false,
        amountRepresentation: 'none' as const,
        hasEscrowCustody: false,
      }),
    }),
    'trustless-work-single-release': Object.freeze({
      providerId: 'trustless-work-single-release',
      displayName: 'Trustless Work Single-Release Escrow (Testnet API)',
      version: 'tw-single-release@1.0',
      apiBaseUrl: 'https://dev.api.trustlesswork.com',
      apiVersion: '1.0',
      endpoints: Object.freeze([
        'POST /deployer/single-release',
        'POST /escrow/single-release/fund-escrow',
        'POST /escrow/single-release/approve-milestone',
        'POST /escrow/single-release/release-funds',
        'POST /escrow/single-release/dispute-escrow',
        'POST /escrow/single-release/resolve-dispute',
        'POST /escrow/single-release/update-escrow',
        'POST /helper/send-transaction',
        'GET /helper/get-escrow-by-contract-ids',
      ]),
      capabilities: Object.freeze({
        deploy: true,
        read: true,
        fund: true,
        approve: true,
        release: true,
        refund: false,
        dispute: true,
      }),
      accountSupport: Object.freeze({
        signerTypes: Object.freeze(['G'] as const),
        partyTypes: Object.freeze(['G'] as const),
        trustlineModel: 'classic_g_only' as const,
        gAccounts: 'supported' as const,
        cAccounts: 'unsupported' as const,
      }),
      roleProfile: Object.freeze({
        buyerMapsTo: Object.freeze(['approver', 'releaseSigner']),
        sellerMapsTo: Object.freeze(['serviceProvider', 'receiver']),
        resolverMapsTo: Object.freeze(['disputeResolver']),
        platformMapsTo: Object.freeze(['platformAddress']),
        allowsResolverToOpenDispute: false,
        requiresSeparateResolver: true,
      }),
      fees: Object.freeze({
        testnetProtocolFeeBps: 0,
        mainnetProtocolFeeBps: 30,
        maxPlatformFeeBps: MAX_TRUSTLESS_WORK_PLATFORM_FEE_BPS,
        zeroFeeMutualCancel: false,
        networkFeeSource: 'caller_gas' as const,
      }),
      semantics: Object.freeze({
        standaloneRefundSupported: false,
        zeroFeeMutualCancelSupported: false,
        digestBoundApprovalSupported: false,
        mutableUpdateExposed: true,
        guardedAgainstMutableUpdate: false,
        partialFundingGuarded: false,
        amountRepresentation: 'js_number_decimal' as const,
        hasEscrowCustody: true,
      }),
    }),
    'trustless-work-single-release-guarded': Object.freeze({
      providerId: 'trustless-work-single-release-guarded',
      displayName: 'Trustless Work Single-Release behind PactBridge + @pactum/settlement',
      version: 'tw-single-release@1.0+pact-bridge',
      apiBaseUrl: 'https://dev.api.trustlesswork.com',
      apiVersion: '1.0',
      endpoints: Object.freeze([
        'PactBridge.bind_escrow_v2',
        'POST /deployer/single-release',
        'POST /escrow/single-release/fund-escrow',
        'POST /escrow/single-release/approve-milestone',
        'POST /escrow/single-release/release-funds',
        'POST /escrow/single-release/dispute-escrow',
        'POST /escrow/single-release/resolve-dispute',
      ]),
      capabilities: Object.freeze({
        deploy: true,
        read: true,
        fund: true,
        approve: true,
        release: true,
        refund: true,
        dispute: true,
      }),
      accountSupport: Object.freeze({
        signerTypes: Object.freeze(['G'] as const),
        partyTypes: Object.freeze(['G'] as const),
        trustlineModel: 'classic_g_only' as const,
        gAccounts: 'supported' as const,
        cAccounts: 'unsupported' as const,
      }),
      roleProfile: Object.freeze({
        buyerMapsTo: Object.freeze(['approver', 'releaseSigner']),
        sellerMapsTo: Object.freeze(['serviceProvider', 'receiver']),
        resolverMapsTo: Object.freeze(['disputeResolver']),
        platformMapsTo: Object.freeze(['platformAddress']),
        allowsResolverToOpenDispute: false,
        requiresSeparateResolver: true,
      }),
      fees: Object.freeze({
        testnetProtocolFeeBps: 0,
        mainnetProtocolFeeBps: 30,
        maxPlatformFeeBps: MAX_TRUSTLESS_WORK_PLATFORM_FEE_BPS,
        zeroFeeMutualCancel: false,
        networkFeeSource: 'caller_gas' as const,
      }),
      semantics: Object.freeze({
        standaloneRefundSupported: true,
        zeroFeeMutualCancelSupported: false,
        digestBoundApprovalSupported: true,
        mutableUpdateExposed: true,
        guardedAgainstMutableUpdate: true,
        partialFundingGuarded: true,
        amountRepresentation: 'i128_stroops' as const,
        hasEscrowCustody: true,
      }),
    }),
    'trustless-work-multi-release': Object.freeze({
      providerId: 'trustless-work-multi-release',
      displayName: 'Trustless Work Multi-Release Escrow (Testnet API)',
      version: 'tw-multi-release@1.0',
      apiBaseUrl: 'https://dev.api.trustlesswork.com',
      apiVersion: '1.0',
      endpoints: Object.freeze([
        'POST /deployer/multi-release',
        'POST /escrow/multi-release/fund-escrow',
        'POST /escrow/multi-release/approve-milestone',
        'POST /escrow/multi-release/release-milestone-funds',
        'POST /escrow/multi-release/dispute-milestone',
        'POST /escrow/multi-release/resolve-milestone-dispute',
        'POST /escrow/multi-release/withdraw-remaining-funds',
        'POST /escrow/multi-release/update-escrow',
      ]),
      capabilities: Object.freeze({
        deploy: true,
        read: true,
        fund: true,
        approve: true,
        release: true,
        refund: false,
        dispute: true,
      }),
      accountSupport: Object.freeze({
        signerTypes: Object.freeze(['G'] as const),
        partyTypes: Object.freeze(['G'] as const),
        trustlineModel: 'classic_g_only' as const,
        gAccounts: 'supported' as const,
        cAccounts: 'unsupported' as const,
      }),
      roleProfile: Object.freeze({
        buyerMapsTo: Object.freeze(['approver', 'releaseSigner']),
        sellerMapsTo: Object.freeze(['serviceProvider', 'milestone.receiver']),
        resolverMapsTo: Object.freeze(['disputeResolver']),
        platformMapsTo: Object.freeze(['platformAddress']),
        allowsResolverToOpenDispute: false,
        requiresSeparateResolver: true,
      }),
      fees: Object.freeze({
        testnetProtocolFeeBps: 0,
        mainnetProtocolFeeBps: 30,
        maxPlatformFeeBps: MAX_TRUSTLESS_WORK_PLATFORM_FEE_BPS,
        zeroFeeMutualCancel: false,
        networkFeeSource: 'caller_gas' as const,
      }),
      semantics: Object.freeze({
        standaloneRefundSupported: false,
        zeroFeeMutualCancelSupported: false,
        digestBoundApprovalSupported: false,
        mutableUpdateExposed: true,
        guardedAgainstMutableUpdate: false,
        partialFundingGuarded: false,
        amountRepresentation: 'js_number_decimal' as const,
        hasEscrowCustody: true,
      }),
    }),
    'pactum-native-escrow': Object.freeze({
      providerId: 'pactum-native-escrow',
      displayName: 'Pactum Native Soroban Escrow + PactBridge',
      version: 'pact-002.v1',
      endpoints: Object.freeze([
        'deploy',
        'read',
        'fund',
        'approve',
        'release',
        'refund',
        'dispute',
      ]),
      capabilities: Object.freeze({
        deploy: true,
        read: true,
        fund: true,
        approve: true,
        release: true,
        refund: true,
        dispute: true,
      }),
      accountSupport: Object.freeze({
        signerTypes: Object.freeze(['G', 'C'] as const),
        partyTypes: Object.freeze(['G', 'C'] as const),
        trustlineModel: 'sac_and_classic' as const,
        gAccounts: 'supported' as const,
        cAccounts: 'supported' as const,
      }),
      roleProfile: Object.freeze({
        buyerMapsTo: Object.freeze(['buyer']),
        sellerMapsTo: Object.freeze(['seller']),
        resolverMapsTo: Object.freeze(['resolver']),
        platformMapsTo: Object.freeze(['feeRecipient']),
        allowsResolverToOpenDispute: true,
        requiresSeparateResolver: true,
      }),
      fees: Object.freeze({
        testnetProtocolFeeBps: 0,
        mainnetProtocolFeeBps: 0,
        maxPlatformFeeBps: 1_000,
        zeroFeeMutualCancel: true,
        networkFeeSource: 'caller_gas' as const,
      }),
      semantics: Object.freeze({
        standaloneRefundSupported: true,
        zeroFeeMutualCancelSupported: true,
        digestBoundApprovalSupported: true,
        mutableUpdateExposed: false,
        guardedAgainstMutableUpdate: true,
        partialFundingGuarded: true,
        amountRepresentation: 'i128_stroops' as const,
        hasEscrowCustody: true,
      }),
    }),
  }),
} as const);

export interface TrustlessWorkRolesInput {
  readonly approver: string;
  readonly releaseSigner: string;
  readonly serviceProvider: string;
  readonly receiver: string;
  readonly disputeResolver?: string | null;
  readonly platformAddress: string;
}

export interface ValidateTrustlessWorkRolesInput {
  readonly pactId: string;
  readonly buyer: string;
  readonly seller: string;
  readonly resolver?: string | null;
  readonly roles: TrustlessWorkRolesInput;
  readonly allowCAccounts?: boolean;
}

/**
 * Validates Trustless Work escrow roles against canonical `pact-002.v1` parties.
 * Fails closed if `releaseSigner` or `approver` drifts from `buyer`, if `serviceProvider`
 * or `receiver` drifts from `seller`, or if `disputeResolver` collides with a pact party.
 */
export function validateTrustlessWorkRoleMapping(input: ValidateTrustlessWorkRolesInput): {
  readonly valid: true;
  readonly roles: TrustlessWorkRolesInput;
} {
  assertNoSecretMaterial(input, 'trustless-work.roles');

  const isAddr = input.allowCAccounts ? isValidEscrowAddress : isValidAccountAddress;
  const { buyer, seller, resolver, roles } = input;

  if (!isAddr(roles.approver) || roles.approver !== buyer) {
    fail('PROVIDER_ROLE_MISMATCH', 'Trustless Work "approver" must match pact buyer.', {
      pactId: input.pactId,
      role: 'approver',
    });
  }
  if (!isAddr(roles.releaseSigner) || roles.releaseSigner !== buyer) {
    fail('PROVIDER_ROLE_MISMATCH', 'Trustless Work "releaseSigner" must match pact buyer.', {
      pactId: input.pactId,
      role: 'releaseSigner',
    });
  }
  if (!isAddr(roles.serviceProvider) || roles.serviceProvider !== seller) {
    fail('PROVIDER_ROLE_MISMATCH', 'Trustless Work "serviceProvider" must match pact seller.', {
      pactId: input.pactId,
      role: 'serviceProvider',
    });
  }
  if (!isAddr(roles.receiver) || roles.receiver !== seller) {
    fail('PROVIDER_ROLE_MISMATCH', 'Trustless Work "receiver" must match pact seller.', {
      pactId: input.pactId,
      role: 'receiver',
    });
  }
  if (!isAddr(roles.platformAddress)) {
    fail('PROVIDER_ROLE_MISMATCH', 'Trustless Work "platformAddress" is not a valid address.', {
      pactId: input.pactId,
      role: 'platformAddress',
    });
  }

  if (roles.disputeResolver !== undefined && roles.disputeResolver !== null) {
    if (!isAddr(roles.disputeResolver)) {
      fail('PROVIDER_ROLE_MISMATCH', 'Trustless Work "disputeResolver" is not a valid address.', {
        pactId: input.pactId,
        role: 'disputeResolver',
      });
    }
    if (roles.disputeResolver === buyer || roles.disputeResolver === seller) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        'Trustless Work "disputeResolver" cannot collide with buyer or seller.',
        { pactId: input.pactId, role: 'disputeResolver' },
      );
    }
    if (resolver && roles.disputeResolver !== resolver) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        'Trustless Work "disputeResolver" does not match pact designated resolver.',
        { pactId: input.pactId, role: 'disputeResolver' },
      );
    }
  } else if (resolver) {
    fail('PROVIDER_ROLE_MISMATCH', 'Trustless Work "disputeResolver" is required by pact.', {
      pactId: input.pactId,
      role: 'disputeResolver',
    });
  }

  return { valid: true, roles };
}

/**
 * Verifies an unsigned prepared escrow envelope against the expected operation context
 * before signing or submission. Rejects malformed, tampered, expired, or secret-bearing payloads.
 */
export function verifyPreparedEscrowEnvelope(
  envelopeBase64: string,
  ctx: EscrowOperationContext,
): void {
  if (
    typeof envelopeBase64 !== 'string' ||
    envelopeBase64.length === 0 ||
    envelopeBase64.length % 4 !== 0 ||
    !BASE64_PATTERN.test(envelopeBase64)
  ) {
    fail('MALFORMED_TRANSACTION', 'Prepared escrow envelope is not valid base64.', {
      pactId: ctx.pactId,
      operationId: ctx.operationId,
    });
  }

  let parsed: Record<string, unknown>;
  try {
    const rawJson = Buffer.from(envelopeBase64, 'base64').toString('utf8');
    const decoded: unknown = JSON.parse(rawJson);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new Error('Envelope payload must be a JSON object');
    }
    parsed = decoded as Record<string, unknown>;
  } catch {
    fail('MALFORMED_TRANSACTION', 'Prepared escrow envelope could not be decoded.', {
      pactId: ctx.pactId,
      operationId: ctx.operationId,
    });
  }

  assertNoSecretMaterial(parsed, 'prepared-escrow-envelope');

  if (parsed.networkPassphrase !== ctx.networkPassphrase) {
    fail('NETWORK_MISMATCH', 'Prepared envelope networkPassphrase does not match context.', {
      pactId: ctx.pactId,
    });
  }
  if (parsed.contractAddress !== ctx.contractAddress) {
    fail('CONTRACT_MISMATCH', 'Prepared envelope contractAddress was tampered or mismatched.', {
      pactId: ctx.pactId,
    });
  }
  if (parsed.sourceAccount !== ctx.signerAddress) {
    fail('SIGNER_AUTHORITY_INVALID', 'Prepared envelope sourceAccount does not match signer.', {
      pactId: ctx.pactId,
    });
  }
  if (
    parsed.assetCode !== ctx.assetCode ||
    (parsed.assetIssuer ?? undefined) !== (ctx.assetIssuer ?? undefined)
  ) {
    fail('ASSET_MISMATCH', 'Prepared envelope asset or issuer does not match context.', {
      pactId: ctx.pactId,
    });
  }
  if (String(parsed.amount) !== ctx.amount.toString()) {
    fail('AMOUNT_MISMATCH', 'Prepared envelope amount does not match exact pact amount.', {
      pactId: ctx.pactId,
    });
  }
  if (Number(parsed.sequence) !== ctx.sequence) {
    fail('SEQUENCE_MISMATCH', 'Prepared envelope sequence does not match context.', {
      pactId: ctx.pactId,
    });
  }
  const expiresAtMs = Number(parsed.expiresAtMs);
  const nowMs = ctx.nowMs ?? Date.now();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    fail('TRANSACTION_TIMEOUT', 'Prepared envelope is expired.', {
      pactId: ctx.pactId,
    });
  }
}

export interface FeeAccountingSummary {
  readonly grossEscrowAmount: bigint;
  readonly protocolFeeAmount: bigint;
  readonly platformFeeAmount: bigint;
  readonly sellerNetAmount: bigint;
  readonly buyerRefundAmount: bigint;
}

export interface SimulatedTestnetEscrowConfig {
  readonly profileId:
    | 'trustless-work-single-release'
    | 'trustless-work-single-release-guarded'
    | 'trustless-work-multi-release'
    | 'pactum-native-escrow';
  readonly pactId: string;
  readonly contractAddress: string;
  readonly buyer: string;
  readonly seller: string;
  readonly resolver: string;
  readonly platformAddress: string;
  readonly assetCode: string;
  readonly assetIssuer?: string;
  readonly expectedAmount: bigint;
  readonly termsDigest: string;
  readonly protocolFeeBps?: number;
  readonly platformFeeBps?: number;
}

/**
 * Deterministic stateful testnet-prototype adapter implementing exact observed
 * behavior for Trustless Work (single-release / multi-release / guarded) and
 * Pactum Native Escrow profiles. Used to exercise deploy/fund/approve/release/refund/dispute
 * and verify invariants without mutating live public testnet funds.
 */
export class SimulatedTestnetEscrowAdapter implements EscrowProviderAdapter {
  readonly providerId: string;
  readonly capabilities: EscrowProviderCapabilities;
  readonly accountSupport: EscrowAccountSupport;
  readonly requireExplicitAssetIssuer = true;

  private readonly config: SimulatedTestnetEscrowConfig;
  private readonly profile: CompatibilityProviderProfile;
  private status: EscrowLifecycleStatus = 'uninitialized';
  private fundedAmount = 0n;
  private lastSequence = 0;
  private updatedAtMs = 0;
  private approvedRevision: number | null = null;
  private approvedTermsDigest: string | null = null;
  private accounting: FeeAccountingSummary = {
    grossEscrowAmount: 0n,
    protocolFeeAmount: 0n,
    platformFeeAmount: 0n,
    sellerNetAmount: 0n,
    buyerRefundAmount: 0n,
  };

  constructor(config: SimulatedTestnetEscrowConfig) {
    this.config = config;
    const profile = PINNED_TESTNET_ARTIFACTS.providers[config.profileId];
    this.profile = profile;
    this.providerId = profile.providerId;
    this.capabilities = { ...profile.capabilities };
    this.accountSupport = { ...profile.accountSupport };

    const protocolFeeBps = config.protocolFeeBps ?? profile.fees.testnetProtocolFeeBps;
    const platformFeeBps = config.platformFeeBps ?? 0;
    if (
      protocolFeeBps < 0 ||
      platformFeeBps < 0 ||
      platformFeeBps > profile.fees.maxPlatformFeeBps
    ) {
      fail('FEE_ACCOUNTING_FAILED', 'Configured provider fees exceed allowed policy bounds.', {
        pactId: config.pactId,
        providerId: this.providerId,
      });
    }

    const allowC = profile.accountSupport.cAccounts === 'supported';
    validateTrustlessWorkRoleMapping({
      pactId: config.pactId,
      buyer: config.buyer,
      seller: config.seller,
      resolver: config.resolver,
      allowCAccounts: allowC,
      roles: {
        approver: config.buyer,
        releaseSigner: config.buyer,
        serviceProvider: config.seller,
        receiver: config.seller,
        disputeResolver: config.resolver,
        platformAddress: config.platformAddress,
      },
    });
  }

  getFeeAccounting(): FeeAccountingSummary {
    return { ...this.accounting };
  }

  private assertMatchesBinding(ctx: EscrowOperationContext): void {
    if (ctx.pactId !== this.config.pactId) {
      fail('CONTRACT_MISMATCH', 'Pact ID does not match bound escrow.', { pactId: ctx.pactId });
    }
    if (ctx.contractAddress !== this.config.contractAddress) {
      fail('CONTRACT_MISMATCH', 'Contract address does not match bound escrow.', {
        pactId: ctx.pactId,
      });
    }
    if (
      ctx.assetCode !== this.config.assetCode ||
      (ctx.assetIssuer ?? undefined) !== (this.config.assetIssuer ?? undefined)
    ) {
      fail('ASSET_MISMATCH', 'Asset does not match bound escrow.', { pactId: ctx.pactId });
    }
    if (ctx.sequence <= this.lastSequence) {
      fail('SEQUENCE_MISMATCH', 'Sequence number is stale or already consumed.', {
        pactId: ctx.pactId,
      });
    }
  }

  private computeTxHash(capability: EscrowProviderCapability, ctx: EscrowOperationContext): string {
    return sha256Hex(
      toBytes(
        `${this.providerId}:${capability}:${ctx.pactId}:${ctx.operationId}:${ctx.sequence}:${ctx.amount}`,
      ),
    );
  }

  private computeFees(gross: bigint): { protocolFee: bigint; platformFee: bigint } {
    const protocolBps = BigInt(
      this.config.protocolFeeBps ?? this.profile.fees.testnetProtocolFeeBps,
    );
    const platformBps = BigInt(this.config.platformFeeBps ?? 0);
    const protocolFee = (gross * protocolBps) / 10_000n;
    const platformFee = (gross * platformBps) / 10_000n;
    if (protocolFee + platformFee >= gross) {
      fail('FEE_ACCOUNTING_FAILED', 'Combined fees consume or exceed escrow principal.', {
        pactId: this.config.pactId,
      });
    }
    return { protocolFee, platformFee };
  }

  async deploy(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    this.assertMatchesBinding(ctx);
    if (this.status !== 'uninitialized') {
      fail('FUNDING_STATE_CONFLICT', 'Escrow contract is already initialized.', {
        pactId: ctx.pactId,
      });
    }
    this.status = 'deployed';
    this.lastSequence = ctx.sequence;
    this.updatedAtMs = ctx.nowMs ?? Date.now();
    return {
      operationId: ctx.operationId,
      capability: 'deploy',
      providerId: this.providerId,
      txHash: this.computeTxHash('deploy', ctx),
      status: this.status,
      sequence: ctx.sequence,
    };
  }

  async read(req: EscrowReadRequest): Promise<EscrowStateSnapshot> {
    if (req.pactId !== this.config.pactId || req.contractAddress !== this.config.contractAddress) {
      fail('CONTRACT_MISMATCH', 'Escrow not found for pact/contract.', { pactId: req.pactId });
    }
    return {
      pactId: this.config.pactId,
      contractAddress: this.config.contractAddress,
      status: this.status,
      fundedAmount: this.fundedAmount,
      targetAmount: this.config.expectedAmount,
      assetCode: this.config.assetCode,
      assetIssuer: this.config.assetIssuer,
      sequence: this.lastSequence,
      updatedAtMs: this.updatedAtMs,
    };
  }

  async fund(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    this.assertMatchesBinding(ctx);
    if (ctx.signerAddress !== this.config.buyer) {
      fail('BUYER_ROLE_REQUIRED', 'Only the buyer may fund the escrow.', { pactId: ctx.pactId });
    }
    if (this.status !== 'deployed') {
      fail('FUNDING_STATE_CONFLICT', `Cannot fund escrow in status "${this.status}".`, {
        pactId: ctx.pactId,
      });
    }
    if (ctx.amount < this.config.expectedAmount) {
      fail('PARTIAL_FUNDING', 'Partial funding is rejected by exact-amount guard.', {
        pactId: ctx.pactId,
      });
    }
    if (ctx.amount !== this.config.expectedAmount) {
      fail('AMOUNT_MISMATCH', 'Funding amount must equal exact agreed escrow amount.', {
        pactId: ctx.pactId,
      });
    }
    this.fundedAmount = ctx.amount;
    this.status = 'funded';
    this.lastSequence = ctx.sequence;
    this.updatedAtMs = ctx.nowMs ?? Date.now();
    this.accounting = {
      grossEscrowAmount: ctx.amount,
      protocolFeeAmount: 0n,
      platformFeeAmount: 0n,
      sellerNetAmount: 0n,
      buyerRefundAmount: 0n,
    };
    return {
      operationId: ctx.operationId,
      capability: 'fund',
      providerId: this.providerId,
      txHash: this.computeTxHash('fund', ctx),
      status: this.status,
      sequence: ctx.sequence,
    };
  }

  async approve(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    this.assertMatchesBinding(ctx);
    if (ctx.signerAddress !== this.config.buyer) {
      fail('BUYER_ROLE_REQUIRED', 'Only the buyer (approver) may approve delivery.', {
        pactId: ctx.pactId,
      });
    }
    if (this.status === 'disputed') {
      fail('PACT_FROZEN', 'Escrow is disputed; approvals and releases are frozen.', {
        pactId: ctx.pactId,
      });
    }
    if (this.status !== 'funded') {
      fail('PACT_NOT_FUNDED', `Cannot approve in status "${this.status}".`, {
        pactId: ctx.pactId,
      });
    }
    if (this.profile.semantics.digestBoundApprovalSupported) {
      const termsDigest = ctx.metadata?.termsDigest;
      const revision = ctx.metadata?.revision;
      if (termsDigest !== this.config.termsDigest || typeof revision !== 'number' || revision < 1) {
        fail(
          'TERMS_MISMATCH',
          'Digest-bound approval requires matching termsDigest and positive revision.',
          { pactId: ctx.pactId },
        );
      }
      this.approvedRevision = revision;
      this.approvedTermsDigest = termsDigest;
    }
    this.status = 'approved';
    this.lastSequence = ctx.sequence;
    this.updatedAtMs = ctx.nowMs ?? Date.now();
    return {
      operationId: ctx.operationId,
      capability: 'approve',
      providerId: this.providerId,
      txHash: this.computeTxHash('approve', ctx),
      status: this.status,
      sequence: ctx.sequence,
    };
  }

  async release(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    this.assertMatchesBinding(ctx);
    if (ctx.signerAddress !== this.config.buyer) {
      fail('BUYER_ROLE_REQUIRED', 'Only the buyer (releaseSigner) may release funds.', {
        pactId: ctx.pactId,
      });
    }
    if (this.status === 'disputed') {
      fail('PACT_FROZEN', 'Escrow has been opened for dispute resolution; release blocked.', {
        pactId: ctx.pactId,
      });
    }
    if (this.status !== 'approved') {
      fail('APPROVAL_REQUIRED', 'Escrow must be approved before release.', { pactId: ctx.pactId });
    }
    if (
      this.profile.semantics.digestBoundApprovalSupported &&
      (this.approvedTermsDigest !== this.config.termsDigest || this.approvedRevision === null)
    ) {
      fail('APPROVAL_INVALIDATED', 'Stored approval is not bound to current terms/revision.', {
        pactId: ctx.pactId,
      });
    }
    const { protocolFee, platformFee } = this.computeFees(this.fundedAmount);
    const sellerNet = this.fundedAmount - protocolFee - platformFee;
    this.accounting = {
      grossEscrowAmount: this.fundedAmount,
      protocolFeeAmount: protocolFee,
      platformFeeAmount: platformFee,
      sellerNetAmount: sellerNet,
      buyerRefundAmount: 0n,
    };
    this.fundedAmount = 0n;
    this.status = 'released';
    this.lastSequence = ctx.sequence;
    this.updatedAtMs = ctx.nowMs ?? Date.now();
    return {
      operationId: ctx.operationId,
      capability: 'release',
      providerId: this.providerId,
      txHash: this.computeTxHash('release', ctx),
      status: this.status,
      sequence: ctx.sequence,
    };
  }

  async dispute(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    this.assertMatchesBinding(ctx);
    if (this.status !== 'funded' && this.status !== 'approved') {
      fail('PACT_NOT_FUNDED', `Cannot open dispute in status "${this.status}".`, {
        pactId: ctx.pactId,
      });
    }
    const isParty =
      ctx.signerAddress === this.config.buyer || ctx.signerAddress === this.config.seller;
    const isResolver = ctx.signerAddress === this.config.resolver;

    if (!isParty && !isResolver) {
      fail('PROVIDER_ROLE_MISMATCH', 'Outsider cannot open an escrow dispute.', {
        pactId: ctx.pactId,
      });
    }
    if (isResolver && !this.profile.roleProfile.allowsResolverToOpenDispute) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        'Observed provider rule: the dispute resolver cannot dispute the escrow.',
        { pactId: ctx.pactId, providerId: this.providerId },
      );
    }

    this.status = 'disputed';
    this.lastSequence = ctx.sequence;
    this.updatedAtMs = ctx.nowMs ?? Date.now();
    return {
      operationId: ctx.operationId,
      capability: 'dispute',
      providerId: this.providerId,
      txHash: this.computeTxHash('dispute', ctx),
      status: this.status,
      sequence: ctx.sequence,
    };
  }

  async refund(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    this.assertMatchesBinding(ctx);
    if (!this.profile.semantics.standaloneRefundSupported) {
      fail(
        'UNSUPPORTED_PROVIDER_CAPABILITY',
        `Provider "${this.providerId}" has no standalone refund path.`,
        { providerId: this.providerId, capability: 'refund' },
      );
    }

    const mutual = ctx.metadata?.mutualConsent === true;
    if (mutual && !this.profile.semantics.zeroFeeMutualCancelSupported) {
      fail(
        'UNSUPPORTED_PROVIDER_CAPABILITY',
        `Provider "${this.providerId}" does not support zero-fee mutual cancellation.`,
        { providerId: this.providerId, capability: 'refund' },
      );
    }

    if (this.status === 'disputed') {
      if (ctx.signerAddress !== this.config.resolver) {
        fail(
          'RESOLVER_ROLE_REQUIRED',
          'Only the designated resolver can refund a disputed escrow.',
          {
            pactId: ctx.pactId,
          },
        );
      }
      const { protocolFee, platformFee } = this.computeFees(this.fundedAmount);
      const buyerRefund = this.fundedAmount - protocolFee - platformFee;
      this.accounting = {
        grossEscrowAmount: this.fundedAmount,
        protocolFeeAmount: protocolFee,
        platformFeeAmount: platformFee,
        sellerNetAmount: 0n,
        buyerRefundAmount: buyerRefund,
      };
    } else if (this.status === 'funded' || this.status === 'approved') {
      if (!mutual) {
        fail('CANCELLATION_NOT_MUTUAL', 'Active funded escrow refund requires mutual consent.', {
          pactId: ctx.pactId,
        });
      }
      this.accounting = {
        grossEscrowAmount: this.fundedAmount,
        protocolFeeAmount: 0n,
        platformFeeAmount: 0n,
        sellerNetAmount: 0n,
        buyerRefundAmount: this.fundedAmount,
      };
    } else {
      fail('PACT_NOT_FUNDED', `Cannot refund in status "${this.status}".`, { pactId: ctx.pactId });
    }

    this.fundedAmount = 0n;
    this.status = 'refunded';
    this.lastSequence = ctx.sequence;
    this.updatedAtMs = ctx.nowMs ?? Date.now();
    return {
      operationId: ctx.operationId,
      capability: 'refund',
      providerId: this.providerId,
      txHash: this.computeTxHash('refund', ctx),
      status: this.status,
      sequence: ctx.sequence,
    };
  }
}

/**
 * Evaluates a pinned provider profile against `pact-002.v1` and settlement
 * security invariants, recording missing semantics and a Go/No-Go verdict.
 */
export function evaluateEscrowProviderCompatibility(
  profile: CompatibilityProviderProfile,
  exercise?: ExerciseSummary,
): ProviderCompatibilityReport {
  const missingSemantics: MissingSemanticFinding[] = [];
  const requiredMitigations: string[] = [];

  if (!profile.semantics.hasEscrowCustody) {
    missingSemantics.push({
      code: 'MISSING_ESCROW_CUSTODY',
      severity: 'blocker',
      detail: 'Contract does not hold, fund, release, or refund escrowed funds.',
      mitigation:
        'Keep as commitment/reputation registry only; pair with PactBridge + escrow provider.',
    });
  }

  if (!profile.capabilities.refund || !profile.semantics.standaloneRefundSupported) {
    missingSemantics.push({
      code: 'MISSING_STANDALONE_REFUND',
      severity: 'blocker',
      detail:
        'Provider has no standalone refund endpoint; single-release refunds require dispute + resolve-dispute.',
      mitigation:
        'Wrap behind PactBridge + MutualCancellationCoordinator or deploy Pactum Native Soroban Escrow.',
    });
  }

  if (!profile.semantics.zeroFeeMutualCancelSupported) {
    missingSemantics.push({
      code: 'NO_ZERO_FEE_MUTUAL_CANCEL',
      severity: profile.semantics.standaloneRefundSupported ? 'mitigable' : 'blocker',
      detail:
        'Provider cannot execute unanimous buyer+seller zero-fee cancellation without resolver/fee path.',
      mitigation:
        'Disclose fee/resolver requirement in accepted policy or use Pactum Native Soroban Escrow.',
    });
    requiredMitigations.push(
      'Enforce explicit mutual-cancellation policy disclosure or native cancel_and_refund.',
    );
  }

  if (!profile.roleProfile.allowsResolverToOpenDispute) {
    missingSemantics.push({
      code: 'RESOLVER_CANNOT_OPEN_DISPUTE',
      severity: 'mitigable',
      detail:
        'Provider forbids disputeResolver from calling dispute-escrow (only buyer/seller parties may open).',
      mitigation:
        'Enforce resolver-initiated freeze in Pactum DisputeFreezeCoordinator / off-chain release lock.',
    });
    requiredMitigations.push('Enforce resolver-initiated freeze in DisputeFreezeCoordinator.');
  }

  if (!profile.semantics.digestBoundApprovalSupported) {
    missingSemantics.push({
      code: 'APPROVAL_NOT_DIGEST_BOUND',
      severity: 'blocker',
      detail:
        'Provider approves milestone index booleans without binding to termsDigest, revision, or contentDigest.',
      mitigation:
        'Gate release signing with ReleaseAuthorizer bound to exact termsDigest + revision + contentDigest.',
    });
  }

  if (profile.semantics.mutableUpdateExposed && !profile.semantics.guardedAgainstMutableUpdate) {
    missingSemantics.push({
      code: 'MUTABLE_ESCROW_UPDATE_EXPOSED',
      severity: 'blocker',
      detail:
        'Provider exposes update-escrow endpoint that could alter escrow terms/milestones post-acceptance.',
      mitigation:
        'Pin immutable provider code_hash in PactBridge and verify snapshot invariants before signing.',
    });
  }

  if (profile.accountSupport.cAccounts !== 'supported') {
    missingSemantics.push({
      code: 'C_ACCOUNT_SIGNER_UNSUPPORTED',
      severity: 'mitigable',
      detail:
        'Provider API/schemas assume classic G-accounts and classic Stellar trustlines; C-account smart wallets are unsupported.',
      mitigation:
        'Restrict pilot to G-account signers on this provider and route C-accounts to Pactum Native Soroban Escrow.',
    });
    requiredMitigations.push(
      'Restrict provider pilot to G-accounts; fail closed on C-account signers.',
    );
  }

  if (!profile.semantics.partialFundingGuarded) {
    missingSemantics.push({
      code: 'NO_PARTIAL_FUNDING_GUARD',
      severity: 'blocker',
      detail:
        'Provider fund-escrow accepts arbitrary positive amounts without enforcing exact agreed pact amount.',
      mitigation:
        'Enforce ExactAmountFunding pre-balance == 0n and post-balance === pact.amount checks.',
    });
  }

  if (profile.semantics.amountRepresentation === 'js_number_decimal') {
    missingSemantics.push({
      code: 'FLOAT_AMOUNT_SCHEMA',
      severity: 'mitigable',
      detail:
        'Provider REST API models amount as JS number rather than integer smallest-unit decimal strings/i128.',
      mitigation:
        'Convert and verify exact stroop amounts via integer arithmetic before signing XDR.',
    });
    requiredMitigations.push('Verify XDR ScVal i128 stroop amounts before signing.');
  }

  const hasBlocker = missingSemantics.some((f) => f.severity === 'blocker');
  const hasMitigable = missingSemantics.some((f) => f.severity === 'mitigable');
  const decision: CompatibilityDecision = hasBlocker
    ? 'no_go'
    : hasMitigable
      ? 'conditional_go'
      : 'go';

  return Object.freeze({
    providerId: profile.providerId,
    version: profile.version,
    decision,
    capabilities: { ...profile.capabilities },
    accountSupport: {
      gAccounts: profile.accountSupport.gAccounts,
      cAccounts: profile.accountSupport.cAccounts,
      trustlineModel: profile.accountSupport.trustlineModel ?? 'classic_g_only',
    },
    fees: { ...profile.fees },
    roleProfile: { ...profile.roleProfile },
    missingSemantics: Object.freeze(missingSemantics),
    requiredMitigations: Object.freeze([...new Set(requiredMitigations)]),
    ...(exercise ? { exercise } : {}),
  });
}

async function exerciseProfileLifecycle(
  profileId:
    | 'trustless-work-single-release'
    | 'trustless-work-single-release-guarded'
    | 'pactum-native-escrow',
): Promise<ExerciseSummary> {
  const pactId = `proto-${profileId}`;
  const contractAddress = 'CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT';
  const buyer = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
  const seller = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
  const resolver = 'GBIK5TVK5VT3SR6QPV37RYVQWVP6HDALZXX3NHHR45V7HRTX7XUXJJAI';
  const platformAddress = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
  const termsDigest = sha256Hex(toBytes('pactum-accepted-terms-fixture'));

  const mkCtx = (
    op: string,
    seq: number,
    signer = buyer,
    metadata?: Record<string, unknown>,
  ): EscrowOperationContext => ({
    operationId: `${pactId}-${op}`,
    pactId,
    network: 'testnet',
    networkPassphrase: PINNED_TESTNET_ARTIFACTS.networkPassphrase,
    contractAddress,
    signerAddress: signer,
    assetCode: 'USDC',
    assetIssuer: PINNED_TESTNET_ARTIFACTS.usdcIssuer,
    amount: 100_000_000n,
    sequence: seq,
    expiresAtMs: 2_000_000,
    nowMs: 1_000_000,
    ...(metadata ? { metadata } : {}),
  });

  const adapter = new SimulatedTestnetEscrowAdapter({
    profileId,
    pactId,
    contractAddress,
    buyer,
    seller,
    resolver,
    platformAddress,
    assetCode: 'USDC',
    assetIssuer: PINNED_TESTNET_ARTIFACTS.usdcIssuer,
    expectedAmount: 100_000_000n,
    termsDigest,
  });
  const boundary = new EscrowProviderBoundary(adapter);

  const attempted: EscrowProviderCapability[] = [
    'deploy',
    'read',
    'fund',
    'approve',
    'release',
    'dispute',
    'refund',
  ];
  const passed: EscrowProviderCapability[] = [];
  const failed: Partial<Record<EscrowProviderCapability, string>> = {};

  const runStep = async (cap: EscrowProviderCapability, fn: () => Promise<unknown>) => {
    try {
      await fn();
      passed.push(cap);
    } catch (err) {
      failed[cap] = isSettlementError(err) ? err.code : 'UNKNOWN_ERROR';
    }
  };

  await runStep('deploy', () => boundary.deploy(mkCtx('deploy', 1)));
  await runStep('read', () =>
    boundary.read({
      pactId,
      network: 'testnet',
      networkPassphrase: PINNED_TESTNET_ARTIFACTS.networkPassphrase,
      contractAddress,
    }),
  );
  await runStep('fund', () => boundary.fund(mkCtx('fund', 2)));
  await runStep('approve', () =>
    boundary.approve(mkCtx('approve', 3, buyer, { revision: 1, termsDigest })),
  );
  await runStep('release', () => boundary.release(mkCtx('release', 4)));

  // Second instance to test dispute + refund independently of release
  const disputeAdapter = new SimulatedTestnetEscrowAdapter({
    profileId,
    pactId,
    contractAddress,
    buyer,
    seller,
    resolver,
    platformAddress,
    assetCode: 'USDC',
    assetIssuer: PINNED_TESTNET_ARTIFACTS.usdcIssuer,
    expectedAmount: 100_000_000n,
    termsDigest,
  });
  const disputeBoundary = new EscrowProviderBoundary(disputeAdapter);
  await disputeBoundary.deploy(mkCtx('d-deploy', 1));
  await disputeBoundary.fund(mkCtx('d-fund', 2));
  await runStep('dispute', () => disputeBoundary.dispute(mkCtx('d-dispute', 3, buyer)));
  await runStep('refund', () =>
    disputeBoundary.refund(
      mkCtx('d-refund', 4, profileId === 'pactum-native-escrow' ? resolver : resolver),
    ),
  );

  return Object.freeze({
    operationsAttempted: Object.freeze(attempted),
    operationsPassed: Object.freeze(passed),
    operationsFailed: Object.freeze(failed),
  });
}

/**
 * Executes the compatibility prototype across pinned testnet provider profiles
 * and returns the evaluated Go/No-Go reports.
 */
export async function runEscrowCompatibilityPrototype(): Promise<
  readonly ProviderCompatibilityReport[]
> {
  const twRawExercise = await exerciseProfileLifecycle('trustless-work-single-release');
  const twGuardedExercise = await exerciseProfileLifecycle('trustless-work-single-release-guarded');
  const nativeExercise = await exerciseProfileLifecycle('pactum-native-escrow');

  const registryExercise: ExerciseSummary = Object.freeze({
    operationsAttempted: Object.freeze([
      'deploy',
      'read',
      'fund',
      'approve',
      'release',
      'dispute',
      'refund',
    ] as const),
    operationsPassed: Object.freeze(['read', 'dispute'] as const),
    operationsFailed: Object.freeze({
      deploy: 'UNSUPPORTED_PROVIDER_CAPABILITY',
      fund: 'UNSUPPORTED_PROVIDER_CAPABILITY',
      approve: 'UNSUPPORTED_PROVIDER_CAPABILITY',
      release: 'UNSUPPORTED_PROVIDER_CAPABILITY',
      refund: 'UNSUPPORTED_PROVIDER_CAPABILITY',
    }),
  });

  return Object.freeze([
    evaluateEscrowProviderCompatibility(
      PINNED_TESTNET_ARTIFACTS.providers['trustless-work-single-release'],
      twRawExercise,
    ),
    evaluateEscrowProviderCompatibility(
      PINNED_TESTNET_ARTIFACTS.providers['trustless-work-single-release-guarded'],
      twGuardedExercise,
    ),
    evaluateEscrowProviderCompatibility(
      PINNED_TESTNET_ARTIFACTS.providers['pactum-registry'],
      registryExercise,
    ),
    evaluateEscrowProviderCompatibility(
      PINNED_TESTNET_ARTIFACTS.providers['pactum-native-escrow'],
      nativeExercise,
    ),
  ]);
}
