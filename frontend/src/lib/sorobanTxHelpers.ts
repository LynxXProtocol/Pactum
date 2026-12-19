import { Contract, rpc, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import type { WalletProvider } from './wallet';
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
import { fetchCommitmentById } from './api';
import {
  revalidatePactBeforeAction,
  type PactLiveAction,
} from '../features/pacts/liveRevalidation';

/**
 * Fail closed before signing or reporting settlement when the live pact record cannot be
 * verified. Cached or offline data never authorizes these actions.
 */
async function assertLivePactRevalidation(action: PactLiveAction, id: number): Promise<void> {
  const decision = await revalidatePactBeforeAction({
    action,
    pactId: String(id),
    fetcher: (pactId) => fetchCommitmentById(pactId),
  });
  if (!decision.allowed) {
    throw new Error(decision.message);
  }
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
  rpcUrls,
  rpcUrl,
  contractId = import.meta.env.VITE_PACTUM_CONTRACT_ID || DEFAULT_CONTRACT_ID,
  networkPassphrase = import.meta.env.VITE_STELLAR_NETWORK_PASSPHRASE || DEFAULT_NETWORK_PASSPHRASE,
  readiness,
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
}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error(
      'You are offline. Live data is required before signing or submitting a transaction.',
    );
  }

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

  if (readiness) {
    assertPaymentReadiness(readiness, {
      signerAddress,
      fee: preparedTx.fee,
      networkPassphrase,
    });
  }

  onStatusUpdate?.(SIGNING_STATUS[walletProvider]);
  const signedXdr = await signTransactionWithWallet(walletProvider, unsignedXdr, {
    address: signerAddress,
    networkPassphrase,
  });

  if (!signedXdr) throw new Error('Transaction signing was cancelled.');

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
  const grant = await authorizeProtectedAction(txParams.signerAddress, action, payload, credentialId);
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
) {
  await assertLivePactRevalidation('report-settlement', id);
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
  });
}

export async function submitDispute(
  id: number,
  reason: string,
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
) {
  await assertLivePactRevalidation('sign', id);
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
  });
}

export async function submitResolve(
  id: number,
  outcome: string,
  signer: string,
  provider: WalletProvider,
  onStatusUpdate?: (msg: string) => void,
) {
  await assertLivePactRevalidation('sign', id);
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
