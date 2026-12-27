import { describe, expect, it } from 'vitest';
import {
  buildExplorerLink,
  explorerNetworkDisplayName,
  explorerNetworkFromPassphrase,
  getTrustedExplorerBaseUrl,
  isValidAccountAddress,
  isValidContractAddress,
  validateTransactionHash,
} from './explorerLinks';

const CONTRACT_ID = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const ACCOUNT_ID = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const TX_HASH = 'ab'.repeat(32);

describe('network-safe explorer links', () => {
  it('generates links from trusted manifests for each supported network', () => {
    expect(getTrustedExplorerBaseUrl('testnet')).toBe('https://stellar.expert/explorer/testnet');
    expect(getTrustedExplorerBaseUrl('mainnet')).toBe('https://stellar.expert/explorer/public');
    expect(getTrustedExplorerBaseUrl('futurenet')).toBe('https://stellar.expert/explorer/futurenet');
    expect(getTrustedExplorerBaseUrl('local')).toBeNull();

    expect(buildExplorerLink({ network: 'testnet', target: 'tx', id: TX_HASH })).toEqual({
      state: 'ready',
      url: `https://stellar.expert/explorer/testnet/tx/${TX_HASH}`,
      network: 'testnet',
      target: 'tx',
      id: TX_HASH,
    });
    expect(buildExplorerLink({ network: 'mainnet', target: 'tx', id: TX_HASH })).toMatchObject({
      state: 'ready',
      url: `https://stellar.expert/explorer/public/tx/${TX_HASH}`,
    });
    expect(buildExplorerLink({ network: 'futurenet', target: 'contract', id: CONTRACT_ID })).toMatchObject({
      state: 'ready',
      url: `https://stellar.expert/explorer/futurenet/contract/${CONTRACT_ID}`,
    });
    expect(buildExplorerLink({ network: 'testnet', target: 'account', id: ACCOUNT_ID })).toMatchObject({
      state: 'ready',
      url: `https://stellar.expert/explorer/testnet/account/${ACCOUNT_ID}`,
    });
  });

  it('returns unknown state without a fabricated link for unsupported networks and local sandbox', () => {
    for (const network of ['unknown', 'public', '', null, undefined, 'constructor', '__proto__']) {
      const result = buildExplorerLink({ network, target: 'tx', id: TX_HASH });
      expect(result.state).toBe('unknown');
      if (result.state === 'unknown') expect(result.reason).toBe('unknown-network');
      expect('url' in result).toBe(false);
    }
    const local = buildExplorerLink({ network: 'local', target: 'tx', id: TX_HASH });
    expect(local.state).toBe('unknown');
    if (local.state === 'unknown') expect(local.reason).toBe('explorer-unavailable');
    expect('url' in local).toBe(false);
  });

  it('returns pending state without a link when the identifier is not available yet', () => {
    for (const id of [null, undefined, '', '   ', 'pending', 'PENDING']) {
      const result = buildExplorerLink({ network: 'testnet', target: 'tx', id });
      expect(result).toEqual({
        state: 'pending',
        message: 'Transaction pending — no explorer link yet.',
      });
      expect('url' in result).toBe(false);
    }
  });

  it('rejects malformed hashes and addresses instead of generating a link', () => {
    for (const hash of ['bad', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), `0x${'a'.repeat(64)}`]) {
      const result = buildExplorerLink({ network: 'testnet', target: 'tx', id: hash });
      expect(result.state).toBe('unknown');
      if (result.state === 'unknown') expect(result.reason).toBe('invalid-identifier');
      expect('url' in result).toBe(false);
    }
    // Uppercase hex is normalized to a valid link.
    expect(validateTransactionHash('AB'.repeat(32))).toBe(TX_HASH);
    expect(validateTransactionHash('bad')).toBeNull();

    const badChecksumContract = `${CONTRACT_ID.slice(0, -1)}D`;
    const badChecksumAccount = `${ACCOUNT_ID.slice(0, -1)}B`;
    expect(isValidContractAddress(CONTRACT_ID)).toBe(true);
    expect(isValidContractAddress(badChecksumContract)).toBe(false);
    expect(isValidContractAddress(ACCOUNT_ID)).toBe(false);
    expect(isValidAccountAddress(ACCOUNT_ID)).toBe(true);
    expect(isValidAccountAddress(badChecksumAccount)).toBe(false);
    expect(isValidAccountAddress(CONTRACT_ID)).toBe(false);

    expect(buildExplorerLink({ network: 'testnet', target: 'contract', id: badChecksumContract }).state).toBe('unknown');
    expect(buildExplorerLink({ network: 'testnet', target: 'contract', id: ACCOUNT_ID }).state).toBe('unknown');
    expect(buildExplorerLink({ network: 'testnet', target: 'account', id: CONTRACT_ID }).state).toBe('unknown');
  });

  it('maps passphrases to trusted networks and provides display names', () => {
    expect(explorerNetworkFromPassphrase('Test SDF Network ; September 2015')).toBe('testnet');
    expect(explorerNetworkFromPassphrase('Public Global Stellar Network ; September 2015')).toBe('mainnet');
    expect(explorerNetworkFromPassphrase('Test SDF Future Network ; October 2022')).toBe('futurenet');
    expect(explorerNetworkFromPassphrase('Standalone Network ; February 2017')).toBe('local');
    expect(explorerNetworkFromPassphrase('Custom Network')).toBeNull();
    expect(explorerNetworkFromPassphrase(null)).toBeNull();
    expect(explorerNetworkDisplayName('testnet')).toBe('Stellar Testnet');
    expect(explorerNetworkDisplayName('mainnet')).toBe('Stellar Mainnet');
  });
});
