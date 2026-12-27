#!/usr/bin/env node
/**
 * Deployed-Code Security Review Package & Findings Gate (PACT-154 / #520).
 *
 * Packages source/artifact mapping, threat-model references (`pact-004.v1`),
 * core invariants, reproducible security verification commands, and the
 * findings launch-disposition register.
 *
 * Usage:
 *   node docs/security/security-review-gate.mjs --package docs/security/fixtures/security-review-package.json [--verify-hashes] [--check-launch] [--format markdown|json]
 *
 * Exit codes:
 *   0  Package valid (and launchReady=true when --check-launch is passed)
 *   2  Invalid package schema, missing artifact, hash mismatch, or secret material detected
 *   3  Launch blocked by open/critical/high findings (when --check-launch is passed)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const SECURITY_REVIEW_VERSION = 'pact-154.v1';
export const VALID_SEVERITIES = new Set(['critical', 'high', 'medium', 'low', 'informational']);
export const VALID_STATUSES = new Set([
  'fixed',
  'mitigated',
  're_scoped',
  'accepted_residual',
  'open_unknown',
]);
export const VALID_DISPOSITIONS = new Set([
  'clear',
  'block_launch',
  're_scoped_post_pilot',
]);

const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/;
const FORBIDDEN_KEYS = new Set([
  'secret',
  'secretkey',
  'seed',
  'seedphrase',
  'mnemonic',
  'privatekey',
  'password',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'authorization',
  'agreementtext',
]);

export class SecurityReviewError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SecurityReviewError';
    this.code = code;
  }
}

export function assertNoSecretMaterial(value, keyPath = 'root') {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (STELLAR_SECRET_RE.test(value)) {
      throw new SecurityReviewError(
        'SECRET_MATERIAL_DETECTED',
        `Stellar secret seed pattern detected at ${keyPath}`,
      );
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoSecretMaterial(value[i], `${keyPath}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    const norm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_KEYS.has(norm)) {
      throw new SecurityReviewError(
        'SECRET_MATERIAL_DETECTED',
        `Forbidden sensitive field "${k}" detected at ${keyPath}`,
      );
    }
    assertNoSecretMaterial(v, `${keyPath}.${k}`);
  }
}

function sha256File(absPath) {
  const bytes = fs.readFileSync(absPath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function requireNonEmpty(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SecurityReviewError('INVALID_REVIEW_PACKAGE', `${label} is required`);
  }
  return value.trim();
}

export function verifyReviewPackage(pkg, options = {}) {
  const { repoRoot = REPO_ROOT, verifyHashes = false } = options;
  if (!pkg || typeof pkg !== 'object') {
    throw new SecurityReviewError('INVALID_REVIEW_PACKAGE', 'Review package must be a JSON object');
  }
  assertNoSecretMaterial(pkg, 'securityReviewPackage');

  if (pkg.version !== SECURITY_REVIEW_VERSION) {
    throw new SecurityReviewError(
      'UNSUPPORTED_VERSION',
      `Unsupported security review package version: ${String(pkg.version)}`,
    );
  }

  requireNonEmpty(pkg.threatModelVersion, 'threatModelVersion');
  if (!Array.isArray(pkg.sourceArtifacts) || pkg.sourceArtifacts.length === 0) {
    throw new SecurityReviewError(
      'INVALID_REVIEW_PACKAGE',
      'sourceArtifacts must list at least one mapped artifact',
    );
  }
  if (!Array.isArray(pkg.invariants) || pkg.invariants.length === 0) {
    throw new SecurityReviewError('INVALID_REVIEW_PACKAGE', 'invariants must be non-empty');
  }
  if (!Array.isArray(pkg.findings) || pkg.findings.length === 0) {
    throw new SecurityReviewError('INVALID_REVIEW_PACKAGE', 'findings register must be non-empty');
  }

  const verifiedArtifacts = [];
  for (const artifact of pkg.sourceArtifacts) {
    const id = requireNonEmpty(artifact.id, 'sourceArtifact.id');
    const relPath = requireNonEmpty(artifact.path, `sourceArtifact(${id}).path`);
    requireNonEmpty(artifact.layer, `sourceArtifact(${id}).layer`);
    requireNonEmpty(artifact.owner, `sourceArtifact(${id}).owner`);

    const absPath = path.resolve(repoRoot, relPath);
    if (!fs.existsSync(absPath)) {
      throw new SecurityReviewError(
        'MISSING_ARTIFACT',
        `Mapped source artifact does not exist: ${relPath}`,
      );
    }
    const actualSha256 = sha256File(absPath);
    if (verifyHashes && artifact.sha256) {
      if (!/^[0-9a-f]{64}$/i.test(artifact.sha256)) {
        throw new SecurityReviewError(
          'INVALID_SHA256',
          `Invalid sha256 digest for ${relPath}`,
        );
      }
      if (actualSha256 !== artifact.sha256.toLowerCase()) {
        throw new SecurityReviewError(
          'ARTIFACT_HASH_MISMATCH',
          `SHA-256 mismatch for ${relPath}: expected ${artifact.sha256}, got ${actualSha256}`,
        );
      }
    }
    verifiedArtifacts.push({
      id,
      path: relPath,
      layer: artifact.layer,
      owner: artifact.owner,
      sha256: actualSha256,
    });
  }

  const blockers = [];
  const rescoped = [];
  const cleared = [];
  const seenIds = new Set();

  for (const finding of pkg.findings) {
    const id = requireNonEmpty(finding.id, 'finding.id');
    if (seenIds.has(id)) {
      throw new SecurityReviewError('DUPLICATE_FINDING_ID', `Duplicate finding id: ${id}`);
    }
    seenIds.add(id);

    if (!VALID_SEVERITIES.has(finding.severity)) {
      throw new SecurityReviewError(
        'INVALID_FINDING',
        `Finding ${id} has invalid severity: ${String(finding.severity)}`,
      );
    }
    if (!VALID_STATUSES.has(finding.status)) {
      throw new SecurityReviewError(
        'INVALID_FINDING',
        `Finding ${id} has invalid status: ${String(finding.status)}`,
      );
    }
    if (!VALID_DISPOSITIONS.has(finding.launchDisposition)) {
      throw new SecurityReviewError(
        'INVALID_FINDING',
        `Finding ${id} has invalid launchDisposition: ${String(finding.launchDisposition)}`,
      );
    }

    requireNonEmpty(finding.component, `finding(${id}).component`);
    requireNonEmpty(finding.summary, `finding(${id}).summary`);
    requireNonEmpty(finding.owner, `finding(${id}).owner`);
    requireNonEmpty(finding.verificationRef, `finding(${id}).verificationRef`);

    // Unknown remediation may NEVER be silently marked clear.
    if (finding.status === 'open_unknown' && finding.launchDisposition === 'clear') {
      throw new SecurityReviewError(
        'UNSAFE_DISPOSITION',
        `Finding ${id} has status=open_unknown and cannot be marked launchDisposition=clear`,
      );
    }

    if (finding.status === 're_scoped' || finding.launchDisposition === 're_scoped_post_pilot') {
      requireNonEmpty(finding.remediationScope, `finding(${id}).remediationScope`);
      rescoped.push(finding);
    }

    const isBlocker =
      finding.launchDisposition === 'block_launch' ||
      finding.status === 'open_unknown' ||
      ((finding.severity === 'critical' || finding.severity === 'high') &&
        finding.status !== 'fixed' &&
        finding.status !== 'mitigated' &&
        finding.status !== 're_scoped');

    if (isBlocker) {
      blockers.push(finding);
    } else if (finding.launchDisposition === 'clear') {
      cleared.push(finding);
    }
  }

  return {
    version: pkg.version,
    threatModelVersion: pkg.threatModelVersion,
    packageValid: true,
    launchReady: blockers.length === 0,
    artifactCount: verifiedArtifacts.length,
    verifiedArtifacts,
    findingCounts: {
      total: pkg.findings.length,
      blockers: blockers.length,
      rescoped: rescoped.length,
      cleared: cleared.length,
    },
    blockers: blockers.map((f) => ({
      id: f.id,
      severity: f.severity,
      owner: f.owner,
      component: f.component,
      summary: f.summary,
      launchDisposition: f.launchDisposition,
    })),
    rescoped: rescoped.map((f) => ({
      id: f.id,
      severity: f.severity,
      owner: f.owner,
      remediationScope: f.remediationScope,
    })),
  };
}

export function formatSecurityReviewMarkdown(report) {
  const lines = [
    `# Pactum Deployed-Code Security Review & Findings Gate`,
    ``,
    `- **Package Version:** \`${report.version}\``,
    `- **Threat Model:** \`${report.threatModelVersion}\``,
    `- **Package Integrity:** ${report.packageValid ? 'VALID' : 'INVALID'} (${report.artifactCount} artifacts mapped)`,
    `- **Launch Gate Disposition:** ${report.launchReady ? 'CLEAR (no launch blockers)' : `BLOCKED (${report.findingCounts.blockers} blocker finding(s))`}`,
    ``,
    `## Artifact Provenance Summary`,
    ``,
    `| Artifact | Layer | Owner | SHA-256 (prefix) |`,
    `| --- | --- | --- | --- |`,
  ];

  for (const a of report.verifiedArtifacts) {
    lines.push(`| \`${a.path}\` | ${a.layer} | ${a.owner} | \`${a.sha256.slice(0, 16)}…\` |`);
  }

  lines.push(
    ``,
    `## Findings Summary`,
    ``,
    `- Total findings: \`${report.findingCounts.total}\``,
    `- Launch blockers: \`${report.findingCounts.blockers}\``,
    `- Re-scoped (post-pilot): \`${report.findingCounts.rescoped}\``,
    `- Cleared / mitigated: \`${report.findingCounts.cleared}\``,
  );

  if (report.blockers.length > 0) {
    lines.push(``, `## Active Launch Blockers`, ``);
    for (const b of report.blockers) {
      lines.push(`- **${b.id}** [${b.severity.toUpperCase()}] (${b.owner}, \`${b.component}\`): ${b.summary}`);
    }
  }

  if (report.rescoped.length > 0) {
    lines.push(``, `## Re-Scoped Findings`, ``);
    for (const r of report.rescoped) {
      lines.push(`- **${r.id}** [${r.severity.toUpperCase()}] (${r.owner}): ${r.remediationScope}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const args = {
    packagePath: path.join(__dirname, 'fixtures', 'security-review-package.json'),
    verifyHashes: false,
    checkLaunch: false,
    format: 'markdown',
  };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--package') args.packagePath = path.resolve(argv[++i] ?? '');
    else if (flag === '--verify-hashes') args.verifyHashes = true;
    else if (flag === '--check-launch') args.checkLaunch = true;
    else if (flag === '--format') args.format = argv[++i] ?? '';
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new SecurityReviewError('UNKNOWN_ARGUMENT', `Unknown argument: ${flag}`);
  }
  if (args.format !== 'markdown' && args.format !== 'json') {
    throw new SecurityReviewError('INVALID_FORMAT', `Unsupported format: ${args.format}`);
  }
  return args;
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  try {
    const args = parseArgs(process.argv);
    if (args.help) {
      process.stdout.write(
        'Usage: node docs/security/security-review-gate.mjs [--package <json>] [--verify-hashes] [--check-launch] [--format markdown|json]\n',
      );
    } else {
      if (!fs.existsSync(args.packagePath)) {
        throw new SecurityReviewError('PACKAGE_NOT_FOUND', `Package not found: ${args.packagePath}`);
      }
      const pkg = JSON.parse(fs.readFileSync(args.packagePath, 'utf8'));
      const report = verifyReviewPackage(pkg, {
        repoRoot: REPO_ROOT,
        verifyHashes: args.verifyHashes,
      });
      const output =
        args.format === 'json'
          ? `${JSON.stringify(report, null, 2)}\n`
          : formatSecurityReviewMarkdown(report);
      process.stdout.write(output);

      if (args.checkLaunch && !report.launchReady) {
        process.stderr.write(
          `LAUNCH_GATE_BLOCKED: ${report.findingCounts.blockers} unresolved blocker finding(s).\n`,
        );
        process.exitCode = 3;
      }
    }
  } catch (err) {
    if (err instanceof SecurityReviewError) {
      process.stderr.write(`SECURITY_REVIEW_ERROR [${err.code}]: ${err.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    }
  }
}
