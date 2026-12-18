import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv, validateStaging } from './validate-staging.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const composeContent = fs.readFileSync(path.join(here, 'docker-compose.staging.yml'), 'utf8');
const exampleEnv = fs.readFileSync(path.join(here, '.env.staging.example'), 'utf8');

// The example with placeholders replaced by staging-only values.
const validEnv = exampleEnv
  .replaceAll('CHANGE_ME_staging_only', 'staging-only-secret-1')
  .replace(
    'STAGING_OBJECT_STORAGE_PASSWORD=staging-only-secret-1',
    'STAGING_OBJECT_STORAGE_PASSWORD=staging-only-secret-2',
  )
  .replace(
    'CHANGE_ME_testnet_contract_id',
    'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E',
  );

describe('validateStaging', () => {
  it('accepts the shipped compose file with a filled-in staging env', () => {
    assert.deepEqual(validateStaging({ envContent: validEnv, composeContent }), []);
  });

  it('rejects the untouched example env (placeholders)', () => {
    const problems = validateStaging({ envContent: exampleEnv, composeContent });
    assert.ok(problems.some((problem) => problem.includes('CHANGE_ME')));
  });

  it('rejects a mainnet passphrase anywhere in the configuration', () => {
    const envContent = `${validEnv}\nSOROBAN_NETWORK_PASSPHRASE=Public Global Stellar Network ; September 2015\n`;
    const problems = validateStaging({ envContent, composeContent });
    assert.ok(problems.some((problem) => problem.includes('mainnet network passphrase')));
  });

  it('rejects PACTUM_NETWORK other than testnet', () => {
    const problems = validateStaging({
      envContent: `${validEnv}\nPACTUM_NETWORK=mainnet\n`,
      composeContent,
    });
    assert.ok(problems.some((problem) => problem.includes('PACTUM_NETWORK')));
  });

  it('rejects missing required variables', () => {
    const envContent = validEnv.replace(/^STAGING_DB_PASSWORD=.*$/m, '');
    const problems = validateStaging({ envContent, composeContent });
    assert.ok(problems.some((problem) => problem.includes('STAGING_DB_PASSWORD')));
  });

  it('rejects production-shaped database identity', () => {
    const envContent = validEnv
      .replace('STAGING_DB_NAME=pactum_staging', 'STAGING_DB_NAME=pactum_timeseries')
      .replace('STAGING_DB_USER=pactum_staging', 'STAGING_DB_USER=postgres');
    const problems = validateStaging({ envContent, composeContent });
    assert.ok(problems.some((problem) => problem.includes('staging database')));
    assert.ok(problems.some((problem) => problem.includes('superuser')));
  });

  it('rejects shared secrets and malformed contract ids', () => {
    const envContent = validEnv
      .replace(
        'STAGING_OBJECT_STORAGE_PASSWORD=staging-only-secret-2',
        'STAGING_OBJECT_STORAGE_PASSWORD=staging-only-secret-1',
      )
      .replace(/STAGING_SOROBAN_CONTRACT_ID=.*/, 'STAGING_SOROBAN_CONTRACT_ID=not-a-contract');
    const problems = validateStaging({ envContent, composeContent });
    assert.ok(problems.some((problem) => problem.includes('distinct staging secrets')));
    assert.ok(problems.some((problem) => problem.includes('contract id')));
  });

  it('rejects unpinned images and missing services in the compose file', () => {
    const brokenCompose = composeContent
      .replace('redis:7.4.12-alpine', 'redis:latest')
      .replace(/^ {2}indexer:/m, '  indexer-disabled:');
    const problems = validateStaging({ envContent: validEnv, composeContent: brokenCompose });
    assert.ok(problems.some((problem) => problem.includes('not pinned')));
    assert.ok(problems.some((problem) => problem.includes('missing required service "indexer"')));
  });
});

describe('parseEnv', () => {
  it('parses values, quotes, and comments', () => {
    assert.deepEqual(parseEnv('# comment\nA=1\nB="two words"\nC=\n'), {
      A: '1',
      B: 'two words',
      C: '',
    });
  });
});
