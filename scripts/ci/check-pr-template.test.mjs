import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DRAFTS_DIR_REL,
  repoRootFromModule,
  validatePrDraftBody,
  validatePrTemplateSuite,
} from './check-pr-template.mjs';

describe('payment contributor PR template validator (PACT-026 / #366)', () => {
  it('validates .github/pull_request_template.md and all three representative drafts', () => {
    const result = validatePrTemplateSuite(repoRootFromModule());
    assert.equal(result.ok, true, `Unexpected errors: ${result.errors.join('; ')}`);
    assert.equal(result.draftResults.length, 3);

    const byName = new Map(result.draftResults.map((r) => [r.name, r]));

    // Frontend draft requires screenshots and omits irrelevant DB migration & security boilerplate
    const frontend = byName.get('frontend-draft.md');
    assert.equal(frontend?.uiMarkedNA, false);
    assert.equal(frontend?.migrationMarkedNA, true);
    assert.equal(frontend?.securityMarkedNA, true);

    // Backend + migration draft includes migration & security sections and marks UI screenshots N/A
    const backend = byName.get('backend-draft.md');
    assert.equal(backend?.uiMarkedNA, true);
    assert.equal(backend?.migrationMarkedNA, false);
    assert.equal(backend?.securityMarkedNA, false);

    // Contract draft includes tx/fixture ref & security assumptions and marks UI & DB migrations N/A
    const contract = byName.get('contract-draft.md');
    assert.equal(contract?.uiMarkedNA, true);
    assert.equal(contract?.migrationMarkedNA, true);
    assert.equal(contract?.securityMarkedNA, false);
  });

  it('rejects PR drafts missing Closes #issue, missing area evidence, or leaking secrets', () => {
    const root = repoRootFromModule();
    const frontendDraft = fs.readFileSync(
      path.join(root, DRAFTS_DIR_REL, 'frontend-draft.md'),
      'utf8',
    );
    const contractDraft = fs.readFileSync(
      path.join(root, DRAFTS_DIR_REL, 'contract-draft.md'),
      'utf8',
    );
    const backendDraft = fs.readFileSync(
      path.join(root, DRAFTS_DIR_REL, 'backend-draft.md'),
      'utf8',
    );

    // 1. Missing issue link
    const noIssue = validatePrDraftBody(frontendDraft.replace('Closes #364', 'Related to design'));
    assert.equal(noIssue.ok, false);
    assert.ok(noIssue.errors.some((e) => e.includes('missing required issue link')));

    // 2. UI PR marking screenshots N/A
    const noScreenshots = validatePrDraftBody(
      frontendDraft.replace(
        /- Desktop full reference[\s\S]*?(?=\n### Fixture)/,
        'N/A — skipped screenshots\n',
      ),
    );
    assert.equal(noScreenshots.ok, false);
    assert.ok(noScreenshots.errors.some((e) => e.includes('require screenshots')));

    // 3. Contract PR marking fixture/tx refs N/A
    const noTxRef = validatePrDraftBody(
      contractDraft.replace(
        /- Pinned Stellar[\s\S]*?(?=\n## Conditional)/,
        'N/A — no fixture\n',
      ),
    );
    assert.equal(noTxRef.ok, false);
    assert.ok(noTxRef.errors.some((e) => e.includes('fixture or transaction references')));

    // 4. Migration PR marking migration section N/A
    const noMigrationPlan = validatePrDraftBody(
      backendDraft.replace(
        /- \*\*Additive[\s\S]*?(?=\n### Security)/,
        'N/A — skipped\n',
      ),
    );
    assert.equal(noMigrationPlan.ok, false);
    assert.ok(noMigrationPlan.errors.some((e) => e.includes('Database Migrations & Rollback')));

    // 5. Secret seed leaked into draft
    const fakeSeed = `S${'B'.repeat(55)}`;
    const leaked = validatePrDraftBody(`${contractDraft}\nSecret: ${fakeSeed}\n`);
    assert.equal(leaked.ok, false);
    assert.ok(leaked.errors.some((e) => e.includes('secret hygiene violation')));
  });
});
