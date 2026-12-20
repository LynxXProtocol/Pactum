/**
 * Production Access, Wallet-Flow CSP & Supply-Chain Hardening (Issue #515 / PACT-137)
 *
 * Fail-closed validators for CORS, CSRF, CSP (third-party wallet-flow script restriction),
 * least-privilege service authorization (authN separated from authZ + replay/staleness guards),
 * and release dependency pinning / artifact provenance verification.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

export interface ProductionSecurityConfig {
  environment: 'production' | 'staging' | 'development';
  corsAllowedOrigins: string[];
  corsAllowCredentials: boolean;
  csrfProtectionEnabled: boolean;
  cspDirectives: Record<string, string[]>;
  walletFlowThirdPartyScripts: string[];
}

export interface SecurityValidationResult {
  valid: boolean;
  violations: string[];
}

/**
 * Validates production CORS, CSRF, CSP, and wallet-flow third-party script policies.
 * Fails closed on wildcard origins, unsafe CSP directives, or unapproved scripts in wallet flows.
 */
export function validateProductionSecurityConfig(
  config: ProductionSecurityConfig,
): SecurityValidationResult {
  const violations: string[] = [];

  // 1. CORS allowlist hardening
  if (config.corsAllowedOrigins.length === 0) {
    violations.push('CORS allowlist must not be empty in production.');
  }
  for (const origin of config.corsAllowedOrigins) {
    if (origin === '*') {
      violations.push('Wildcard CORS origin "*" is forbidden in production.');
    } else if (config.environment === 'production' && !origin.startsWith('https://')) {
      violations.push(`Non-HTTPS CORS origin '${origin}' is forbidden in production.`);
    }
  }

  // 2. CSRF protection
  if (!config.csrfProtectionEnabled) {
    violations.push('CSRF protection must be enabled for state-changing routes.');
  }

  // 3. CSP & wallet-flow script isolation
  const scriptSrc = config.cspDirectives['script-src'] ?? [];
  if (scriptSrc.length === 0) {
    violations.push('CSP must explicitly define script-src.');
  }
  if (scriptSrc.includes("'unsafe-inline'") || scriptSrc.includes("'unsafe-eval'")) {
    violations.push("CSP script-src must not permit 'unsafe-inline' or 'unsafe-eval'.");
  }
  if (scriptSrc.includes('*') || scriptSrc.includes('https:')) {
    violations.push('CSP script-src must not allow wildcard or arbitrary https: scripts.');
  }
  if (config.walletFlowThirdPartyScripts.length > 0) {
    violations.push(
      `Third-party scripts are forbidden in wallet signing flows: ${config.walletFlowThirdPartyScripts.join(', ')}`,
    );
  }

  return { valid: violations.length === 0, violations };
}

export interface ServicePrincipal {
  subject: string;
  accountId: string;
  scopes: string[];
  issuedAtSec: number;
  expiresAtSec: number;
  jti: string;
}

export class AccessControlError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AccessControlError';
    this.code = code;
  }
}

/**
 * Least-privilege, fail-closed authorization gate separating authentication from authorization.
 * Enforces credential freshness, single-use replay prevention (jti), required scope, and
 * canonical resource account binding (prevents confused-deputy / cross-account escalation).
 */
export class ServiceAccessGuard {
  private readonly seenJtis = new Map<string, number>();

  authorize(params: {
    principal: ServicePrincipal | null | undefined;
    requiredScope: string;
    resourceAccountId: string;
    nowSec?: number;
    singleUse?: boolean;
  }): void {
    const {
      principal,
      requiredScope,
      resourceAccountId,
      nowSec = Math.floor(Date.now() / 1000),
      singleUse = false,
    } = params;

    if (!principal || !principal.subject || !principal.accountId || !principal.jti) {
      throw new AccessControlError('UNAUTHENTICATED', 'Missing or malformed service credential.');
    }
    if (principal.expiresAtSec <= nowSec) {
      throw new AccessControlError('STALE_CREDENTIAL', 'Service credential has expired.');
    }
    if (principal.issuedAtSec > nowSec + 60) {
      throw new AccessControlError('INVALID_TIMESTAMP', 'Service credential issued in the future.');
    }
    if (!principal.scopes.includes(requiredScope)) {
      throw new AccessControlError(
        'INSUFFICIENT_SCOPE',
        `Missing required scope '${requiredScope}'.`,
      );
    }
    if (principal.accountId !== resourceAccountId) {
      throw new AccessControlError(
        'ACCOUNT_MISMATCH',
        'Principal is not authorized for target account resource.',
      );
    }

    if (singleUse) {
      if (this.seenJtis.has(principal.jti)) {
        throw new AccessControlError('REPLAY_DETECTED', 'Credential jti replay rejected.');
      }
      this.seenJtis.set(principal.jti, principal.expiresAtSec);
    }
  }
}

export interface DependencyAuditInput {
  dependencies: Record<string, string>;
  workflowUses: string[];
}

/**
 * Verifies release dependency pinning and GitHub Actions commit-SHA pinning.
 */
export function auditSupplyChainPinning(input: DependencyAuditInput): SecurityValidationResult {
  const violations: string[] = [];

  for (const [pkg, version] of Object.entries(input.dependencies)) {
    const v = version.trim();
    if (v === '*' || v === 'latest' || v.startsWith('http://') || v.includes('git+http://')) {
      violations.push(`Unpinned or insecure dependency range for '${pkg}': '${version}'.`);
    }
  }

  for (const uses of input.workflowUses) {
    // Expect owner/repo@<40-char-sha> for third-party actions
    const [, ref] = uses.split('@');
    if (!ref || !/^[0-9a-f]{40}$/i.test(ref)) {
      violations.push(`GitHub Action '${uses}' is not pinned to a 40-character commit SHA.`);
    }
  }

  return { valid: violations.length === 0, violations };
}

/**
 * Verifies build artifact provenance digest using constant-time comparison.
 */
export function verifyArtifactProvenance(
  artifactContent: string | Buffer,
  expectedSha256Hex: string,
): boolean {
  if (!/^[0-9a-f]{64}$/i.test(expectedSha256Hex)) return false;
  const actual = createHash('sha256').update(artifactContent).digest();
  const expected = Buffer.from(expectedSha256Hex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
