import { describe, expect, it } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';
import {
  DEFAULT_CONTRACT_ID,
  DEPLOYMENT_MANIFESTS,
  PactumClient,
  resolveDeployment,
} from '../src/index.js';

const ALT_VALID_CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const BAD_CHECKSUM_CONTRACT_ID = `${DEFAULT_CONTRACT_ID.slice(0, -1)}${DEFAULT_CONTRACT_ID.endsWith('E') ? 'F' : 'E'}`;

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
    expect(resolved.manifestVerified).toBe(false);
  });

  it('fails closed for null mainnet contract IDs and explicit mainnet overrides', () => {
    expect(DEPLOYMENT_MANIFESTS.mainnet.contracts.registry.contractId).toBeNull();
    expect(() => resolveDeployment('mainnet', 'registry')).toThrow(/artifact review/i);
    expect(() =>
      resolveDeployment('mainnet', 'registry', { overrideContractId: DEFAULT_CONTRACT_ID }),
    ).toThrow(/artifact review/i);
    expect(() => new PactumClient({ network: 'mainnet' })).toThrow(/artifact review/i);
    expect(
      () =>
        new PactumClient({
          network: 'mainnet',
          contractId: DEFAULT_CONTRACT_ID,
        }),
    ).toThrow(/artifact review/i);
  });

  it('allows explicitly unverified custom-network deployments without claiming manifest verification', () => {
    const client = new PactumClient({
      network: 'custom',
      rpcUrl: 'https://custom-rpc.example.invalid',
      networkPassphrase: Networks.TESTNET,
      contractId: ALT_VALID_CONTRACT_ID,
    });
    expect(client).toBeDefined();
  });

  it('keeps explicit non-mainnet overrides working with unverified provenance metadata', () => {
    const overridden = resolveDeployment('futurenet', 'registry', {
      overrideContractId: ALT_VALID_CONTRACT_ID,
    });
    expect(overridden.contractId).toBe(ALT_VALID_CONTRACT_ID);
    expect(overridden.source).toBe('override');
    expect(overridden.manifestVerified).toBe(false);
    expect(overridden.codeHash).toBeNull();
    expect(overridden.abiVersion).toBeNull();
    expect(overridden.abiHash).toBeNull();
    expect(overridden.artifactReview.status).toBe('unverified');
    expect(overridden.artifactReview.signedOff).toBe(false);
  });

  it('reuses pinned metadata when a non-mainnet override matches the pinned ID', () => {
    const matching = resolveDeployment('testnet', 'registry', {
      overrideContractId: DEFAULT_CONTRACT_ID,
    });
    expect(matching.contractId).toBe(DEFAULT_CONTRACT_ID);
    expect(matching.source).toBe('manifest');
    expect(matching.abiVersion).toBe('1.0.0');
  });

  it('rejects differing overrides when verification expectations are requested', () => {
    expect(() =>
      resolveDeployment('testnet', 'registry', {
        overrideContractId: ALT_VALID_CONTRACT_ID,
        requireSignedOff: true,
      }),
    ).toThrow(/not covered by the pinned manifest/i);
    expect(() =>
      resolveDeployment('testnet', 'registry', {
        overrideContractId: ALT_VALID_CONTRACT_ID,
        expectedAbiVersion: '1.0.0',
      }),
    ).toThrow(/not covered by the pinned manifest/i);
    expect(() =>
      resolveDeployment('testnet', 'registry', {
        overrideContractId: ALT_VALID_CONTRACT_ID,
        expectedCodeHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      }),
    ).toThrow(/not covered by the pinned manifest/i);
  });

  it('rejects invalid and bad-checksum contract IDs consistently', () => {
    expect(() =>
      resolveDeployment('testnet', 'registry', { overrideContractId: 'INVALID' }),
    ).toThrow(/valid checksummed/i);
    expect(() =>
      resolveDeployment('testnet', 'registry', { overrideContractId: BAD_CHECKSUM_CONTRACT_ID }),
    ).toThrow(/valid checksummed/i);
    expect(
      () =>
        new PactumClient({
          network: 'custom',
          rpcUrl: 'https://custom-rpc.example.invalid',
          networkPassphrase: Networks.TESTNET,
          contractId: BAD_CHECKSUM_CONTRACT_ID,
        }),
    ).toThrow(/valid checksummed/i);
  });

  it('enforces abiVersion, codeHash, and requireSignedOff checks on pinned IDs', () => {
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
