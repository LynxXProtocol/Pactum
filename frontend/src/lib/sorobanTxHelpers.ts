import { Contract, rpc, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { walletSession, type WalletProvider } from './wallet';
import type { WalletSessionCoordinator } from '../../../packages/wallet/src/index.ts';
import { signTransactionWithWallet } from './wallet-adapters/capability-adapter';
import {
  assertExplanationMatchesIntent,
  explainTransactionEnvelope,
  type TransactionExplanation,
} from './wallet-adapters/transaction-explanation';
import { assertPaymentReadiness, type WalletReadinessCheckInput } from './walletReadiness';
import {
  SorobanSimulationError,
  extractDiagnosticEventBlobs,
  resolveSorobanRpcUrls,
  DEFAULT_NETWORK_PASSPHRASE,
  DEFAULT_CONTRACT_ID,
  getOrCreatePool,
} from './soroban';
import { decodeSimulationError } from './xdrDecode';
import { authorizeProtectedAction } from './walletAuthority';
import {
  buildTransactionPreview,
  requireTransactionPreviewApproval,
  DISPUTE_STAKE_AMOUNT_RAW,
  type MoneyAction,
  type MoneyActionIntent,
  type TransactionPreview,
} from './transactionPreview';

/** Maps Soroban method names to preview money actions (PACT-105). */
const METHOD_ACTIONS: Readonly<Record<string, MoneyAction>> = {
  create_commitment: 'create',
  create_pact: 'create',
  accept: 'accept',
  fund: 'fund',
  fund_escrow: 'fund',
  approve: 'approve_release',
  release: 'approve_release',
  refund: 'refund',
  dispute: 'dispute',
  resolve_dispute: 'resolve_dispute',
  attest: 'attest',
  transfer: 'transfer',
  init: 'init_registry',
};

export interface TransactionPreviewOptions {
  /** Economic intent shown to the user; defaults are derived from the call. */
  previewIntent?: Partial<MoneyActionIntent>;
  /** UI gate: resolves true only when the user confirms the preview. */
  onPreview?: (preview: TransactionPreview) => Promise<boolean>;
}

const BASE_FEE = '100000';

/** Per-provider signing prompt, shown while the capability boundary requests a signature. */
const SIGNING_STATUS: Record<WalletProvider, string> = {
  freighter: 'Awaiting signature in Freighter wallet...',
  albedo: 'Awaiting signature in Albedo wallet...',
  ledger: 'Awaiting signature on Ledger device...',
  web3auth: 'Signing with your social-login Stellar key...',
};

export async function submitGenericSorobanTx({
  methodName,
  args,
  signerAddress,
  walletProvider = 'freighter',
  onStatusUpdate,
  onExplain,
  previewIntent,
  onPreview,
  rpcUrls,
  rpcUrl,
  contractId = import.meta.env.VITE_PACTUM_CONTRACT_ID || DEFAULT_CONTRACT_ID,
  networkPassphrase = import.meta.env.VITE_STELLAR_NETWORK_PASSPHRASE || DEFAULT_NETWORK_PASSPHRASE,
  readiness,
  session = walletSession,
  expectedSessionEpoch,
  requireActiveSession = false,
  assetId,
  allowedAssets,
  operationKey,
}: {
  methodName: string;
  args: xdr.ScVal[];
  signerAddress: string;
  walletProvider?: WalletProvider;
  onStatusUpdate?: (msg: string) => void;
  /** Optional callback receiving the bounded, hash-bound explanation before signing. */
  onExplain?: (explanation: TransactionExplanation) => void;
  /** PACT-105: economic intent + UI confirmation gate shown before signing. */
  previewIntent?: Partial<MoneyActionIntent>;
  onPreview?: (preview: TransactionPreview) => Promise<boolean>;
  /** Ordered list of Soroban RPC endpoints (connection pool). */
  rpcUrls?: string[];
  /** @deprecated Use `rpcUrls`. */
  rpcUrl?: string;
  contractId?: string;
  networkPassphrase?: string;
  /**
   * Optional asset-transfer readiness check. Uses the connected signer as
   * source, the prepared transaction fee, and fails closed before signing.
   */
  readiness?: WalletReadinessCheckInput;
  /**
   * Optional host-owned session coordinator (PACT-064). When provided — or when
   * `requireActiveSession` is true — every boundary (before RPC, before signing,
   * and before submission) fails closed if address, network, or epoch changed.
   */
  session?: WalletSessionCoordinator;
  /** Expected monotonic wallet session epoch captured when the user initiated the action. */
  expectedSessionEpoch?: number;
  /** Require an active session even when no explicit `session` coordinator was passed. */
  requireActiveSession?: boolean;
  /** Optional asset identifier checked against `allowedAssets` before signing. */
  assetId?: string;
  /** Optional allowlist of supported asset identifiers on the active network. */
  allowedAssets?: readonly string[];
  /** Optional caller-provided idempotency/duplicate-submission key scoped to the session epoch. */
  operationKey?: string;
}) {
  const assertTxSession = (phase: string) => {
    if (!session) return;
    if (requireActiveSession || session.getSnapshot().epoch > 0) {
      session.assertSessionMatches({
        epoch: expectedSessionEpoch,
        address: signerAddress,
        provider: walletProvider,
        networkPassphrase,
        assetId,
        allowedAssets,
      });
    } else if (expectedSessionEpoch !== undefined) {
      session.assertSessionMatches({
        epoch: expectedSessionEpoch,
        address: signerAddress,
        provider: walletProvider,
        networkPassphrase,
        assetId,
        allowedAssets,
      });
    }
    void phase;
  };

  const guardHandle =
    session && (requireActiveSession || session.getSnapshot().epoch > 0)
      ? session.beginProtectedOperation(
          operationKey ?? `${contractId}:${methodName}:${signerAddress}`,
          {
            epoch: expectedSessionEpoch,
            address: signerAddress,
            provider: walletProvider,
            networkPassphrase,
            assetId,
            allowedAssets,
          },
        )
      : null;

  try {
    assertTxSession('preflight');
    onStatusUpdate?.('Initializing Soroban RPC connection pool...');
  const pool = getOrCreatePool(resolveSorobanRpcUrls(rpcUrls, rpcUrl), onStatusUpdate);

  onStatusUpdate?.('Fetching sequence number for account...');
  let account: any = null;
  try {
    account = await pool.getAccount(signerAddress);
  } catch {
    throw new Error(
      `Connected account (${signerAddress.substring(0, 8)}...) is not funded on Stellar Testnet.`,
    );
  }

  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
    .addOperation(contract.call(methodName, ...args))
    .setTimeout(60)
    .build();

  onStatusUpdate?.('Simulating transaction on Soroban RPC...');
  let preparedTx: Awaited<ReturnType<typeof pool.prepareTransaction>>;
  try {
    preparedTx = await pool.prepareTransaction(tx);
  } catch (prepareErr: unknown) {
    const errMsg = prepareErr instanceof Error ? prepareErr.message : String(prepareErr);
    const diagBlobs = extractDiagnosticEventBlobs({ error: errMsg });
    const decoded = decodeSimulationError(errMsg, diagBlobs, methodName);
    throw new SorobanSimulationError(
      decoded.message ?? `Transaction simulation failed: ${errMsg}`,
      errMsg,
      diagBlobs,
      methodName,
    );
  }
  if (readiness) {
    await assertPaymentReadiness({
      ...readiness,
      sourceAddress: signerAddress,
      feeStroops: BigInt(preparedTx.fee),
    });
  }
  const unsignedXdr = preparedTx.toXDR();

  // Fail closed: decode and verify canonical transaction intent before any wallet signs.
  const explanation = explainTransactionEnvelope(unsignedXdr, {
    networkPassphrase,
    signerAddress,
    expectedContractIds: [contractId],
  });
  assertExplanationMatchesIntent(explanation, {
    txHash: explanation.txHash,
    networkPassphrase,
    contractId,
    functionName: methodName,
    signerAddress,
  });
  onExplain?.(explanation);

  assertTxSession('pre-sign');
  // PACT-105: every money action shows signer/network/token/amounts/
  // destination/warnings and blocks intent mismatch or unsupported
  // operations before the wallet is asked to approve anything.
  const preview = buildTransactionPreview({
    intent: {
      ...previewIntent,
      // Signer/network/contract/function always come from the actual call,
      // never from caller-supplied preview data.
      action: previewIntent?.action ?? METHOD_ACTIONS[methodName] ?? 'transfer',
      signerAddress,
      networkPassphrase,
      contractId,
      functionName: methodName,
      preparedAtMs: Date.now(),
    },
    explanation,
  });
  onStatusUpdate?.('Review the transaction preview to continue...');
  await requireTransactionPreviewApproval(preview, onPreview);

  onStatusUpdate?.(SIGNING_STATUS[walletProvider]);
  const signedXdr = await signTransactionWithWallet(walletProvider, unsignedXdr, {
    address: signerAddress,
    networkPassphrase,
  });

  if (!signedXdr) throw new Error('Transaction signing was cancelled.');

  // Guard against wallet/network changes that occurred while the signing popup was open.
  assertTxSession('pre-submit');
  onStatusUpdate?.('Submitting transaction to Stellar Testnet...');
  const signedTx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  const sendResult = await pool.sendTransaction(signedTx);
  if (sendResult.status === 'ERROR' || sendResult.errorResult) {
    throw new Error(`RPC submission error: ${sendResult.errorResult || sendResult.status}`);
  }

  const txHash = sendResult.hash;
  onStatusUpdate?.(`Transaction submitted! Confirming hash ${txHash.substring(0, 10)}...`);

  let txStatus: rpc.Api.GetTransactionStatus = rpc.Api.GetTransactionStatus.NOT_FOUND;
  let txResult: rpc.Api.GetTransactionResponse | null = null;
  let attempts = 0;
  while (attempts < 25) {
    attempts++;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    txResult = await pool.getTransaction(txHash);
    txStatus = txResult.status;
    if (txStatus === rpc.Api.GetTransactionStatus.SUCCESS) break;
    else if (txStatus === rpc.Api.GetTransactionStatus.FAILED) {
      const failedTx = txResult as rpc.Api.GetFailedTransactionResponse | null;
      let diagBlobs: string[] = [];
      if (failedTx?.diagnosticEventsXdr) {
        diagBlobs = failedTx.diagnosticEventsXdr
          .map((e: any) => {
            try {
              return (e as any).toXDR?.('base64') ?? String(e);
            } catch {
              return null;
            }
          })
          .filter((b: string | null): b is string => b !== null);
      }
      throw new SorobanSimulationError(
        `Transaction execution failed on Stellar Testnet. Hash: ${txHash}`,
        `Transaction execution failed on Stellar Testnet. Hash: ${txHash}`,
        diagBlobs,
        methodName,
      );
    }
  }

  if (txStatus !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction confirmation timed out. Hash: ${txHash}`);
  }

  onStatusUpdate?.('Transaction confirmed successfully on-chain!');
  return { hash: txHash, status: 'SUCCESS' };
  } finally {
    guardHandle?.release();
  }
}

/**
 * PACT-057 authority-gated submission.
 *
 * Every protected on-chain action is only signed and submitted once the account
 * authority has issued a `ProtectedActionGrant` binding this `action`/`payload`
 * to an *active* credential. A revoked or absent credential cannot produce a
 * grant, so the transaction never reaches the signer — the enforcement boundary
 * sits in front of signing, not after it.
 */
export async function submitAuthorizedSorobanTx({
  action,
  payload,
  credentialId,
  ...txParams
}: Parameters<typeof submitGenericSorobanTx>[0] & {
  /** Logical action being authorized, e.g. `commitment.create`. */
  action: string;
  /** Payload the grant is bound to; canonicalized before hashing. */
  payload: unknown;
  /** Active credential to sign with; defaults to the account's first active one. */
  credentialId?: string;
}) {
  txParams.onStatusUpdate?.('Verifying device authority...');
  if (txParams.session && (txParams.requireActiveSession || txParams.session.getSnapshot().epoch > 0)) {
    txParams.session.assertSessionMatches({
      epoch: txParams.expectedSessionEpoch,
      address: txParams.signerAddress,
      provider: txParams.walletProvider,
      networkPassphrase: txParams.networkPassphrase,
      assetId: txParams.assetId,
      allowedAssets: txParams.allowedAssets,
    });
  }
  const grant = await authorizeProtectedAction(txParams.signerAddress, action, payload, credentialId);
  if (txParams.session && (txParams.requireActiveSession || txParams.session.getSnapshot().epoch > 0)) {
    txParams.session.assertSessionMatches({
      epoch: txParams.expectedSessionEpoch,
      address: txParams.signerAddress,
      provider: txParams.walletProvider,
      networkPassphrase: txParams.networkPassphrase,
      assetId: txParams.assetId,
      allowedAssets: txParams.allowedAssets,
    });
  }
  txParams.onStatusUpdate?.(
    `Authority v${grant.authorityVersion} granted by credential ${grant.credentialId.slice(0, 8)}…`,
  );
  return submitGenericSorobanTx(txParams);
}

export async function submitAttest(
  id: number,
  outcome: string,
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
  previewOptions?: TransactionPreviewOptions,
) {
  const args = [
    xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())),
    xdr.ScVal.scvSymbol(outcome),
  ];
  return submitGenericSorobanTx({
    methodName: 'attest',
    args,
    signerAddress: signer,
    walletProvider: provider,
    onStatusUpdate,
    ...previewOptions,
  });
}

export async function submitDispute(
  id: number,
  reason: string,
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
  previewOptions?: TransactionPreviewOptions,
) {
  const args = [
    xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())),
    xdr.ScVal.scvString(reason),
  ];
  return submitGenericSorobanTx({
    methodName: 'dispute',
    args,
    signerAddress: signer,
    walletProvider: provider,
    onStatusUpdate,
    ...previewOptions,
    previewIntent: {
      token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
      amounts: [{ label: 'Dispute stake', amountRaw: DISPUTE_STAKE_AMOUNT_RAW }],
      destination:
        import.meta.env.VITE_PACTUM_CONTRACT_ID || DEFAULT_CONTRACT_ID,
      destinationLabel: 'Dispute stake escrow (registry)',
      ...previewOptions?.previewIntent,
    },
  });
}

export async function submitResolve(
  id: number,
  outcome: string,
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
  previewOptions?: TransactionPreviewOptions,
) {
  const args = [
    xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())),
    xdr.ScVal.scvSymbol(outcome),
  ];
  return submitGenericSorobanTx({
    methodName: 'resolve_dispute',
    args,
    signerAddress: signer,
    walletProvider: provider,
    onStatusUpdate,
    ...previewOptions,
    previewIntent: {
      token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
      amounts: [{ label: 'Dispute stake', amountRaw: DISPUTE_STAKE_AMOUNT_RAW }],
      destination: 'Winning party',
      destinationLabel: 'Stake paid to',
      ...previewOptions?.previewIntent,
    },
  });
}

export async function submitInitRegistry(
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
  previewOptions?: TransactionPreviewOptions,
) {
  return submitGenericSorobanTx({
    methodName: 'init',
    args: [],
    signerAddress: signer,
    walletProvider: provider,
    onStatusUpdate,
    ...previewOptions,
  });
}
