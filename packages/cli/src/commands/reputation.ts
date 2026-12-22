import { Command } from 'commander';
import chalk from 'chalk';
import { StrKey } from '@stellar/stellar-sdk';
import { PactumClient, PaidHistoryClient, PaidHistoryError, getPublicReceiptExplorerLinks } from '@pactum/sdk';
import { getStoredCredentials } from '../config.js';
import {
  LEGACY_SCORE_MODELS,
  computeDeterministicReputation,
  labelLegacyScore,
} from '../../../domain/src/reputation.js';

/**
 * @deprecated Legacy CLI-only weighted score (`legacy-cli-outcomes-v0`).
 * Retained for backwards compatibility and explicitly labeled as legacy; do not
 * equate with `pact-118.v1` deterministic rates or `pact-005.v1` paid-history eligibility.
 */
export function calculateTrustScore(fulfilled: number, late: number, breached: number): number {
  const total = fulfilled + late + breached;
  if (total === 0) return 50; // Neutral baseline for new address
  // Weighted score: Fulfilled = 1.0, Late = 0.5, Breached = 0.0
  const score = ((fulfilled * 1.0 + late * 0.5) / total) * 100;
  return Math.round(score);
}

export function formatTrustScoreBadge(score: number): string {
  if (score >= 80) return chalk.bgGreen.bold.black(` ${score} / 100 (High Trust) `);
  if (score >= 50) return chalk.bgYellow.bold.black(` ${score} / 100 (Neutral / Fair) `);
  return chalk.bgRed.bold.white(` ${score} / 100 (Low Trust / High Risk) `);
}

export function createReputationCommand(): Command {
  const repCmd = new Command('reputation').description(
    'Query on-chain reputation scores and fulfillment history',
  );

  repCmd
    .command('get')
    .description('Fetches reputation (legacy on-chain counters by default) or paid-history profile')
    .argument('[address]', 'Stellar public address (starts with G, 56 characters)')
    .option('-n, --network <network>', 'Stellar network (testnet, standalone, mainnet)')
    .option('--rpc-url <url>', 'Custom Soroban RPC URL')
    .option('--contract-id <id>', 'Custom Pactum Registry Contract ID')
    .option('--api-url <url>', 'Backend API URL for paid-history and legacy fallback')
    .option('--history <type>', 'History type: legacy (default) or paid')
    .option('--json', 'Output results as JSON')
    .action(
      async (
        targetAddress: string | undefined,
        options: {
          network?: string;
          rpcUrl?: string;
          contractId?: string;
          apiUrl?: string;
          history?: string;
          json?: boolean;
        },
      ) => {
        let address = targetAddress?.trim();
        const creds = getStoredCredentials();

        // If no address passed, attempt to use stored auth address
        if (!address) {
          if (creds.address) {
            address = creds.address;
          } else {
            const errorMsg =
              'No address specified and no authenticated account found. Provide an address: `pactum reputation get <address>`';
            if (options.json) {
              console.error(JSON.stringify({ error: errorMsg }, null, 2));
              process.exitCode = 1;
              return;
            }
            console.error(chalk.red(`\n✖ Error: ${errorMsg}\n`));
            process.exitCode = 1;
            return;
          }
        }

        // Address validation
        if (!StrKey.isValidEd25519PublicKey(address)) {
          const errorMsg = `Invalid Stellar public key: "${address}". Must be a valid 56-character G... address.`;
          if (options.json) {
            console.error(JSON.stringify({ error: errorMsg }, null, 2));
            process.exitCode = 1;
            return;
          }
          console.error(chalk.red(`\n✖ Error: ${errorMsg}\n`));
          process.exitCode = 1;
          return;
        }

        const network = options.network ?? creds.network ?? 'testnet';
        const historyType = (options.history ?? 'legacy').toLowerCase();
        const apiBase = (options.apiUrl || process.env.PACTUM_API_URL || 'http://localhost:3000').replace(/\/$/, '');

        if (historyType !== 'paid' && historyType !== 'legacy') {
          const errorMsg = `Invalid --history "${options.history}". Use "paid" or "legacy".`;
          if (options.json) { console.error(JSON.stringify({ error: errorMsg }, null, 2)); }
          else { console.error(chalk.red(`\n✖ Error: ${errorMsg}\n`)); }
          process.exitCode = 1;
          return;
        }

        if (historyType === 'legacy') {
          try {
            const client = new PactumClient({
              network: network as any,
              rpcUrl: options.rpcUrl,
              contractId: options.contractId,
            });

            const reputation = await client.getReputation(address);
            const fulfilled = Number(reputation.fulfilledCount);
            const late = Number(reputation.lateCount);
            const breached = Number(reputation.breachedCount);
            const deterministic = computeDeterministicReputation({ fulfilled, late, breached });
            const total = deterministic.sampleSize;
            const score = calculateTrustScore(fulfilled, late, breached);
            const legacyScore = labelLegacyScore(
              LEGACY_SCORE_MODELS.CLI_OUTCOMES,
              score,
              deterministic.sampleSize,
            );

            if (options.json) {
              console.log(JSON.stringify({
                address,
                network,
                policyVersion: deterministic.policyVersion,
                sampleSize: deterministic.sampleSize,
                ratesBasisPoints: deterministic.ratesBasisPoints,
                ratesPercent: deterministic.ratesPercent,
                score,
                legacyScore,
                reputation: { fulfilled, late, breached, total },
                historyType: 'legacy',
                source: 'on-chain',
              }, null, 2));
              return;
            }

            console.log(chalk.bold.cyan('\n  Pactum Trust Layer — Legacy Reputation (on-chain)\n'));
            console.log(chalk.yellow('  Legacy view: raw outcome counters/legacy score. Not paid-history eligibility (pact-005.v1).'));
            console.log(`  ${chalk.gray('Target Address:')}   ${chalk.bold.white(address)}`);
            console.log(`  ${chalk.gray('Network:')}          ${chalk.magenta(network)}`);
            console.log(`  ${chalk.gray('History Type:')}     ${chalk.cyan('legacy (on-chain counters)')}`);
            console.log(`  ${chalk.gray('Policy Version:')}   ${chalk.cyan(deterministic.policyVersion)}`);
            console.log(`  ${chalk.gray('Sample Size:')}      ${chalk.bold(deterministic.sampleSize)} commitments`);
            console.log(`  ${chalk.gray('On-Time Rate:')}     ${chalk.bold(`${deterministic.ratesPercent.onTimePercent}%`)} (${deterministic.ratesBasisPoints.onTimeRateBps} bps)`);
            console.log(`  ${chalk.gray('Legacy Score:')}     ${formatTrustScoreBadge(score)} ${chalk.dim(`[${legacyScore.model}]`)}\n`);
            console.log(chalk.bold('  Fulfillment Breakdown:'));
            console.log(`    ${chalk.green('✔ Fulfilled:')}    ${chalk.bold(fulfilled)} commitments`);
            console.log(`    ${chalk.yellow('▲ Late:')}         ${chalk.bold(late)} commitments`);
            console.log(`    ${chalk.red('✖ Breached:')}     ${chalk.bold(breached)} commitments`);
            console.log(`    ${chalk.gray('━ Total Volume:')}  ${chalk.bold(total)} historical commitments\n`);
          } catch (error: any) {
            try {
              const res = await fetch(`${apiBase}/reputation/${address}`);
              if (res.ok) {
                const data = (await res.json()) as Record<string, unknown>;
                const fulfilled = Number(data.fulfilledCommitments ?? data.fulfilled ?? 0);
                const late = Number(data.lateCommitments ?? data.late ?? 0);
                const breached = Number(data.breachedCommitments ?? data.breached ?? 0);
                const total = fulfilled + late + breached;
                const score = calculateTrustScore(fulfilled, late, breached);
                if (options.json) {
                  console.log(JSON.stringify({ address, network, historyType: 'legacy', source: 'backend-api', score, reputation: { ...data, fulfilled, late, breached, total } }, null, 2));
                  return;
                }
                console.log(chalk.bold.cyan('\n  Pactum Trust Layer — Legacy Reputation (API fallback)\n'));
                console.log(chalk.yellow('  Legacy view: not paid-history eligibility (pact-005.v1).'));
                console.log(`  ${chalk.gray('Target Address:')}   ${chalk.bold.white(address)}`);
                console.log(`  ${chalk.gray('History Type:')}     ${chalk.cyan('legacy (backend counters)')}`);
                console.log(`  ${chalk.gray('Legacy Score:')}     ${formatTrustScoreBadge(score)}\n`);
                console.log(chalk.bold('  Fulfillment Breakdown:'));
                console.log(`    ${chalk.green('✔ Fulfilled:')}    ${chalk.bold(fulfilled)} commitments`);
                console.log(`    ${chalk.yellow('▲ Late:')}         ${chalk.bold(late)} commitments`);
                console.log(`    ${chalk.red('✖ Breached:')}     ${chalk.bold(breached)} commitments`);
                console.log(`    ${chalk.gray('━ Total Volume:')}  ${chalk.bold(total)} historical commitments\n`);
                return;
              }
            } catch { /* ignore fallback */ }
            const msg = error?.message || String(error);
            if (options.json) { console.error(JSON.stringify({ error: msg, historyType: 'legacy' }, null, 2)); }
            else { console.error(chalk.red(`\n✖ Failed to fetch legacy reputation: ${msg}\n`)); }
            process.exitCode = 1;
          }
          return;
        }

        try {
          const history = new PaidHistoryClient(apiBase);
          const profile = await history.getPaidHistory(address);
          if (options.json) {
            console.log(JSON.stringify({ address, network, historyType: 'paid-history', source: 'backend-api', ...profile }, null, 2));
            return;
          }

          console.log(chalk.bold.cyan('\n  Pactum Trust Layer — Paid History (pact-005.v1)\n'));
          console.log(`  ${chalk.gray('Target Address:')}   ${chalk.bold.white(address)}`);
          console.log(`  ${chalk.gray('Requested Network:')} ${chalk.magenta(network)} ${chalk.dim('(CLI option; profile is from API)')}`);
          console.log(`  ${chalk.gray('History Type:')}     ${chalk.cyan('paid-history (verified settlement outcomes)')}`);
          console.log(`  ${chalk.gray('Policy Version:')}   ${chalk.cyan(profile.policyVersion)}`);
          const freshness = (profile as any).freshness?.status;
          if (freshness) {
            const freshnessColor = freshness === 'fresh' ? chalk.green : freshness === 'stale' ? chalk.yellow : chalk.gray;
            console.log(`  ${chalk.gray('Freshness:')}        ${freshnessColor(String(freshness))}${(profile as any).freshness?.reason ? chalk.dim(` (${(profile as any).freshness.reason})`) : ''}`);
          } else {
            console.log(`  ${chalk.gray('Freshness:')}        ${chalk.gray('not reported by API')}`);
          }
          const eligibility = profile.eligible ? chalk.green('Eligible') : chalk.yellow('Not eligible');
          console.log(`  ${chalk.gray('Eligibility:')}      ${eligibility}`);
          if (profile.reasonCodes.length > 0) {
            console.log(`  ${chalk.gray('Reason Codes:')}     ${chalk.yellow(profile.reasonCodes.join(', '))}`);
          }
          console.log(`  ${chalk.gray('Legacy Counter:')}   ${chalk.dim('not computed for paid-history; use --history legacy for old on-chain counters')}\n`);
          console.log(chalk.bold('  Requirements:'));
          console.log(`    Minimum qualifying completions: ${chalk.bold(profile.requirements.minimumQualifyingCompletedPacts)}`);
          console.log(`    Minimum distinct counterparties: ${chalk.bold(profile.requirements.minimumDistinctCounterparties)}`);
          console.log(`    Max counted per counterparty: ${chalk.bold(profile.requirements.maxCountedPactsPerCounterparty)}`);
          console.log(chalk.bold('\n  Qualifying (counted):'));
          console.log(`    ${chalk.green('✔ Paid on time:')}  ${chalk.bold(profile.qualifying.paidOnTime)}`);
          console.log(`    ${chalk.yellow('▲ Paid late:')}     ${chalk.bold(profile.qualifying.late)}`);
          console.log(`    ${chalk.cyan('◑ Split resolved:')} ${chalk.bold(profile.qualifying.splitResolved)}`);
          console.log(`    ${chalk.gray('━ Total counted:')} ${chalk.bold(profile.qualifying.total)} (distinct counterparties: ${profile.qualifying.distinctCounterparties}, excluded by cap: ${profile.qualifying.repeatedCounterpartyExcluded})`);
          console.log(chalk.bold('\n  Categories (outcomes, not work quality):'));
          console.log(`    Paid: ${profile.categories.paid}  Late: ${profile.categories.late}  Split: ${profile.categories.splitResolved}  Refunded: ${profile.categories.refunded}  Disputed: ${profile.categories.disputed}  Cancelled: ${profile.categories.cancelled}  Legacy: ${profile.categories.legacy}`);
          console.log(chalk.bold('\n  Diagnostics:'));
          console.log(`    Input: ${profile.diagnostics.inputRecords}  Accepted: ${profile.diagnostics.acceptedRecords}  Rejected: ${profile.diagnostics.rejectedRecords}  Duplicates ignored: ${profile.diagnostics.duplicateRecordsIgnored}\n`);
        } catch (error: any) {
          const paidError = error instanceof PaidHistoryError ? error : null;
          const msg = error?.message || String(error);
          if (options.json) {
            console.error(JSON.stringify({ error: msg, historyType: 'paid-history', code: paidError?.code ?? null, status: paidError?.status ?? null }, null, 2));
            process.exitCode = 1;
            return;
          }
          console.error(chalk.red(`\n✖ Failed to fetch paid history: ${msg}`));
          if (paidError?.code === 'NOT_FOUND') {
            console.error(chalk.gray('  No paid-history profile found for this address (or service returned not found).'));
          } else if (paidError?.code === 'PRIVATE') {
            console.error(chalk.gray('  Paid history is private/requires authorization for this request.'));
          } else if (paidError?.code === 'UNAVAILABLE') {
            console.error(chalk.gray('  Check --api-url / PACTUM_API_URL and service availability.'));
          } else if (paidError?.code === 'INVALID_REQUEST') {
            console.error(chalk.gray('  Check --api-url / PACTUM_API_URL (must be a valid http/https URL without credentials/query).'));
          } else {
            console.error(chalk.gray('  Check --api-url / PACTUM_API_URL, or use --history legacy for on-chain counters.'));
          }
          console.error('');
          process.exitCode = 1;
        }
      },
    );

  repCmd
    .command('receipt')
    .description('Inspect a consented public completion receipt by token')
    .argument('[token]', 'Public receipt token (43 chars). Prefer --token-stdin to avoid shell history/process-arg exposure.')
    .option('--token-stdin', 'Read receipt token from stdin')
    .option('--api-url <url>', 'Backend API URL for receipt lookup')
    .option('--json', 'Output results as JSON')
    .action(async (tokenArg: string | undefined, options: { tokenStdin?: boolean; apiUrl?: string; json?: boolean }) => {
      const apiBase = (options.apiUrl || process.env.PACTUM_API_URL || 'http://localhost:3000').replace(/\/$/, '');
      try {
        let token = tokenArg?.trim();
        if (options.tokenStdin) {
          const chunks: Buffer[] = [];
          for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
          token = Buffer.concat(chunks).toString('utf8').trim();
        }
        if (!token) {
          throw new PaidHistoryError('INVALID_REQUEST', 'Receipt token is required. Pass [token] or --token-stdin.');
        }
        let parsedBase: URL;
        try { parsedBase = new URL(apiBase); } catch { throw new PaidHistoryError('INVALID_REQUEST', 'Invalid API URL.'); }
        const isLocal = ['localhost', '127.0.0.1', '::1'].includes(parsedBase.hostname);
        if (parsedBase.protocol === 'http:' && !isLocal) {
          throw new PaidHistoryError('INVALID_REQUEST', 'Refusing to send receipt token over non-local HTTP. Use https:// for remote APIs.');
        }
        const history = new PaidHistoryClient(apiBase);
        const receipt = await history.getPublicReceipt(token);
        const links = getPublicReceiptExplorerLinks(receipt);
        if (options.json) {
          console.log(JSON.stringify({
            historyType: 'public-receipt',
            receiptType: receipt.version,
            network: receipt.network,
            outcome: receipt.outcome,
            contractId: receipt.contractId,
            transactionHash: receipt.transactionHash,
            explorer: links,
          }, null, 2));
          return;
        }
        console.log(chalk.bold.cyan('\n  Pactum — Public Completion Receipt\n'));
        console.log(`  ${chalk.gray('History Type:')}     ${chalk.cyan('public-receipt (consented settlement evidence)')}`);
        console.log(`  ${chalk.gray('Receipt Version:')}  ${chalk.cyan(receipt.version)}`);
        console.log(`  ${chalk.gray('Network:')}          ${chalk.magenta(receipt.network)}`);
        console.log(`  ${chalk.gray('Outcome:')}          ${chalk.bold(receipt.outcome)}`);
        console.log(`  ${chalk.gray('Contract:')}         ${chalk.white(receipt.contractId)}`);
        console.log(`  ${chalk.gray('Transaction:')}      ${chalk.white(receipt.transactionHash)}`);
        console.log(`  ${chalk.gray('Contract Link:')}    ${chalk.blue(links.contract)}`);
        console.log(`  ${chalk.gray('Tx Link:')}          ${chalk.blue(links.transaction)}\n`);
      } catch (error: any) {
        const paidError = error instanceof PaidHistoryError ? error : null;
        const msg = error?.message || String(error);
        if (options.json) {
          console.error(JSON.stringify({ error: msg, historyType: 'public-receipt', code: paidError?.code ?? null, status: paidError?.status ?? null }, null, 2));
          process.exitCode = 1;
          return;
        }
        console.error(chalk.red(`\n✖ Failed to fetch receipt: ${msg}`));
        if (paidError?.code === 'INVALID_REQUEST') {
          console.error(chalk.gray('  Provide a valid 43-character token (arg or --token-stdin). API URL must be http/https without credentials/query.'));
        } else if (paidError?.code === 'NOT_FOUND') {
          console.error(chalk.gray('  Receipt not found, revoked, or expired.'));
        } else {
          console.error(chalk.gray('  Check --api-url / PACTUM_API_URL and token.'));
        }
        console.error('');
        process.exitCode = 1;
      }
    });
  return repCmd;
}
