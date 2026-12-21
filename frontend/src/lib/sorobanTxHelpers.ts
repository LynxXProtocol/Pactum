import { Contract, rpc, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { walletSession, type WalletProvider } from './wallet';
import type { WalletSessionCoordinator } from '../../../packages/wallet/src/index.ts';
import { signTransactionWithWallet } from './wallet-adapters/capability-adapter';
import {
  assertExplanationMatchesIntent,
  explainTransactionEnvelope,
  type TransactionExplanation,
} from './wallet-adapters/transaction-explanation';
import {
  assertPaymentReadiness,
  type WalletReadinessCheckInput,
} from './walletReadiness';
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
  tagMoneyActionError,
  type MoneyActionStage,
  type TransactionLookup,
} from '../features/pacts/moneyAction';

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

  // Every failure is tagged with how far the transaction got (PACT-111), so
  // the UI can tell "nothing was sent" from "it may be on the network".
  let stage: MoneyActionStage = 'prepare';
  let txHash: string | null = null;
  let validUntil: number | null = null;
  let submittedLedger: number | null = null;
  let guardHandle: ReturnType<WalletSessionCoordinator['beginProtectedOperation']> | null = null;
  try {
    guardHandle =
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
    return await runSorobanTx();
  } catch (error) {
    throw tagMoneyActionError(error, { stage, txHash, validUntil, submittedLedger });
  } finally {
    guardHandle?.release();
  }

  async function runSorobanTx(): Promise<{ hash: string; status: 'SUCCESS' }> {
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
    stage = 'sign';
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
    // Known before sending, so a send that throws can still be looked up.
    txHash = signedTx.hash().toString('hex');
    const bounds =
      'innerTransaction' in signedTx ? signedTx.innerTransaction.timeBounds : signedTx.timeBounds;
    const maxTime = Number(bounds?.maxTime ?? 0);
    validUntil = Number.isFinite(maxTime) && maxTime > 0 ? maxTime : null;
    // The transaction can only be included after the ledger current now. A
    // later NOT_FOUND is trusted only if the node still holds that ledger.
    submittedLedger = await latestLedgerSequence(pool);
    // The lookup above awaited, so the wallet could have changed meanwhile.
    // Nothing is sent yet: a failure here stays at `sign`.
    assertTxSession('pre-submit');
    stage = 'submit';
    const sendResult = await pool.sendTransaction(signedTx);
    if (sendResult.status === 'ERROR' || sendResult.errorResult) {
      const code = sendErrorCode(sendResult.errorResult);
      if (code === null || AMBIGUOUS_SEND_ERRORS.has(code)) {
        // The pool may have resent this envelope to another node after an
        // earlier node accepted it but answered with a retryable failure. A
        // resend of an included transaction is refused for its used sequence
        // number or passed time bound, so this refusal does not show the
        // action was not applied: the stage stays `submit`, to be reconciled.
        throw new Error(
          `RPC submission error: ${code ?? sendResult.status}. The outcome is unknown. Hash: ${txHash}`,
        );
      }
      // The node refused it for a reason a resend cannot cause: not applied.
      stage = 'rejected';
      throw new Error(`RPC submission error: ${code}`);
    }

    txHash = sendResult.hash;
    stage = 'confirm';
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
        // Included and failed on-chain: final, and nothing moved.
        stage = 'rejected';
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
  }
}

/**
 * Send refusals that an earlier, accepted copy of the same envelope can cause
 * (the sequence number is used up, or the time bound passed while it was being
 * resent), so they do not prove the transaction was not applied.
 */
const AMBIGUOUS_SEND_ERRORS = new Set(['txBadSeq', 'txTooLate', 'txFeeBumpInnerFailed']);

/** The result code of a refused send, such as `txBadSeq`, or null if unreadable. */
function sendErrorCode(errorResult: unknown): string | null {
  try {
    const name = (errorResult as xdr.TransactionResult | undefined)?.result().switch().name;
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

/** Latest ledger sequence the node reports, or null when it cannot be read. */
async function latestLedgerSequence(pool: {
  getLatestLedger?: () => Promise<{ sequence: number }>;
}): Promise<number | null> {
  try {
    const sequence = Number((await pool.getLatestLedger?.())?.sequence);
    return Number.isInteger(sequence) && sequence > 0 ? sequence : null;
  } catch {
    return null;
  }
}

/**
 * Reads a transaction's status by hash, for reconciling a money action whose
 * outcome is unknown (PACT-111). Read-only: it never signs or sends.
 */
export async function lookupSorobanTransaction(
  hash: string,
  options: { rpcUrls?: string[]; rpcUrl?: string } = {},
): Promise<TransactionLookup> {
  const pool = getOrCreatePool(resolveSorobanRpcUrls(options.rpcUrls, options.rpcUrl));
  const result = await pool.getTransaction(hash);
  const seconds = (value: unknown) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  return {
    status: String(result.status),
    latestLedgerCloseTime: seconds(result.latestLedgerCloseTime),
    oldestLedgerCloseTime: seconds(result.oldestLedgerCloseTime),
    latestLedger: seconds(result.latestLedger),
    oldestLedger: seconds(result.oldestLedger),
  };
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
  // Nothing has been signed or sent yet, so any failure here is tagged
  // `prepare` (PACT-111): the session checks (PACT-064) and the grant.
  const grant = await beforeSubmission(async () => {
    if (
      txParams.session &&
      (txParams.requireActiveSession || txParams.session.getSnapshot().epoch > 0)
    ) {
      txParams.session.assertSessionMatches({
        epoch: txParams.expectedSessionEpoch,
        address: txParams.signerAddress,
        provider: txParams.walletProvider,
        networkPassphrase: txParams.networkPassphrase,
        assetId: txParams.assetId,
        allowedAssets: txParams.allowedAssets,
      });
    }
    const granted = await authorizeProtectedAction(
      txParams.signerAddress,
      action,
      payload,
      credentialId,
    );
    if (
      txParams.session &&
      (txParams.requireActiveSession || txParams.session.getSnapshot().epoch > 0)
    ) {
      txParams.session.assertSessionMatches({
        epoch: txParams.expectedSessionEpoch,
        address: txParams.signerAddress,
        provider: txParams.walletProvider,
        networkPassphrase: txParams.networkPassphrase,
        assetId: txParams.assetId,
        allowedAssets: txParams.allowedAssets,
      });
    }
    return granted;
  });
  txParams.onStatusUpdate?.(
    `Authority v${grant.authorityVersion} granted by credential ${grant.credentialId.slice(0, 8)}…`,
  );
  return submitGenericSorobanTx(txParams);
}

/** Runs work done before a transaction exists, tagging any failure `prepare`. */
async function beforeSubmission<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw tagMoneyActionError(error, { stage: 'prepare', txHash: null, validUntil: null });
  }
}

export async function submitAttest(
  id: number,
  outcome: string,
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
) {
  const args = await beforeSubmission(() => [
    xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())),
    xdr.ScVal.scvSymbol(outcome),
  ]);
  return submitGenericSorobanTx({
    methodName: 'attest',
    args,
    signerAddress: signer,
    walletProvider: provider,
    onStatusUpdate,
  });
}

export async function submitDispute(
  id: number,
  reason: string,
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
) {
  const args = await beforeSubmission(() => [
    xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())),
    xdr.ScVal.scvString(reason),
  ]);
  return submitGenericSorobanTx({
    methodName: 'dispute',
    args,
    signerAddress: signer,
    walletProvider: provider,
    onStatusUpdate,
  });
}

export async function submitResolve(
  id: number,
  outcome: string,
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
) {
  const args = await beforeSubmission(() => [
    xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())),
    xdr.ScVal.scvSymbol(outcome),
  ]);
  return submitGenericSorobanTx({
    methodName: 'resolve_dispute',
    args,
    signerAddress: signer,
    walletProvider: provider,
    onStatusUpdate,
  });
}

export async function submitInitRegistry(
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
) {
  return submitGenericSorobanTx({
    methodName: 'init',
    args: [],
    signerAddress: signer,
    walletProvider: provider,
    onStatusUpdate,
  });
}
