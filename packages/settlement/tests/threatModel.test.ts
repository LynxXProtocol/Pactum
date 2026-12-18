/**
 * Issue #476 (PACT-004) — Funds and authority threat model tests.
 *
 * Covers unauthorized actors & confused-deputy paths, replay, stale credentials,
 * post-acceptance account changes, concurrent requests, malformed/secret inputs,
 * recovery workflows, and parity with docs/security/fixtures/funds-and-authority-threat-model.json.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AUTHORITY_MATRIX,
  AuthorityBoundaryGuard,
  FUND_THREAT_SCENARIOS,
  SettlementError,
  THREAT_MODEL_VERSION,
  assessThreatRecovery,
  type AuthorityEvaluationInput,
} from '../src/index.js';
import {
  FIXTURE_ARBITRATOR,
  FIXTURE_BUYER,
  FIXTURE_ESCROW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  FIXTURE_TERMS_DIGEST,
} from './fixtures.js';

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const NOW_SEC = 1_797_500_000;

function makeEvalInput(overrides: Partial<AuthorityEvaluationInput> = {}): AuthorityEvaluationInput {
  return {
    pactId: 'pact-threat-476',
    action: 'authorize_release',
    actorRole: 'buyer',
    network: 'testnet',
    networkPassphrase: TESTNET_PASSPHRASE,
    escrowAddress: FIXTURE_ESCROW,
    resourceAccountId: FIXTURE_BUYER,
    acceptedTermsDigest: FIXTURE_TERMS_DIGEST,
    nowSec: NOW_SEC,
    minActiveKeyVersion: 2,
    principal: {
      subject: 'user-buyer-1',
      accountId: FIXTURE_BUYER,
      role: 'buyer',
      scopes: ['authorize_release', 'approve_delivery'],
      issuedAtSec: NOW_SEC - 60,
      expiresAtSec: NOW_SEC + 300,
      jti: 'jti-unique-1',
      keyVersion: 2,
    },
    canonicalPact: {
      pactId: 'pact-threat-476',
      accepted: true,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      escrowAddress: FIXTURE_ESCROW,
      termsDigest: FIXTURE_TERMS_DIGEST,
      networkPassphrase: TESTNET_PASSPHRASE,
    },
    ...overrides,
  };
}

describe('PACT-004 (#476) — Authority Matrix & Threat Scenario Catalog', () => {
  it('models owner/admin/timelock/guardian/resolver/provider/relayer/sponsor/party powers accurately', () => {
    expect(THREAT_MODEL_VERSION).toBe('pact-004.v1');

    const roles = Object.keys(AUTHORITY_MATRIX);
    expect(roles).toEqual(
      expect.arrayContaining([
        'admin',
        'timelock_admin',
        'timelock_guardian',
        'pause_guardian',
        'resolver',
        'provider',
        'relayer',
        'sponsor',
        'buyer',
        'seller',
      ]),
    );

    // Least-privilege invariants: none of admin/timelock/guardian/relayer/sponsor can steal or redirect funds
    for (const nonCustodialRole of [
      'admin',
      'timelock_admin',
      'timelock_guardian',
      'pause_guardian',
      'relayer',
      'sponsor',
    ] as const) {
      expect(AUTHORITY_MATRIX[nonCustodialRole].canMoveEscrowedFunds).toBe(false);
      expect(AUTHORITY_MATRIX[nonCustodialRole].canAlterAcceptedTerms).toBe(false);
    }

    // Pause guardian can pause intake only, never exit or upgrades
    expect(AUTHORITY_MATRIX.pause_guardian.allowedActions).toEqual(['pause_intake', 'unpause_intake']);
    expect(AUTHORITY_MATRIX.pause_guardian.forbiddenActions).toContain('pause_exit');
    expect(AUTHORITY_MATRIX.pause_guardian.forbiddenActions).toContain('upgrade_contract');

    // Sponsor and relayer are strictly isolated from dispute resolution & release authority
    expect(AUTHORITY_MATRIX.sponsor.forbiddenActions).toContain('resolve_dispute');
    expect(AUTHORITY_MATRIX.relayer.forbiddenActions).toContain('authorize_release');
  });

  it('maps every fund-loss and stuck-fund scenario to an enforceable mitigation and recovery path', () => {
    expect(FUND_THREAT_SCENARIOS.length).toBeGreaterThanOrEqual(10);
    const ids = new Set<string>();
    for (const scenario of FUND_THREAT_SCENARIOS) {
      expect(ids.has(scenario.id)).toBe(false);
      ids.add(scenario.id);
      expect(scenario.mitigationModule.length).toBeGreaterThan(0);
      expect(scenario.enforcedInvariant.length).toBeGreaterThan(0);
      expect(scenario.recoveryProcedure.length).toBeGreaterThan(0);
    }
    expect(FUND_THREAT_SCENARIOS.some((s) => s.category === 'fund_loss')).toBe(true);
    expect(FUND_THREAT_SCENARIOS.some((s) => s.category === 'stuck_fund')).toBe(true);
    expect(FUND_THREAT_SCENARIOS.some((s) => s.category === 'authority_escalation')).toBe(true);
  });

  it('keeps the committed docs/security fixture synchronized with AUTHORITY_MATRIX and FUND_THREAT_SCENARIOS', () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL('../../../docs/security/fixtures/funds-and-authority-threat-model.json', import.meta.url),
        'utf8',
      ),
    ) as {
      version: string;
      actors: string[];
      scenarioIds: string[];
    };

    expect(fixture.version).toBe(THREAT_MODEL_VERSION);
    expect(fixture.actors.sort()).toEqual(Object.keys(AUTHORITY_MATRIX).sort());
    expect(fixture.scenarioIds.sort()).toEqual(FUND_THREAT_SCENARIOS.map((s) => s.id).sort());
  });
});

describe('PACT-004 (#476) — AuthorityBoundaryGuard Security Controls', () => {
  it('blocks unauthorized actors, role confusion, and confused-deputy cross-account requests', async () => {
    const guard = new AuthorityBoundaryGuard();

    // Sponsor trying to resolve a dispute
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          action: 'resolve_dispute',
          actorRole: 'sponsor',
          principal: {
            subject: 'svc-sponsor',
            accountId: FIXTURE_OUTSIDER,
            role: 'sponsor',
            scopes: ['resolve_dispute'], // even with forged/overbroad scope claim
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-sponsor-1',
            keyVersion: 2,
          },
          resourceAccountId: FIXTURE_OUTSIDER,
        }),
        async () => 'should-not-run',
      ),
    ).rejects.toMatchObject({ code: 'SIGNER_AUTHORITY_INVALID', status: 403 });

    // Relayer trying to authorize a release
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          action: 'authorize_release',
          actorRole: 'relayer',
          principal: {
            subject: 'svc-relayer',
            accountId: FIXTURE_OUTSIDER,
            role: 'relayer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-relayer-1',
            keyVersion: 2,
          },
          resourceAccountId: FIXTURE_OUTSIDER,
        }),
        async () => 'should-not-run',
      ),
    ).rejects.toMatchObject({ code: 'SIGNER_AUTHORITY_INVALID', status: 403 });

    // Pause guardian trying to pause participant exits
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          action: 'pause_exit',
          actorRole: 'pause_guardian',
          principal: {
            subject: 'guardian-ops',
            accountId: FIXTURE_OUTSIDER,
            role: 'pause_guardian',
            scopes: ['pause_exit'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-pg-1',
            keyVersion: 2,
          },
          resourceAccountId: FIXTURE_OUTSIDER,
        }),
        async () => 'should-not-run',
      ),
    ).rejects.toMatchObject({ code: 'SIGNER_AUTHORITY_INVALID', status: 403 });

    // Admin trying to bypass 7-day timelock with direct upgrade
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          action: 'direct_upgrade',
          actorRole: 'admin',
          principal: {
            subject: 'admin-hot-key',
            accountId: FIXTURE_OUTSIDER,
            role: 'admin',
            scopes: ['direct_upgrade'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-adm-1',
            keyVersion: 2,
          },
          resourceAccountId: FIXTURE_OUTSIDER,
        }),
        async () => 'should-not-run',
      ),
    ).rejects.toMatchObject({ code: 'SIGNER_AUTHORITY_INVALID', status: 403 });

    // Confused deputy: valid buyer role, but principal bound to different accountId
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          resourceAccountId: FIXTURE_SELLER,
          principal: {
            subject: 'user-buyer-1',
            accountId: FIXTURE_BUYER,
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-cd-1',
            keyVersion: 2,
          },
        }),
        async () => 'should-not-run',
      ),
    ).rejects.toMatchObject({ code: 'SIGNER_AUTHORITY_INVALID', status: 403 });

    // Resolver colliding with buyer or seller
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          action: 'resolve_dispute',
          actorRole: 'resolver',
          resourceAccountId: FIXTURE_BUYER,
          principal: {
            subject: 'colluding-resolver',
            accountId: FIXTURE_BUYER,
            role: 'resolver',
            scopes: ['resolve_dispute'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-res-collide',
            keyVersion: 2,
          },
          canonicalPact: {
            pactId: 'pact-threat-476',
            accepted: true,
            buyer: FIXTURE_BUYER,
            seller: FIXTURE_SELLER,
            resolver: FIXTURE_BUYER,
            escrowAddress: FIXTURE_ESCROW,
            termsDigest: FIXTURE_TERMS_DIGEST,
            networkPassphrase: TESTNET_PASSPHRASE,
          },
        }),
        async () => 'should-not-run',
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_ROLE_MISMATCH', status: 403 });
  });

  it('rejects replayed jti tokens and stale or retired credentials', async () => {
    const guard = new AuthorityBoundaryGuard();

    const first = await guard.authorizeAndReserve(makeEvalInput(), async () => ({ ok: true }));
    expect(first).toEqual({ ok: true });

    // Replay same jti
    await expect(
      guard.authorizeAndReserve(makeEvalInput(), async () => ({ ok: true })),
    ).rejects.toMatchObject({ code: 'REPLAY_DETECTED', status: 409 });

    // Expired credential
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          principal: {
            subject: 'user-buyer-1',
            accountId: FIXTURE_BUYER,
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 500,
            expiresAtSec: NOW_SEC, // expired at boundary
            jti: 'jti-expired',
            keyVersion: 2,
          },
        }),
        async () => 'no',
      ),
    ).rejects.toMatchObject({ code: 'AUTHORIZATION_EXPIRED', status: 409 });

    // Retired key version after rotation
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          minActiveKeyVersion: 3,
          principal: {
            subject: 'user-buyer-1',
            accountId: FIXTURE_BUYER,
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-old-key',
            keyVersion: 2,
          },
        }),
        async () => 'no',
      ),
    ).rejects.toMatchObject({ code: 'AUTHORIZATION_EXPIRED', status: 409 });
  });

  it('rejects post-acceptance account, escrow, network, or terms mutations fail-closed', async () => {
    const guard = new AuthorityBoundaryGuard();

    // Buyer account mutated after acceptance
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          resourceAccountId: FIXTURE_OUTSIDER,
          principal: {
            subject: 'attacker',
            accountId: FIXTURE_OUTSIDER,
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-acct-change',
            keyVersion: 2,
          },
        }),
        async () => 'no',
      ),
    ).rejects.toMatchObject({ code: 'PACT_FROZEN', status: 409 });

    // Terms digest mutated
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          acceptedTermsDigest: 'f'.repeat(64),
          principal: {
            subject: 'user-buyer-1',
            accountId: FIXTURE_BUYER,
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-terms-drift',
            keyVersion: 2,
          },
        }),
        async () => 'no',
      ),
    ).rejects.toMatchObject({ code: 'TERMS_MISMATCH', status: 409 });

    // Escrow address mutated
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          escrowAddress: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
          principal: {
            subject: 'user-buyer-1',
            accountId: FIXTURE_BUYER,
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-escrow-drift',
            keyVersion: 2,
          },
        }),
        async () => 'no',
      ),
    ).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH', status: 409 });

    // Wrong network passphrase
    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          networkPassphrase: 'Public Global Stellar Network ; September 2015',
          principal: {
            subject: 'user-buyer-1',
            accountId: FIXTURE_BUYER,
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-net-drift',
            keyVersion: 2,
          },
        }),
        async () => 'no',
      ),
    ).rejects.toMatchObject({ code: 'NETWORK_MISMATCH', status: 422 });
  });

  it('serializes concurrent mutations per (pactId, action) and rejects racing callers cleanly', async () => {
    const guard = new AuthorityBoundaryGuard();
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = guard.authorizeAndReserve(
      makeEvalInput({
        principal: {
          subject: 'user-buyer-1',
          accountId: FIXTURE_BUYER,
          role: 'buyer',
          scopes: ['authorize_release'],
          issuedAtSec: NOW_SEC - 10,
          expiresAtSec: NOW_SEC + 100,
          jti: 'jti-race-1',
          keyVersion: 2,
        },
      }),
      async () => {
        await firstGate;
        return 'winner';
      },
    );

    const p2 = guard.authorizeAndReserve(
      makeEvalInput({
        principal: {
          subject: 'user-buyer-1',
          accountId: FIXTURE_BUYER,
          role: 'buyer',
          scopes: ['authorize_release'],
          issuedAtSec: NOW_SEC - 10,
          expiresAtSec: NOW_SEC + 100,
          jti: 'jti-race-2',
          keyVersion: 2,
        },
      }),
      async () => 'loser',
    );

    await expect(p2).rejects.toMatchObject({ code: 'ATTEMPT_IN_FLIGHT', status: 409 });
    releaseFirst();
    await expect(p1).resolves.toBe('winner');
  });

  it('rejects malformed input and signing secrets without leaking secret material', async () => {
    const guard = new AuthorityBoundaryGuard();
    const leakedSecret = 'SDJHRQF4GCMIIKAAAQ6IHY42X73FQFLHUULAPSKKD4DFDM7UXWWCRHBE';

    await expect(
      guard.authorizeAndReserve(
        makeEvalInput({
          principal: {
            subject: '',
            accountId: 'NOT_A_STELLAR_KEY',
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-malformed',
            keyVersion: 2,
          },
        }),
        async () => 'no',
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST', status: 400 });

    let secretErr: unknown;
    try {
      await guard.authorizeAndReserve(
        makeEvalInput({
          metadata: { note: leakedSecret },
          principal: {
            subject: 'user-buyer-1',
            accountId: FIXTURE_BUYER,
            role: 'buyer',
            scopes: ['authorize_release'],
            issuedAtSec: NOW_SEC - 10,
            expiresAtSec: NOW_SEC + 100,
            jti: 'jti-secret-leak',
            keyVersion: 2,
          },
        }),
        async () => 'no',
      );
    } catch (err) {
      secretErr = err;
    }
    expect(secretErr).toBeInstanceOf(SettlementError);
    expect(secretErr).toMatchObject({ code: 'SECRET_MATERIAL_REJECTED', status: 400 });
    expect(JSON.stringify(secretErr)).not.toContain(leakedSecret);
  });

  it('produces deterministic, non-destructive recovery plans for compromise and stuck-fund incidents', () => {
    const keyCompromise = assessThreatRecovery({
      kind: 'key_compromise',
      compromisedRole: 'sponsor',
      pactId: 'pact-threat-476',
    });
    expect(keyCompromise.immediateContainment).toContain('rotate');
    expect(keyCompromise.preservesEscrowPrincipal).toBe(true);
    expect(keyCompromise.steps.length).toBeGreaterThanOrEqual(3);

    const outage = assessThreatRecovery({
      kind: 'provider_outage',
      pactId: 'pact-threat-476',
    });
    expect(outage.preservesEscrowPrincipal).toBe(true);
    expect(outage.steps.some((s) => s.includes('reconcileAfterOutage'))).toBe(true);

    const queuedUpgrade = assessThreatRecovery({
      kind: 'malicious_upgrade_queued',
      pactId: 'pact-threat-476',
    });
    expect(queuedUpgrade.steps.some((s) => s.includes('Timelock'))).toBe(true);
  });
});
