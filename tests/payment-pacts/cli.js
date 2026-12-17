#!/usr/bin/env node
import { parseArgs } from 'node:util';

import {
  DATA_FILENAME,
  MANIFEST_FILENAME,
  SUPPORTED_NETWORKS,
  SUPPORTED_STATUSES,
  verifyFixtures,
  writeFixtures,
} from './fixtures.js';

const USAGE = `Usage: node cli.js <generate|check> [options]

Commands:
  generate [--out <dir>] [--network <network>]   Create or update fixtures (default: testnet)
  check [--out <dir>] [--network <network>]      Verify fixtures match the canonical output
  help                                           Show this help

Options:
  -o, --out <dir>        Fixture output directory (required)
      --network <name>   ${SUPPORTED_NETWORKS.join(' or ')} (default: testnet)
      --json             Print a machine-readable summary
  -h, --help             Show this help

Exit codes:
  0  Success
  1  Fixture or validation failure (unrelated data, drift, unsupported network, write error)
  2  Usage error

States: ${SUPPORTED_STATUSES.join(', ')}`;

function usageError(message) {
  process.stderr.write(`${message}\n\n${USAGE}\n`);
  process.exitCode = 2;
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function main() {
  let parsed;

  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        out: { type: 'string', short: 'o' },
        network: { type: 'string', default: 'testnet' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    usageError(error.message);
    return;
  }

  const [command, ...extra] = parsed.positionals;

  if (parsed.values.help || command === 'help') {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = 0;
    return;
  }

  if (!command || extra.length > 0) {
    usageError(command ? `Unknown command: ${command}` : 'Missing command.');
    return;
  }

  const { out, network, json } = parsed.values;

  if (!out) {
    usageError('Missing required option: --out <dir>.');
    return;
  }

  try {
    if (command === 'generate') {
      const result = await writeFixtures({ network, outDir: out });
      if (json) {
        printJson({ ok: true, command, ...result });
      } else {
        const action = result.changed ? 'Updated' : 'Verified';
        process.stdout.write(
          `${action} ${result.fixtureCount} fixtures for ${network} (fingerprint ${result.networkFingerprint}).\n`,
        );
        process.stdout.write(`Managed files: ${DATA_FILENAME}, ${MANIFEST_FILENAME}\n`);
        process.stdout.write(
          `Preserved ${result.preserved.length} unrelated file(s): ${
            result.preserved.join(', ') || 'none'
          }\n`,
        );
        process.stdout.write(`States: ${result.statuses.join(', ')}\n`);
      }
      return;
    }

    if (command === 'check') {
      const result = await verifyFixtures({ network, outDir: out });
      if (json) {
        printJson({ ok: true, command, ...result });
      } else {
        process.stdout.write(
          `OK: ${result.fixtureCount} fixtures match the canonical output for ${network} (fingerprint ${result.networkFingerprint}).\n`,
        );
        process.stdout.write(`States: ${result.statuses.join(', ')}\n`);
      }
      return;
    }

    usageError(`Unknown command: ${command}`);
  } catch (error) {
    const code = error?.code ?? 'ERROR';
    const message = error?.message ?? String(error);
    if (json) {
      process.stderr.write(`${JSON.stringify({ ok: false, command, code, message })}\n`);
    } else {
      process.stderr.write(`ERROR [${code}]: ${message}\n`);
    }
    process.exitCode = 1;
  }
}

await main();
