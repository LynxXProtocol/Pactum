import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  EnvironmentManifestError,
  TESTNET_CANONICAL_CONTRACT_ID,
  TESTNET_USDC_ISSUER,
  formatManifestError,
  formatRedactedManifest,
  hasNetworkConfiguration,
  loadNetworkManifest,
  parseAssetIdentifier,
  redactUrl,
  toRedactedDiagnostics,
} from './index';
import type { NetworkManifest } from './types';

const FIXTURE_DIR = path.join(process.cwd(), 'tests', 'fixtures', 'networks');

function fixture(name: string): NodeJS.ProcessEnv {
  return JSON.parse(readFileSync(path.join(FIXTURE_DIR, name), 'utf8')) as NodeJS.ProcessEnv;
}

function expectFailure(env: NodeJS.ProcessEnv): EnvironmentManifestError {
  try {
    loadNetworkManifest({ env });
  } catch (error) {
    assert.ok(error instanceof EnvironmentManifestError, 'expected EnvironmentManifestError');
    return error;
  }
  assert.fail('expected manifest validation to fail');
}

function codes(error: EnvironmentManifestError): string[] {
  return error.issues.map((issue) => issue.code);
}

function fields(error: EnvironmentManifestError): string[] {
  return error.issues.map((issue) => issue.field);
}

describe('validated environment manifests (PACT-018)', () => {
  it('loads a valid testnet manifest and defaults', () => {
    const manifest = loadNetworkManifest({ env: fixture('valid-testnet.json') });
    assert.equal(manifest.mode, 'testnet');
    assert.equal(manifest.contractId, TESTNET_CANONICAL_CONTRACT_ID);
    assert.equal(manifest.networkPassphrase, 'Test SDF Network ; September 2015');
    assert.equal(manifest.rpcUrl, 'https://soroban-testnet.stellar.org:443');
    assert.equal(manifest.apiId, 'pactum-api');
    assert.deepEqual(
      manifest.assets.map((asset) => asset.raw),
      ['native', `USDC:${TESTNET_USDC_ISSUER}`],
    );
    assert.deepEqual(manifest.providers, ['soroban-rpc', 'horizon']);
  });

  it('loads a valid mainnet manifest', () => {
    const manifest = loadNetworkManifest({ env: fixture('valid-mainnet.json') });
    assert.equal(manifest.mode, 'mainnet');
    assert.equal(manifest.apiBaseUrl, 'https://api.pactum.example');
    assert.equal(manifest.apiId, 'pactum-mainnet-api');
    assert.deepEqual(manifest.providers, ['soroban-rpc', 'oracle']);
  });

  it('infers the mode from a known passphrase when PACTUM_NETWORK is omitted', () => {
    const env = fixture('valid-testnet.json');
    delete env.PACTUM_NETWORK;
    const manifest = loadNetworkManifest({ env });
    assert.equal(manifest.mode, 'testnet');
  });

  it('accepts the standalone local sandbox passphrase in local mode', () => {
    const manifest = loadNetworkManifest({
      env: {
        PACTUM_NETWORK: 'local',
        SOROBAN_RPC_URL: 'http://soroban:8000/soroban/rpc',
        SOROBAN_NETWORK_PASSPHRASE: 'Standalone Network ; February 2017',
        SOROBAN_CONTRACT_ID: `C${'B'.repeat(55)}`,
      },
    });
    assert.equal(manifest.mode, 'local');
    assert.deepEqual(manifest.assets.map((asset) => asset.raw), ['native']);
    assert.deepEqual(manifest.providers, ['soroban-rpc']);
  });

  it('fails closed on wrong-network RPC and passphrase settings', () => {
    const error = expectFailure(fixture('wrong-network-rpc.json'));
    assert.ok(codes(error).includes('network_passphrase_mismatch'));
    assert.ok(codes(error).includes('rpc_network_mismatch'));
    assert.ok(fields(error).includes('SOROBAN_RPC_URL'));
    assert.ok(fields(error).includes('SOROBAN_NETWORK_PASSPHRASE'));
  });

  it('fails closed when the canonical testnet contract is used in mainnet mode', () => {
    const error = expectFailure(fixture('wrong-network-contract.json'));
    assert.deepEqual(codes(error), ['contract_network_mismatch']);
    assert.ok(error.message.includes('contract_network_mismatch'));
  });

  it('fails closed when an asset issuer belongs to another network', () => {
    const error = expectFailure(fixture('wrong-network-asset.json'));
    assert.deepEqual(codes(error), ['asset_network_mismatch']);
    assert.ok(fields(error).includes('PACTUM_ASSET_IDENTIFIERS'));
  });

  it('fails closed when required variables are missing', () => {
    const error = expectFailure(fixture('missing-variable.json'));
    const missingFields = error.issues
      .filter((issue) => issue.code === 'missing_variable')
      .map((issue) => issue.field);
    assert.deepEqual(missingFields.sort(), [
      'SOROBAN_CONTRACT_ID',
      'SOROBAN_NETWORK_PASSPHRASE',
    ]);
  });

  it('fails closed when no network settings are provided at all', () => {
    const error = expectFailure({});
    assert.ok(codes(error).includes('missing_variable'));
    assert.ok(fields(error).includes('PACTUM_NETWORK'));
    assert.ok(fields(error).includes('SOROBAN_RPC_URL'));
    assert.ok(fields(error).includes('SOROBAN_CONTRACT_ID'));
  });

  it('rejects invalid identifiers, unknown providers, and embedded credentials', () => {
    const error = expectFailure(fixture('invalid-identifiers.json'));
    assert.ok(codes(error).includes('invalid_identifier'));
    assert.ok(codes(error).includes('unknown_provider'));
    assert.ok(fields(error).includes('SOROBAN_RPC_URL'));
    assert.ok(fields(error).includes('SOROBAN_CONTRACT_ID'));
    assert.ok(fields(error).includes('PACTUM_API_ID'));
    assert.ok(fields(error).includes('PACTUM_API_BASE_URL'));
    assert.ok(fields(error).includes('PACTUM_ASSET_IDENTIFIERS'));
    assert.ok(fields(error).includes('PACTUM_PROVIDERS'));

    const serialized = formatManifestError(error);
    assert.ok(!serialized.includes('super-secret-rpc-password'));
    assert.ok(!serialized.includes('secret-query-token'));
  });

  it('rejects unknown network modes and invalid ports', () => {
    const env = fixture('valid-testnet.json');
    env.PACTUM_NETWORK = 'staging';
    env.PORT = '70000';
    const error = expectFailure(env);
    assert.ok(codes(error).includes('unknown_network_mode'));
    assert.ok(codes(error).includes('invalid_identifier'));
    assert.ok(fields(error).includes('PORT'));
  });

  it('allows a custom RPC host only with the explicit override, still enforcing passphrase', () => {
    const custom = {
      ...fixture('valid-testnet.json'),
      SOROBAN_RPC_URL: 'https://rpc.internal.example/soroban',
    };
    assert.throws(() => loadNetworkManifest({ env: custom }));
    const manifest = loadNetworkManifest({
      env: { ...custom, PACTUM_ALLOW_CUSTOM_RPC: 'true' },
    });
    assert.equal(manifest.rpcUrl, 'https://rpc.internal.example/soroban');

    const wrongPassphrase = expectFailure({
      ...custom,
      PACTUM_ALLOW_CUSTOM_RPC: 'true',
      SOROBAN_NETWORK_PASSPHRASE: 'Public Global Stellar Network ; September 2015',
    });
    assert.ok(codes(wrongPassphrase).includes('network_passphrase_mismatch'));
  });

  it('rejects empty asset and provider lists', () => {
    const env = fixture('valid-testnet.json');
    env.PACTUM_ASSET_IDENTIFIERS = ' , ';
    env.PACTUM_PROVIDERS = '';
    const error = expectFailure(env);
    assert.equal(
      error.issues.filter((issue) => issue.field === 'PACTUM_ASSET_IDENTIFIERS').length,
      1,
    );
  });

  it('parses asset identifiers deterministically', () => {
    assert.deepEqual(parseAssetIdentifier('native'), {
      raw: 'native',
      code: 'XLM',
      issuer: null,
    });
    assert.deepEqual(parseAssetIdentifier(`usdc:${TESTNET_USDC_ISSUER}`), {
      raw: `USDC:${TESTNET_USDC_ISSUER}`,
      code: 'USDC',
      issuer: TESTNET_USDC_ISSUER,
    });
    assert.equal(parseAssetIdentifier('USDC'), null);
    assert.equal(parseAssetIdentifier(`USDC:${TESTNET_USDC_ISSUER}:extra`), null);
  });

  it('redacts URL credentials, query strings, and secret environment values', () => {
    assert.equal(
      redactUrl('https://user:pass@rpc.example/path?api_key=abc#frag'),
      'https://rpc.example/path',
    );
    assert.equal(redactUrl('not a url'), '<invalid-url>');

    const manifest: NetworkManifest = {
      mode: 'testnet',
      networkPassphrase: 'Test SDF Network ; September 2015',
      rpcUrl: 'https://admin:topsecret@rpc.example/v1?token=query-secret',
      contractId: TESTNET_CANONICAL_CONTRACT_ID,
      apiId: 'pactum-api',
      apiBaseUrl: 'https://api.example?key=base-secret',
      assets: [{ raw: 'native', code: 'XLM', issuer: null }],
      providers: ['soroban-rpc'],
    };
    const env: NodeJS.ProcessEnv = {
      SOROBAN_RPC_URL: manifest.rpcUrl,
      ORACLE_PRIVATE_KEY: 'S_SUPER_PRIVATE_KEY_VALUE',
      PACTUM_NETWORK: 'testnet',
    };

    const diagnostics = toRedactedDiagnostics(manifest, env);
    assert.equal(diagnostics.rpcUrl, 'https://rpc.example/v1');
    assert.equal(diagnostics.apiBaseUrl, 'https://api.example');
    assert.ok(diagnostics.configuredEnv.includes('ORACLE_PRIVATE_KEY (redacted)'));
    assert.ok(!JSON.stringify(diagnostics).includes('topsecret'));
    assert.ok(!JSON.stringify(diagnostics).includes('query-secret'));
    assert.ok(!JSON.stringify(diagnostics).includes('base-secret'));
    assert.ok(!JSON.stringify(diagnostics).includes('S_SUPER_PRIVATE_KEY_VALUE'));
    assert.ok(!formatRedactedManifest(manifest, env).includes('topsecret'));
  });

  it('detects whether any network configuration is present', () => {
    assert.equal(hasNetworkConfiguration({}), false);
    assert.equal(hasNetworkConfiguration({ SOROBAN_RPC_URL: 'https://x' }), true);
    assert.equal(hasNetworkConfiguration({ PACTUM_NETWORK: 'testnet' }), true);
  });
});
