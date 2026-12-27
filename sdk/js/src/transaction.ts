/**
 * Low-level transaction building, simulation, assembly, pre-sign validation,
 * signing, and submission helpers shared across all PactumClient methods.
 */
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';

export interface TxOptions {
  rpcServer: rpc.Server;
  contract: Contract;
  networkPassphrase: string;
  /** Optional upper bound on total transaction fee in stroops (default 10_000_000 = 1 XLM). */
  maxFeeStroops?: bigint;
  /** Optional upper bound on transaction timeout window in seconds (default 300). */
  maxTimeoutSeconds?: number;
}

export interface ContractCall<Method extends string = string> {
  method: Method;
  args: xdr.ScVal[];
}

export interface AllowedAuthTarget {
  readonly contractId: string;
  readonly functionName: string;
}

export interface PreparedTransactionValidationOptions {
  readonly expectedNetworkPassphrase: string;
  readonly expectedSourceAccount: string;
  readonly expectedSequence: string;
  readonly expectedContractId: string;
  readonly expectedMethod: string;
  readonly expectedArgs: readonly xdr.ScVal[];
  readonly allowedAuthTargets?: readonly AllowedAuthTarget[];
  readonly allowedAuthSigners?: readonly string[];
  readonly maxFeeStroops?: bigint;
  readonly maxTimeoutSeconds?: number;
  readonly nowSeconds?: number;
}

const DEFAULT_MAX_FEE_STROOPS = 10_000_000n;
const DEFAULT_MAX_TIMEOUT_SECONDS = 300;

function scAddressToString(scAddress: xdr.ScAddress): string | null {
  try {
    return Address.fromScAddress(scAddress).toString();
  } catch {
    return null;
  }
}

function validateAuthorizedInvocationTree(
  invocation: xdr.SorobanAuthorizedInvocation,
  allowedTargets: Set<string>,
  methodLabel: string,
): void {
  const fn = invocation.function();
  if (fn.switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') {
    throw new Error(
      `Pre-sign validation failed in '${methodLabel}': unexpected contract-creation authorization context.`,
    );
  }
  const contractFn = fn.contractFn();
  const targetContract = scAddressToString(contractFn.contractAddress());
  const targetMethod = contractFn.functionName().toString();
  if (!targetContract || !allowedTargets.has(`${targetContract}:${targetMethod}`)) {
    throw new Error(
      `Pre-sign validation failed in '${methodLabel}': unexpected authorization context (${targetContract ?? 'unknown'}:${targetMethod}).`,
    );
  }
  for (const sub of invocation.subInvocations()) {
    validateAuthorizedInvocationTree(sub, allowedTargets, methodLabel);
  }
}

/**
 * Validates an assembled unsigned Soroban transaction returned by the RPC
 * provider BEFORE signing or submission. Fails closed on network, source,
 * sequence, timebound, fee, operation count/type, contract/method/args,
 * pre-existing signatures, extraSigners, or unexpected authorization contexts.
 */
export function validatePreparedTransaction(
  prepared: Transaction | FeeBumpTransaction,
  expected: PreparedTransactionValidationOptions,
): void {
  const label = expected.expectedMethod;

  if (prepared instanceof FeeBumpTransaction) {
    throw new Error(
      `Pre-sign validation failed in '${label}': fee-bump wrapped envelopes are rejected.`,
    );
  }
  if (prepared.networkPassphrase !== expected.expectedNetworkPassphrase) {
    throw new Error(`Pre-sign validation failed in '${label}': network passphrase mismatch.`);
  }
  if (prepared.signatures.length > 0) {
    throw new Error(
      `Pre-sign validation failed in '${label}': provider returned a pre-signed transaction.`,
    );
  }
  if (prepared.source !== expected.expectedSourceAccount) {
    throw new Error(
      `Pre-sign validation failed in '${label}': transaction source account does not match signer.`,
    );
  }
  if (prepared.sequence !== expected.expectedSequence) {
    throw new Error(
      `Pre-sign validation failed in '${label}': transaction sequence (${prepared.sequence}) does not match expected (${expected.expectedSequence}).`,
    );
  }

  const maxFee = expected.maxFeeStroops ?? DEFAULT_MAX_FEE_STROOPS;
  let feeStroops: bigint;
  try {
    feeStroops = BigInt(prepared.fee);
  } catch {
    throw new Error(`Pre-sign validation failed in '${label}': invalid transaction fee.`);
  }
  if (feeStroops <= 0n || feeStroops > maxFee) {
    throw new Error(
      `Pre-sign validation failed in '${label}': fee ${feeStroops.toString()} exceeds allowed cap ${maxFee.toString()}.`,
    );
  }

  const now = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxTimeout = expected.maxTimeoutSeconds ?? DEFAULT_MAX_TIMEOUT_SECONDS;
  const minTime = prepared.timeBounds ? Number(prepared.timeBounds.minTime) : NaN;
  const maxTime = prepared.timeBounds ? Number(prepared.timeBounds.maxTime) : NaN;
  if (
    !Number.isFinite(minTime) ||
    !Number.isFinite(maxTime) ||
    minTime < 0 ||
    maxTime <= 0 ||
    maxTime < minTime ||
    now < minTime ||
    now > maxTime ||
    maxTime - now > maxTimeout
  ) {
    throw new Error(
      `Pre-sign validation failed in '${label}': transaction timebounds are missing, expired, or exceed timeout limit.`,
    );
  }

  if (prepared.extraSigners && prepared.extraSigners.length > 0) {
    throw new Error(
      `Pre-sign validation failed in '${label}': unexpected extraSigners precondition detected.`,
    );
  }

  if (prepared.operations.length !== 1) {
    throw new Error(
      `Pre-sign validation failed in '${label}': expected exactly 1 operation, received ${prepared.operations.length}.`,
    );
  }

  const op = prepared.operations[0];
  if (op.source !== undefined && op.source !== expected.expectedSourceAccount) {
    throw new Error(
      `Pre-sign validation failed in '${label}': unexpected operation source account override.`,
    );
  }
  if (op.type !== 'invokeHostFunction') {
    throw new Error(
      `Pre-sign validation failed in '${label}': unexpected operation type '${op.type}'.`,
    );
  }

  const hostFn = op.func;
  if (hostFn.switch().name !== 'hostFunctionTypeInvokeContract') {
    throw new Error(
      `Pre-sign validation failed in '${label}': unexpected host function '${hostFn.switch().name}'.`,
    );
  }

  const invokeArgs = hostFn.invokeContract();
  const actualContractId = scAddressToString(invokeArgs.contractAddress());
  const actualMethod = invokeArgs.functionName().toString();
  if (actualContractId !== expected.expectedContractId) {
    throw new Error(
      `Pre-sign validation failed in '${label}': target contract mismatch.`,
    );
  }
  if (actualMethod !== expected.expectedMethod) {
    throw new Error(
      `Pre-sign validation failed in '${label}': target method mismatch ('${actualMethod}').`,
    );
  }

  const actualArgs = invokeArgs.args();
  if (actualArgs.length !== expected.expectedArgs.length) {
    throw new Error(
      `Pre-sign validation failed in '${label}': argument count mismatch (expected ${expected.expectedArgs.length}, received ${actualArgs.length}).`,
    );
  }
  for (let i = 0; i < expected.expectedArgs.length; i += 1) {
    if (actualArgs[i].toXDR('base64') !== expected.expectedArgs[i].toXDR('base64')) {
      throw new Error(
        `Pre-sign validation failed in '${label}': argument ${i} was tampered with by provider.`,
      );
    }
  }

  const allowedSigners = new Set(expected.allowedAuthSigners ?? [expected.expectedSourceAccount]);
  const allowedTargets = new Set(
    (
      expected.allowedAuthTargets ?? [
        { contractId: expected.expectedContractId, functionName: expected.expectedMethod },
      ]
    ).map((t) => `${t.contractId}:${t.functionName}`),
  );

  for (const authEntry of op.auth ?? []) {
    const creds = authEntry.credentials();
    const credType = creds.switch().name;
    if (credType === 'sorobanCredentialsSourceAccount') {
      if (!allowedSigners.has(expected.expectedSourceAccount)) {
        throw new Error(
          `Pre-sign validation failed in '${label}': source-account authorization is not allowed.`,
        );
      }
    } else if (credType === 'sorobanCredentialsAddress') {
      const addrCreds = creds.address();
      const addr = scAddressToString(addrCreds.address());
      if (!addr || !allowedSigners.has(addr)) {
        throw new Error(
          `Pre-sign validation failed in '${label}': authorization entry references unexpected signer.`,
        );
      }
      if (addrCreds.signature().switch().name !== 'scvVoid') {
        throw new Error(
          `Pre-sign validation failed in '${label}': authorization entry already carries a signature.`,
        );
      }
    } else {
      throw new Error(
        `Pre-sign validation failed in '${label}': unsupported authorization credential type '${credType}'.`,
      );
    }

    validateAuthorizedInvocationTree(authEntry.rootInvocation(), allowedTargets, label);
  }
}

/**
 * Builds a transaction envelope that calls a single contract function, then
 * simulates it.  Returns the simulation result and the unsigned transaction
 * for further processing.
 */
async function buildAndSimulate(
  opts: TxOptions,
  signerPublicKey: string,
  call: ContractCall,
): Promise<{
  simulation: rpc.Api.SimulateTransactionResponse;
  tx: Transaction;
}> {
  const account = await opts.rpcServer.getAccount(signerPublicKey);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: opts.networkPassphrase,
  })
    .addOperation(opts.contract.call(call.method, ...call.args))
    .setTimeout(30)
    .build();

  const simulation = await opts.rpcServer.simulateTransaction(tx);
  return { simulation, tx };
}

/**
 * Executes a state-mutating contract call (requires a keypair to sign).
 * Validates the assembled unsigned transaction against caller intent before
 * signing so a compromised RPC response cannot alter payment intent.
 * Returns the transaction hash on success.
 */
export async function invokeContract(
  opts: TxOptions,
  secret: string,
  call: ContractCall,
  validationOverrides?: Pick<
    PreparedTransactionValidationOptions,
    'allowedAuthTargets' | 'allowedAuthSigners' | 'maxFeeStroops' | 'maxTimeoutSeconds'
  >,
): Promise<string> {
  const keypair = Keypair.fromSecret(secret);
  const signerPublicKey = keypair.publicKey();
  const { simulation, tx } = await buildAndSimulate(opts, signerPublicKey, call);

  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`Soroban simulation error in '${call.method}': ${simulation.error}`);
  }

  const prepared = rpc.assembleTransaction(tx, simulation).build();

  // Fail closed before touching the signing keypair.
  validatePreparedTransaction(prepared, {
    expectedNetworkPassphrase: opts.networkPassphrase,
    expectedSourceAccount: signerPublicKey,
    expectedSequence: tx.sequence,
    expectedContractId: opts.contract.contractId(),
    expectedMethod: call.method,
    expectedArgs: call.args,
    allowedAuthTargets: validationOverrides?.allowedAuthTargets,
    allowedAuthSigners: validationOverrides?.allowedAuthSigners,
    maxFeeStroops: validationOverrides?.maxFeeStroops ?? opts.maxFeeStroops,
    maxTimeoutSeconds: validationOverrides?.maxTimeoutSeconds ?? opts.maxTimeoutSeconds,
  });

  prepared.sign(keypair);

  const sendResult = await opts.rpcServer.sendTransaction(prepared);
  if (sendResult.errorResult) {
    throw new Error(
      `Transaction send error in '${call.method}': ${JSON.stringify(sendResult.errorResult)}`,
    );
  }

  const finalResult = await opts.rpcServer.pollTransaction(sendResult.hash);
  if (finalResult.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction failed in '${call.method}': status=${finalResult.status}`);
  }

  return sendResult.hash;
}

/**
 * Executes a read-only contract call via simulation only (no signing required).
 * Returns the raw ScVal result.
 */
export async function queryContract(
  opts: TxOptions,
  publicKey: string,
  call: ContractCall,
): Promise<xdr.ScVal> {
  // For read-only calls we use a stub account (sequence 0) so no network
  // round-trip is needed to fetch the real sequence number.
  const stubAccount = new Account(publicKey, '0');
  const tx = new TransactionBuilder(stubAccount, {
    fee: BASE_FEE,
    networkPassphrase: opts.networkPassphrase,
  })
    .addOperation(opts.contract.call(call.method, ...call.args))
    .setTimeout(30)
    .build();

  const simulation = await opts.rpcServer.simulateTransaction(tx);

  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`Soroban simulation error in '${call.method}': ${simulation.error}`);
  }

  const successSim = simulation as rpc.Api.SimulateTransactionSuccessResponse;
  if (!successSim.result) {
    throw new Error(`No result returned from simulation of '${call.method}'.`);
  }

  return successSim.result.retval;
}
