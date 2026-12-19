import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONTRACT_ID,
  DEPLOYMENT_MANIFESTS,
  PactumClient,
  resolveDeployment,
} from '../src/index.js';

describe('deployment manifest selection (PACT-052)', () => {
  it('derives DEFAULT_CONTRACT_ID from config/networks/testnet.json', () => {
    expect(DEFAULT_CONTRACT_ID).toBe(DEPLOYMENT_MANIFESTS.testnet.contracts.registry.contractId);
    expect(DEFAULT_CONTRACT_ID).toBe('CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E');
  });

  it('resolves pinned testnet registry deployment metadata', () => {
    const resolved = resolveDeployment('testnet', 'registry');
    expect(resolved.environment).toBe('testnet');
    expect(resolved.contractId).toBe(DEFAULT_CONTRACT_ID);
    expect(resolved.abiVersion).toBe('1.0.0');
    expect(resolved.abiHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(resolved.source).toBe('manifest');
  });

  it('excludes mainnet contract IDs until artifact review is signed off', () => {
    expect(DEPLOYMENT_MANIFESTS.mainnet.contracts.registry.contractId).toBeNull();
    expect(() => resolveDeployment('mainnet', 'registry')).toThrow(/artifact review/i);
    expect(() => new PactumClient({ network: 'mainnet' })).toThrow(/artifact review/i);
  });

  it('keeps explicit contractId overrides working for custom/pre-release callers', () => {
    const client = new PactumClient({
      network: 'mainnet',
      contractId: DEFAULT_CONTRACT_ID,
    });
    expect(client).toBeDefined();

    const overridden = resolveDeployment('futurenet', 'registry', {
      overrideContractId: DEFAULT_CONTRACT_ID,
    });
    expect(overridden.contractId).toBe(DEFAULT_CONTRACT_ID);
    expect(overridden.source).toBe('override');
  });

  it('enforces abiVersion, codeHash, and requireSignedOff checks', () => {
    expect(() =>
      resolveDeployment('testnet', 'registry', { expectedAbiVersion: '9.0.0' }),
    ).toThrow(/ABI version mismatch/i);
    expect(() =>
      resolveDeployment('testnet', 'registry', {
        expectedCodeHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      }),
    ).toThrow(/code hash mismatch/i);
    expect(() =>
      resolveDeployment('testnet', 'registry', { requireSignedOff: true }),
    ).toThrow(/signed-off artifact review/i);
  });

  it('fails closed when futurenet has no pinned registry contract ID', () => {
    expect(() => resolveDeployment('futurenet', 'registry')).toThrow(/No 'registry' contract ID/i);
    expect(() => new PactumClient({ network: 'futurenet' })).toThrow(/No 'registry' contract ID/i);
  });
});
