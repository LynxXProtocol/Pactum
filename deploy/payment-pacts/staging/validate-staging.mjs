#!/usr/bin/env node
/**
 * validate-staging.mjs — fail-closed guard for the PACT-133 staging stack.
 *
 * Staging must never silently become a second production: it runs the real
 * dependencies in isolation against pinned testnet configuration, with
 * staging-only credentials and data stores. This validator runs before
 * bring-up and rejects:
 *
 * - mainnet configuration anywhere in the env file or compose file
 *   (mainnet passphrase, PACTUM_NETWORK other than testnet, mainnet RPC);
 * - missing required variables or unchanged CHANGE_ME placeholders;
 * - production-shaped database names / credentials reused for staging;
 * - unpinned container images (`:latest` or no tag);
 * - a compose file missing any required service (API, UI, indexer worker,
 *   DB, object storage, migration) or the staging isolation prefix.
 *
 * Usage:
 *   node deploy/payment-pacts/staging/validate-staging.mjs --env .env.staging
 *   node deploy/payment-pacts/staging/validate-staging.mjs \
 *     --env .env.staging --compose deploy/payment-pacts/staging/docker-compose.staging.yml
 *
 * Exit code 0 means the staging configuration is safe to bring up.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUIRED_ENV_VARS = [
  'STAGING_DB_USER',
  'STAGING_DB_PASSWORD',
  'STAGING_DB_NAME',
  'STAGING_OBJECT_STORAGE_USER',
  'STAGING_OBJECT_STORAGE_PASSWORD',
  'STAGING_EVIDENCE_BUCKET',
  'STAGING_SOROBAN_CONTRACT_ID',
];

export const REQUIRED_SERVICES = [
  'postgres',
  'redis',
  'object-storage',
  'migrate',
  'backend',
  'indexer',
  'frontend',
];

const MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

/** Parse a dotenv-style file into a plain object. */
export function parseEnv(content) {
  const env = {};
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

/**
 * Validate staging env + compose contents. Returns a list of problems;
 * an empty list means the configuration is safe to bring up.
 */
export function validateStaging({ envContent, composeContent }) {
  const problems = [];
  const env = parseEnv(envContent);

  for (const name of REQUIRED_ENV_VARS) {
    const value = env[name];
    if (value === undefined || value === '') {
      problems.push(`missing required variable ${name}`);
    } else if (value.includes('CHANGE_ME')) {
      problems.push(`${name} still contains the CHANGE_ME placeholder`);
    }
  }

  // Testnet-only: reject mainnet markers anywhere they could sneak in.
  const combined = `${envContent}\n${composeContent}`;
  if (combined.includes(MAINNET_PASSPHRASE)) {
    problems.push('mainnet network passphrase found; staging is testnet-only');
  }
  if (/PACTUM_NETWORK\s*[:=]\s*['"]?(?!testnet\b)[A-Za-z]+/.test(combined)) {
    problems.push('PACTUM_NETWORK is set to something other than testnet');
  }
  if (/soroban-mainnet|mainnet\.stellar|horizon\.stellar\.org(?!.*testnet)/.test(envContent)) {
    problems.push('mainnet RPC/Horizon endpoint found in the staging env file');
  }
  if (!composeContent.includes(TESTNET_PASSPHRASE)) {
    problems.push('compose file does not pin the testnet network passphrase');
  }

  // Credential/data-store separation from production defaults.
  if (env.STAGING_DB_NAME && !/staging/i.test(env.STAGING_DB_NAME)) {
    problems.push(`STAGING_DB_NAME "${env.STAGING_DB_NAME}" does not identify a staging database`);
  }
  if (env.STAGING_DB_USER === 'postgres') {
    problems.push('STAGING_DB_USER reuses the production default superuser name');
  }
  if (
    env.STAGING_DB_PASSWORD &&
    env.STAGING_OBJECT_STORAGE_PASSWORD &&
    env.STAGING_DB_PASSWORD === env.STAGING_OBJECT_STORAGE_PASSWORD
  ) {
    problems.push('database and object-storage passwords must be distinct staging secrets');
  }
  if (env.STAGING_SOROBAN_CONTRACT_ID && !/^C[A-Z2-7]{55}$/.test(env.STAGING_SOROBAN_CONTRACT_ID)) {
    problems.push('STAGING_SOROBAN_CONTRACT_ID is not a valid Soroban contract id (C...)');
  }

  // Required services and staging isolation.
  for (const service of REQUIRED_SERVICES) {
    if (!new RegExp(`^ {2}${service}:`, 'm').test(composeContent)) {
      problems.push(`compose file is missing required service "${service}"`);
    }
  }
  if (!composeContent.includes('pactum-staging')) {
    problems.push('compose file does not use the pactum-staging isolation prefix');
  }

  // Pinned images only.
  for (const match of composeContent.matchAll(/^\s+image:\s*(\S+)\s*$/gm)) {
    const image = match[1];
    const tag = image.includes(':') ? image.slice(image.lastIndexOf(':') + 1) : '';
    if (!tag || tag === 'latest') {
      problems.push(`image "${image}" is not pinned to an exact tag`);
    }
  }

  return problems;
}

function main(argv) {
  const args = argv.slice(2);
  const option = (name, fallback) => {
    const index = args.indexOf(name);
    return index === -1 ? fallback : args[index + 1];
  };
  const here = path.dirname(fileURLToPath(import.meta.url));
  const envPath = option('--env', '.env.staging');
  const composePath = option('--compose', path.join(here, 'docker-compose.staging.yml'));

  let envContent;
  let composeContent;
  try {
    envContent = fs.readFileSync(envPath, 'utf8');
  } catch {
    console.error(`[staging] env file not found: ${envPath}`);
    console.error('[staging] copy .env.staging.example to .env.staging and fill it in first');
    return 1;
  }
  try {
    composeContent = fs.readFileSync(composePath, 'utf8');
  } catch {
    console.error(`[staging] compose file not found: ${composePath}`);
    return 1;
  }

  const problems = validateStaging({ envContent, composeContent });
  if (problems.length > 0) {
    console.error('[staging] validation failed (fail closed, do not bring up):');
    for (const problem of problems) console.error(`  - ${problem}`);
    return 1;
  }
  console.log('[staging] validation passed: testnet-pinned, staging-isolated, images pinned');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exit(main(process.argv));
}
