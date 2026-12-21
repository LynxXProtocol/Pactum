import { createHash } from 'node:crypto';
import { SettlementError } from './errors.js';
import {
  assertNoSecretMaterial,
  expectedNetworkPassphrase,
  isValidAccountAddress,
  isValidContractAddress,
} from './strkey.js';
export type EscrowNetwork = 'testnet' | 'mainnet' | 'futurenet';

export type EscrowAccountType = 'G' | 'C';

export interface EscrowAccountSupport {
  readonly signerTypes: readonly EscrowAccountType[];
  readonly partyTypes: readonly EscrowAccountType[];
  readonly trustlineModel?: 'classic_g_only' | 'sac_and_classic';
}

export type EscrowProviderCapability =
  | 'deploy'
  | 'read'
  | 'fund'
  | 'approve'
  | 'release'
  | 'refund'
  | 'dispute';

export type EscrowProviderCapabilities = Record<EscrowProviderCapability, boolean>;

export type EscrowLifecycleStatus =
  | 'uninitialized'
  | 'deployed'
  | 'funding_pending'
  | 'funded'
  | 'approved'
  | 'released'
  | 'refunded'
  | 'disputed';

export interface EscrowOperationContext {
  operationId: string;
  pactId: string;
  network: EscrowNetwork;
  networkPassphrase: string;
  contractAddress: string;
  signerAddress: string;
  assetCode: string;
  assetIssuer?: string;
  amount: bigint;
  sequence: number;
  expiresAtMs: number;
  nowMs?: number;
  metadata?: Record<string, unknown>;
}

export interface EscrowReadRequest {
  pactId: string;
  network: EscrowNetwork;
  networkPassphrase: string;
  contractAddress: string;
}

export interface EscrowStateSnapshot {
  pactId: string;
  contractAddress: string;
  status: EscrowLifecycleStatus;
  fundedAmount: bigint;
  targetAmount: bigint;
  assetCode: string;
  assetIssuer?: string;
  sequence: number;
  updatedAtMs: number;
}

export interface EscrowOperationResult {
  operationId: string;
  capability: EscrowProviderCapability;
  providerId: string;
  txHash: string;
  status: EscrowLifecycleStatus;
  sequence: number;
  replayed?: boolean;
}

export interface EscrowProviderAdapter {
  readonly providerId: string;
  readonly capabilities: EscrowProviderCapabilities;
  readonly accountSupport?: EscrowAccountSupport;
  readonly requireExplicitAssetIssuer?: boolean;
  deploy?(ctx: EscrowOperationContext): Promise<EscrowOperationResult>;
  read?(req: EscrowReadRequest): Promise<EscrowStateSnapshot>;
  fund?(ctx: EscrowOperationContext): Promise<EscrowOperationResult>;
  approve?(ctx: EscrowOperationContext): Promise<EscrowOperationResult>;
  release?(ctx: EscrowOperationContext): Promise<EscrowOperationResult>;
  refund?(ctx: EscrowOperationContext): Promise<EscrowOperationResult>;
  dispute?(ctx: EscrowOperationContext): Promise<EscrowOperationResult>;
}

export interface EscrowReconcileRequest extends EscrowReadRequest {
  readonly expectedStatus?: EscrowLifecycleStatus;
  readonly expectedFundedAmount?: bigint;
  readonly expectedAssetCode?: string;
  readonly expectedAssetIssuer?: string;
}

export interface EscrowReconcileResult {
  readonly recovered: boolean;
  readonly snapshot: EscrowStateSnapshot;
}

function digestContext(capability: EscrowProviderCapability, ctx: EscrowOperationContext): string {
  const payload = JSON.stringify({
    capability,
    operationId: ctx.operationId,
    pactId: ctx.pactId,
    network: ctx.network,
    networkPassphrase: ctx.networkPassphrase,
    contractAddress: ctx.contractAddress,
    signerAddress: ctx.signerAddress,
    assetCode: ctx.assetCode,
    assetIssuer: ctx.assetIssuer ?? null,
    amount: ctx.amount.toString(),
    sequence: ctx.sequence,
    expiresAtMs: ctx.expiresAtMs,
  });
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * Trust-boundary wrapper around an `EscrowProviderAdapter`.
 *
 * Enforces capability checks (explicitly rejecting unsupported operations rather
 * than emulating authority), network/contract/signer/amount/timeout/sequence
 * validation, secret-material rejection, and idempotent replay protection.
 */
export class EscrowProviderBoundary {
  private readonly adapter: EscrowProviderAdapter;
  private readonly seenOperations = new Map<
    string,
    { digest: string; result: EscrowOperationResult }
  >();

  constructor(adapter: EscrowProviderAdapter) {
    this.adapter = adapter;
  }

  get providerId(): string {
    return this.adapter.providerId;
  }

  get capabilities(): EscrowProviderCapabilities {
    return { ...this.adapter.capabilities };
  }

  async read(req: EscrowReadRequest): Promise<EscrowStateSnapshot> {
    this.assertCapability('read');
    this.validateNetwork(req.network, req.networkPassphrase);
    if (!isValidContractAddress(req.contractAddress)) {
      throw new SettlementError('CONTRACT_MISMATCH', 'Invalid escrow contract address', {
        pactId: req.pactId,
      });
    }
    let snapshot: EscrowStateSnapshot;
    try {
      snapshot = await this.adapter.read!(req);
    } catch (err) {
      if (err instanceof SettlementError) throw err;
      throw new SettlementError('PROVIDER_OUTAGE', 'Escrow provider read failed', {
        providerId: this.adapter.providerId,
        pactId: req.pactId,
      });
    }
    if (snapshot.contractAddress !== req.contractAddress || snapshot.pactId !== req.pactId) {
      throw new SettlementError(
        'CONTRADICTORY_PROVIDER_STATE',
        'Provider read snapshot does not match requested pact/contract',
        { pactId: req.pactId, providerId: this.adapter.providerId },
      );
    }
    return snapshot;
  }

  async reconcileAfterOutage(req: EscrowReconcileRequest): Promise<EscrowReconcileResult> {
    const snapshot = await this.read(req);

    if (req.expectedAssetCode && snapshot.assetCode !== req.expectedAssetCode) {
      throw new SettlementError('ASSET_MISMATCH', 'Provider snapshot asset code mismatch', {
        pactId: req.pactId,
        providerId: this.adapter.providerId,
      });
    }
    if (
      req.expectedAssetIssuer !== undefined &&
      (snapshot.assetIssuer ?? undefined) !== req.expectedAssetIssuer
    ) {
      throw new SettlementError('ASSET_MISMATCH', 'Provider snapshot asset issuer mismatch', {
        pactId: req.pactId,
        providerId: this.adapter.providerId,
      });
    }

    if (
      (snapshot.status === 'released' || snapshot.status === 'refunded') &&
      snapshot.fundedAmount !== 0n
    ) {
      throw new SettlementError(
        'CONTRADICTORY_PROVIDER_STATE',
        `Terminal escrow status "${snapshot.status}" has non-zero remaining balance`,
        { pactId: req.pactId, status: snapshot.status },
      );
    }

    if (snapshot.status === 'funded' && snapshot.fundedAmount < snapshot.targetAmount) {
      throw new SettlementError(
        'PARTIAL_FUNDING',
        'Escrow fundedAmount is below targetAmount',
        { pactId: req.pactId },
      );
    }

    const statusMatches = req.expectedStatus ? snapshot.status === req.expectedStatus : true;
    const amountMatches =
      req.expectedFundedAmount !== undefined
        ? snapshot.fundedAmount === req.expectedFundedAmount
        : true;

    return {
      recovered: statusMatches && amountMatches,
      snapshot,
    };
  }

  async deploy(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    return this.execute('deploy', ctx);
  }

  async fund(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    return this.execute('fund', ctx);
  }

  async approve(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    return this.execute('approve', ctx);
  }

  async release(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    return this.execute('release', ctx);
  }

  async refund(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    return this.execute('refund', ctx);
  }

  async dispute(ctx: EscrowOperationContext): Promise<EscrowOperationResult> {
    return this.execute('dispute', ctx);
  }

  private assertCapability(capability: EscrowProviderCapability): void {
    const supported = this.adapter.capabilities[capability];
    const fn = this.adapter[capability];
    if (!supported || typeof fn !== 'function') {
      throw new SettlementError(
        'UNSUPPORTED_PROVIDER_CAPABILITY',
        `Escrow provider "${this.adapter.providerId}" does not support "${capability}"`,
        { providerId: this.adapter.providerId, capability },
      );
    }
  }

  private validateNetwork(network: EscrowNetwork, passphrase: string): void {
    const expected = expectedNetworkPassphrase(network);
    if (passphrase !== expected) {
      throw new SettlementError('NETWORK_MISMATCH', 'Network passphrase mismatch', {
        network,
      });
    }
  }

  private validateContext(ctx: EscrowOperationContext): void {
    if (!ctx.operationId || ctx.operationId.trim().length === 0) {
      throw new SettlementError('INVALID_REQUEST', 'operationId is required');
    }
    this.validateNetwork(ctx.network, ctx.networkPassphrase);
    if (!isValidContractAddress(ctx.contractAddress)) {
      throw new SettlementError('CONTRACT_MISMATCH', 'Invalid escrow contract address', {
        pactId: ctx.pactId,
      });
    }
    const allowedSigners = this.adapter.accountSupport?.signerTypes ?? (['G'] as const);
    const isGSigner = isValidAccountAddress(ctx.signerAddress);
    const isCSigner = isValidContractAddress(ctx.signerAddress);
    const signerAllowed =
      (isGSigner && allowedSigners.includes('G')) || (isCSigner && allowedSigners.includes('C'));
    if (!signerAllowed) {
      throw new SettlementError('SIGNER_AUTHORITY_INVALID', 'Invalid or unsupported signer address', {
        pactId: ctx.pactId,
        providerId: this.adapter.providerId,
      });
    }
    const isNativeAsset = ctx.assetCode === 'XLM' || ctx.assetCode === 'native';
    if (isNativeAsset) {
      if (ctx.assetIssuer !== undefined && ctx.assetIssuer !== '') {
        throw new SettlementError('ASSET_MISMATCH', 'Native asset must not specify an issuer', {
          pactId: ctx.pactId,
        });
      }
    } else if (ctx.assetIssuer !== undefined && ctx.assetIssuer !== '') {
      if (!isValidAccountAddress(ctx.assetIssuer)) {
        throw new SettlementError('ASSET_MISMATCH', 'Issued asset requires a valid G-account issuer', {
          pactId: ctx.pactId,
          assetCode: ctx.assetCode,
        });
      }
    } else if (this.adapter.requireExplicitAssetIssuer) {
      throw new SettlementError('ASSET_MISMATCH', 'Issued asset requires an explicit assetIssuer', {
        pactId: ctx.pactId,
        assetCode: ctx.assetCode,
      });
    }
    if (ctx.amount <= 0n) {
      throw new SettlementError('AMOUNT_MISMATCH', 'Amount must be positive', {
        pactId: ctx.pactId,
      });
    }
    if (!Number.isInteger(ctx.sequence) || ctx.sequence < 0) {
      throw new SettlementError('SEQUENCE_MISMATCH', 'Invalid sequence number', {
        pactId: ctx.pactId,
      });
    }
    const nowMs = ctx.nowMs ?? Date.now();
    if (ctx.expiresAtMs <= nowMs) {
      throw new SettlementError('TRANSACTION_TIMEOUT', 'Operation has expired', {
        pactId: ctx.pactId,
        expiresAtMs: ctx.expiresAtMs,
        nowMs,
      });
    }
    if (ctx.metadata) {
      assertNoSecretMaterial(ctx.metadata, 'escrow.metadata');
    }
  }

  private async execute(
    capability: Exclude<EscrowProviderCapability, 'read'>,
    ctx: EscrowOperationContext,
  ): Promise<EscrowOperationResult> {
    this.assertCapability(capability);
    this.validateContext(ctx);

    const digest = digestContext(capability, ctx);
    const existing = this.seenOperations.get(ctx.operationId);
    if (existing) {
      if (existing.digest !== digest) {
        throw new SettlementError(
          'REPLAY_DETECTED',
          'Conflicting operationId reuse detected',
          { operationId: ctx.operationId, capability },
        );
      }
      return { ...existing.result, replayed: true };
    }

    let result: EscrowOperationResult;
    try {
      const fn = this.adapter[capability]!;
      result = await fn.call(this.adapter, ctx);
    } catch (err) {
      if (err instanceof SettlementError) throw err;
      throw new SettlementError('PROVIDER_OUTAGE', `Escrow provider ${capability} failed`, {
        providerId: this.adapter.providerId,
        capability,
        operationId: ctx.operationId,
      });
    }

    this.seenOperations.set(ctx.operationId, { digest, result });
    return { ...result, replayed: false };
  }
}
