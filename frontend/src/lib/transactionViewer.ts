import { Address, Networks, StrKey, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import { resolveSorobanRpcUrls } from './soroban';
import { SorobanRpcPool } from './sorobanRpcPool';

export function isTransactionHash(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value);
}

export async function inspectTransaction(hash: string) {
  if (!isTransactionHash(hash)) throw new Error('Enter a 64-character hexadecimal transaction hash.');
  const pool = new SorobanRpcPool(resolveSorobanRpcUrls());
  const network = await pool.getNetwork();
  if (network.passphrase !== Networks.TESTNET) throw new Error('The RPC is not connected to Stellar Testnet.');
  const result = await pool.getTransaction(hash.toLowerCase());
  if (result.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    return { status: 'NOT_FOUND' as const, oldestLedger: result.oldestLedger };
  }
  const tx = TransactionBuilder.fromXDR(result.envelopeXdr.toXDR('base64'), Networks.TESTNET);
  const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx;
  const operations = inner.operations.map((op) => {
    if (op.type === 'invokeHostFunction' && op.func.switch().name === 'hostFunctionTypeInvokeContract') {
      const call = op.func.invokeContract();
      return {
        type: op.type,
        contract: Address.fromScAddress(call.contractAddress()).toString(),
        functionName: call.functionName().toString(),
      };
    }
    if (op.type === 'payment') {
      return { type: op.type, destination: op.destination, amount: op.amount, asset: op.asset.toString() };
    }
    if (op.type === 'changeTrust') {
      return { type: op.type, asset: op.line.toString(), limit: op.limit };
    }
    return { type: op.type };
  });
  return {
    status: result.status === rpc.Api.GetTransactionStatus.SUCCESS ? 'SUCCESS' as const : 'FAILED' as const,
    hash: result.txHash,
    ledger: result.ledger,
    createdAt: result.createdAt,
    source: inner.source,
    fee: tx.fee,
    operations,
    contractEventCount: result.events.contractEventsXdr.flat().length,
  };
}

export function isContractId(value: string): boolean {
  return StrKey.isValidContract(value);
}

export async function inspectContract(contractId: string) {
  if (!isContractId(contractId)) throw new Error('Enter a valid Stellar contract ID.');
  const pool = new SorobanRpcPool(resolveSorobanRpcUrls());
  const network = await pool.getNetwork();
  if (network.passphrase !== Networks.TESTNET) throw new Error('The RPC is not connected to Stellar Testnet.');
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(contractId).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  }));
  const response = await pool.execute((server) => server.getLedgerEntries(key));
  const entry = response.entries[0];
  if (!entry) return { found: false as const, ledger: response.latestLedger };
  const instance = entry.val.contractData().val().instance();
  const executable = instance.executable();
  return {
    found: true as const,
    ledger: response.latestLedger,
    executable: executable.switch().name,
    wasmHash: executable.switch().name === 'contractExecutableWasm' ? executable.wasmHash().toString('hex') : undefined,
    liveUntilLedger: entry.liveUntilLedgerSeq,
  };
}
