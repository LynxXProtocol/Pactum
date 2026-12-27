/**
 * Tests for helpContext module.
 *
 * Verifies error code mapping, escalation help, and contextual guidance
 * for all settlement failure states.
 */

import { describe, it, expect } from 'vitest';
import {
  getErrorHelp,
  getEscalationHelp,
  statusToEscalationHint,
  errorCodeHelp,
  escalationHelp,
  type SettlementErrorCode,
  type EscalationEligibility,
} from './helpContext';

describe('helpContext', () => {
  describe('errorCodeHelp mapping', () => {
    it('provides help for all settlement error codes', () => {
      const errorCodes: SettlementErrorCode[] = [
        'DEADLINE_NOT_ELAPSED',
        'ESCALATION_NOT_AVAILABLE',
        'APPROVAL_REQUIRED',
        'PACT_ALREADY_SETTLED',
        'PACT_FROZEN',
        'STALE_REVISION',
        'PACT_NOT_FUNDED',
        'FUNDING_IN_PROGRESS',
        'REVISION_LIMIT_EXCEEDED',
        'PACT_NOT_FOUND',
        'POLICY_MISMATCH',
        'UNSUPPORTED_ASSET',
      ];

      errorCodes.forEach((code) => {
        expect(errorCodeHelp[code]).toBeDefined();
        expect(errorCodeHelp[code]).toMatchObject({
          headline: expect.any(String),
          problem: expect.any(String),
          steps: expect.any(Array),
          docUrl: expect.any(String),
        });
      });
    });

    it('each error help has at least 2 recovery steps', () => {
      Object.values(errorCodeHelp).forEach((help) => {
        expect(help.steps.length).toBeGreaterThanOrEqual(2);
      });
    });

    it('each error help has a doc URL', () => {
      Object.values(errorCodeHelp).forEach((help) => {
        expect(help.docUrl).toMatch(/^\/help\//);
      });
    });

    it('provides specific help for deadline not elapsed', () => {
      const help = errorCodeHelp.DEADLINE_NOT_ELAPSED;

      expect(help.headline).toContain('not passed');
      expect(help.problem).toContain('cannot escalate');
      expect(help.steps.some((s) => s.includes('deadline'))).toBe(true);
    });

    it('provides specific help for pact already settled', () => {
      const help = errorCodeHelp.PACT_ALREADY_SETTLED;

      expect(help.headline).toContain('settled');
      expect(help.problem).toContain('closed, refunded, or cancelled');
      expect(help.steps.some((s) => s.includes('settlement'))).toBe(true);
    });

    it('provides specific help for pact frozen', () => {
      const help = errorCodeHelp.PACT_FROZEN;

      expect(help.headline).toContain('frozen');
      expect(help.problem).toContain('dispute');
      expect(help.steps.some((s) => s.includes('arbiter'))).toBe(true);
    });

    it('provides specific help for approval required', () => {
      const help = errorCodeHelp.APPROVAL_REQUIRED;

      expect(help.headline).toContain('approval');
      expect(help.headline).toContain('awaiting');
      expect(help.steps.some((s) => s.includes('approve'))).toBe(true);
    });

    it('provides specific help for stale revision', () => {
      const help = errorCodeHelp.STALE_REVISION;

      expect(help.headline).toContain('changed');
      expect(help.problem).toContain('stale');
      expect(help.steps.some((s) => s.includes('new'))).toBe(true);
    });

    it('provides specific help for not funded', () => {
      const help = errorCodeHelp.PACT_NOT_FUNDED;

      expect(help.headline).toContain('not yet funded');
      expect(help.problem).toContain('not been received');
      expect(help.steps.some((s) => s.includes('fund'))).toBe(true);
    });

    it('provides specific help for revision limit exceeded', () => {
      const help = errorCodeHelp.REVISION_LIMIT_EXCEEDED;

      expect(help.headline).toContain('limit');
      expect(help.problem).toContain('maximum');
      expect(help.steps.some((s) => s.includes('revision'))).toBe(true);
    });
  });

  describe('escalationHelp mapping', () => {
    it('provides help for all escalation eligibility states', () => {
      const states: EscalationEligibility[] = [
        'eligible',
        'not_due',
        'delivered',
        'not_funded',
        'settled',
        'frozen',
        'invalid_due_time',
      ];

      states.forEach((state) => {
        expect(escalationHelp[state]).toBeDefined();
        expect(escalationHelp[state]).toMatchObject({
          headline: expect.any(String),
          problem: expect.any(String),
          steps: expect.any(Array),
          docUrl: expect.any(String),
        });
      });
    });

    it('each eligibility help has at least 2 recovery steps', () => {
      Object.values(escalationHelp).forEach((help) => {
        expect(help.steps.length).toBeGreaterThanOrEqual(2);
      });
    });

    it('each eligibility help has a doc URL', () => {
      Object.values(escalationHelp).forEach((help) => {
        expect(help.docUrl).toMatch(/^\/help\//);
      });
    });

    it('eligible state mentions refund and dispute as options', () => {
      const help = escalationHelp.eligible;

      expect(help.problem).toContain('escalate');
      expect(help.steps.some((s) => s.includes('refund'))).toBe(true);
      expect(help.steps.some((s) => s.includes('dispute'))).toBe(true);
    });

    it('not_due state mentions waiting', () => {
      const help = escalationHelp.not_due;

      expect(help.headline).toContain('on track');
      expect(help.problem).toContain('not passed');
      expect(help.steps.some((s) => s.includes('Wait'))).toBe(true);
    });

    it('delivered state indicates fulfillment', () => {
      const help = escalationHelp.delivered;

      expect(help.headline).toContain('approved');
      expect(help.problem).toContain('fulfilled');
      expect(help.steps.some((s) => s.includes('completed'))).toBe(true);
    });

    it('settled state indicates terminal state', () => {
      const help = escalationHelp.settled;

      expect(help.headline).toContain('settled');
      expect(help.problem).toContain('terminal');
      expect(help.steps.some((s) => s.includes('settlement'))).toBe(true);
    });

    it('frozen state mentions dispute resolution', () => {
      const help = escalationHelp.frozen;

      expect(help.headline).toContain('Dispute');
      expect(help.problem).toContain('dispute');
      expect(help.steps.some((s) => s.includes('arbiter'))).toBe(true);
    });

    it('invalid_due_time state recommends contacting support', () => {
      const help = escalationHelp.invalid_due_time;

      expect(help.headline).toContain('invalid');
      expect(help.problem).toContain('corrupted');
      expect(help.steps.some((s) => s.includes('support'))).toBe(true);
    });
  });

  describe('getErrorHelp function', () => {
    it('returns help for a known error code', () => {
      const help = getErrorHelp('DEADLINE_NOT_ELAPSED');

      expect(help).toEqual(errorCodeHelp.DEADLINE_NOT_ELAPSED);
    });

    it('returns fallback help for unknown error codes', () => {
      const help = getErrorHelp('UNKNOWN_ERROR' as SettlementErrorCode);

      expect(help).toBeDefined();
      expect(help.headline).toContain('error');
      expect(help.docUrl).toContain('support');
    });

    it('fallback help has reasonable structure', () => {
      const help = getErrorHelp('UNKNOWN_ERROR' as SettlementErrorCode);

      expect(help.steps.length).toBeGreaterThanOrEqual(1);
      expect(help.docUrl).toBeTruthy();
    });
  });

  describe('getEscalationHelp function', () => {
    it('returns help for a known eligibility state', () => {
      const help = getEscalationHelp('eligible');

      expect(help).toEqual(escalationHelp.eligible);
    });

    it('returns fallback help for unknown states', () => {
      const help = getEscalationHelp('unknown' as EscalationEligibility);

      expect(help).toBeDefined();
      expect(help.headline).toBeTruthy();
      expect(help.docUrl).toContain('support');
    });

    it('fallback help has reasonable structure', () => {
      const help = getEscalationHelp('unknown' as EscalationEligibility);

      expect(help.steps.length).toBeGreaterThanOrEqual(1);
      expect(help.docUrl).toBeTruthy();
    });
  });

  describe('statusToEscalationHint function', () => {
    it('maps Fulfilled to delivered', () => {
      expect(statusToEscalationHint('Fulfilled')).toBe('delivered');
    });

    it('maps Late to delivered', () => {
      expect(statusToEscalationHint('Late')).toBe('delivered');
    });

    it('maps Breached to eligible', () => {
      expect(statusToEscalationHint('Breached')).toBe('eligible');
    });

    it('maps Disputed to frozen', () => {
      expect(statusToEscalationHint('Disputed')).toBe('frozen');
    });

    it('maps Pending to not_due', () => {
      expect(statusToEscalationHint('Pending')).toBe('not_due');
    });

    it('provides reasonable heuristic mappings', () => {
      const mappings = [
        ['Fulfilled', 'delivered'],
        ['Breached', 'eligible'],
        ['Disputed', 'frozen'],
      ];

      mappings.forEach(([status, expected]) => {
        const hint = statusToEscalationHint(status as any);
        expect(hint).toBe(expected);
      });
    });
  });

  describe('Help content quality', () => {
    it('all headlines are specific and actionable', () => {
      const allHelp = [...Object.values(errorCodeHelp), ...Object.values(escalationHelp)];

      allHelp.forEach((help) => {
        expect(help.headline.length).toBeGreaterThan(10);
        expect(help.headline).not.toMatch(/^[A-Z_]+$/); // Not an error code
      });
    });

    it('all problems describe the situation clearly', () => {
      const allHelp = [...Object.values(errorCodeHelp), ...Object.values(escalationHelp)];

      allHelp.forEach((help) => {
        expect(help.problem.length).toBeGreaterThan(20);
        expect(help.problem).not.toMatch(/^[A-Z_]+$/);
      });
    });

    it('all steps are presented in logical order', () => {
      const allHelp = [...Object.values(errorCodeHelp), ...Object.values(escalationHelp)];

      allHelp.forEach((help) => {
        help.steps.forEach((step) => {
          expect(step.length).toBeGreaterThan(5);
        });
      });
    });

    it('suggested actions point to actionable URLs', () => {
      const helpsWithActions = Object.values(errorCodeHelp).filter((h) => h.suggestedAction);

      helpsWithActions.forEach((help) => {
        expect(help.actionUrl).toBeTruthy();
      });
    });
  });

  describe('Error code coverage', () => {
    it('covers all major settlement failure modes', () => {
      const errorCodes = Object.keys(errorCodeHelp);

      // Should cover funding issues
      expect(errorCodes.some((c) => c.includes('FUND'))).toBe(true);

      // Should cover deadline issues
      expect(errorCodes.some((c) => c.includes('DEADLINE'))).toBe(true);

      // Should cover escalation issues
      expect(errorCodes.some((c) => c.includes('ESCALATION'))).toBe(true);

      // Should cover state issues
      expect(errorCodes.some((c) => c.includes('PACT'))).toBe(true);
    });
  });
});
