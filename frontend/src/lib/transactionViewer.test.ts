import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';

const rpcMock = vi.hoisted(() => ({
  getNetwork: vi.fn(),
  getTransaction: vi.fn(),
  execute: vi.fn(),
}));

vi.mock('./soroban', () => ({ resolveSorobanRpcUrls: () => ['https://example.test'] }));
vi.mock('./sorobanRpcPool', () => ({
  SorobanRpcPool: class {
    getNetwork = rpcMock.getNetwork;
    getTransaction = rpcMock.getTransaction;
    execute = rpcMock.execute;
  },
}));

import { inspectContract, inspectTransaction, isContractId, isTransactionHash } from './transactionViewer';

const contract = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const hash = 'a'.repeat(64);

beforeEach(() => {
  vi.resetAllMocks();
  rpcMock.getNetwork.mockResolvedValue({ passphrase: Networks.TESTNET });
});

describe('transaction viewer', () => {
  it('validates public identifiers', () => {
    expect(isContractId(contract)).toBe(true);
    expect(isContractId(hash)).toBe(false);
    expect(isTransactionHash(hash)).toBe(true);
    expect(isTransactionHash('invalid')).toBe(false);
  });

  it('reports missing transactions without claiming failure', async () => {
    rpcMock.getTransaction.mockResolvedValue({ status: 'NOT_FOUND', oldestLedger: 123 });
    expect(await inspectTransaction(hash)).toEqual({ status: 'NOT_FOUND', oldestLedger: 123 });
  });

  it('reports a missing contract instance', async () => {
    rpcMock.execute.mockResolvedValue({ entries: [], latestLedger: 456 });
    expect(await inspectContract(contract)).toEqual({ found: false, ledger: 456 });
  });

  it('refuses a mismatched network before querying ledger data', async () => {
    rpcMock.getNetwork.mockResolvedValue({ passphrase: Networks.PUBLIC });
    await expect(inspectTransaction(hash)).rejects.toThrow('Testnet');
    await expect(inspectContract(contract)).rejects.toThrow('Testnet');
    expect(rpcMock.getTransaction).not.toHaveBeenCalled();
    expect(rpcMock.execute).not.toHaveBeenCalled();
  });
});
