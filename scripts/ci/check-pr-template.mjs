/**
 * Payment Contributor PR Template Validator (PACT-026 / Issue #366)
 *
 * Verifies:
 *   1. .github/pull_request_template.md exists and includes all required and
 *      explicitly conditional sections (issue link, change areas, validation
 *      commands, UI screenshots, fixture/tx references, conditional migrations,
 *      conditional security/compatibility assumptions, secret-hygiene checklist).
 *   2. Representative frontend, backend, and contract PR drafts in
 *      docs/payment-pacts/fixtures/pr-template-drafts/ satisfy every rule for
 *      their checked change areas without requiring irrelevant conditional sections.
 *   3. docs/payment-pacts/contributor-pr-template.md links resolve cleanly.
 *   4. Zero secret-shaped material appears in the template, guide, or drafts.
 *
 * Usage:
 *   node scripts/ci/check-pr-template.mjs check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEMPLATE_REL = '.github/pull_request_template.md';
export const GUIDE_REL = 'docs/payment-pacts/contributor-pr-template.md';
export const DRAFTS_DIR_REL = 'docs/payment-pacts/fixtures/pr-template-drafts';

export const REPRESENTATIVE_DRAFTS = [
  'frontend-draft.md',
  'backend-draft.md',
  'contract-draft.md',
];

const REQUIRED_TEMPLATE_HEADINGS = [
  /^##\s+Issue Link\b/im,
  /^##\s+Change Area\b/im,
  /^##\s+Summary & Design Decisions\b/im,
  /^##\s+Validation Commands & Observed Output\b/im,
  /^###\s+UI Screenshots or Recording\b/im,
  /^###\s+Fixture or Transaction References\b/im,
  /^###\s+Database Migrations & Rollback\b/im,
  /^###\s+Security, Authority & Compatibility Assumptions\b/im,
  /^##\s+Pre-Review Checklist\b/im,
];

const SECRET_PATTERNS = [
  { name: 'Stellar secret key (S...)', pattern: /\bS[A-Z2-7]{55}\b/ },
  { name: 'PEM private key block', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'bearer token literal', pattern: /\bBearer\s+[A-Za-z0-9._-]{24,}/ },
];

export function repoRootFromModule() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/** Extracts text under a specific markdown heading (`##` or `###`) up to the next heading of same/higher level. */
export function extractSection(markdown, headingRegex) {
  const lines = markdown.split(/\r?\n/);
  let startIdx = -1;
  let headingLevel = 0;

  for (let i = 0; i < lines.length; i++) {
    if (headingRegex.test(lines[i])) {
      startIdx = i + 1;
      const hashMatch = lines[i].match(/^(#+)\s/);
      headingLevel = hashMatch ? hashMatch[1].length : 2;
      break;
    }
  }
  if (startIdx === -1) return null;

  const collected = [];
  for (let i = startIdx; i < lines.length; i++) {
    const m = lines[i].match(/^(#+)\s/);
    if (m && m[1].length <= headingLevel) break;
    collected.push(lines[i]);
  }
  return collected.join('\n').replace(/<!--[\s\S]*?-->/g, '').trim();
}

function isExplicitlyNA(sectionBody) {
  if (!sectionBody) return false;
  return /^\s*(?:N\/A|Not applicable)\b/i.test(sectionBody);
}

/**
 * Evaluates a single PR body written with `.github/pull_request_template.md`.
 */
export function validatePrDraftBody(markdown, label = 'PR draft') {
  const errors = [];

  for (const { name, pattern } of SECRET_PATTERNS) {
    if (pattern.test(markdown)) {
      errors.push(`${label}: secret hygiene violation (${name})`);
    }
  }

  // 1. Issue link required
  const issueSection = extractSection(markdown, /^##\s+Issue Link\b/i);
  if (!issueSection || !/\b(?:Closes|Fixes|Resolves)\s+#\d+\b/i.test(issueSection)) {
    errors.push(`${label}: missing required issue link (e.g. "Closes #123")`);
  }

  // 2. Determine checked Change Areas
  const areaSection = extractSection(markdown, /^##\s+Change Area\b/i) ?? '';
  const areas = {
    frontend: /- \[x\]\s+Frontend \/ UI\b/i.test(areaSection),
    backend: /- \[x\]\s+Backend \/ API\b/i.test(areaSection),
    migration: /- \[x\]\s+Database Migration\b/i.test(areaSection),
    contract: /- \[x\]\s+Settlement \/ Smart Contract \/ SDK\b/i.test(areaSection),
    docs: /- \[x\]\s+Documentation \/ Tooling\b/i.test(areaSection),
  };
  if (!Object.values(areas).some(Boolean)) {
    errors.push(`${label}: at least one Change Area checkbox must be selected`);
  }

  // 3. Validation commands & observed output required
  const validationSection = extractSection(markdown, /^##\s+Validation Commands & Observed Output\b/i);
  if (!validationSection || !/```[\s\S]+?```/.test(validationSection)) {
    errors.push(`${label}: missing fenced validation commands in Validation Commands & Observed Output`);
  }
  if (!validationSection || !/Observed result:/i.test(validationSection)) {
    errors.push(`${label}: missing observed result summary in Validation Commands & Observed Output`);
  }

  // 4. Area-appropriate Verification Evidence
  const uiSection = extractSection(markdown, /^###\s+UI Screenshots or Recording\b/i);
  if (areas.frontend) {
    if (!uiSection || isExplicitlyNA(uiSection)) {
      errors.push(`${label}: Frontend / UI changes require screenshots or a recording (cannot be N/A)`);
    }
  }

  const txSection = extractSection(markdown, /^###\s+Fixture or Transaction References\b/i);
  if (areas.backend || areas.migration || areas.contract) {
    if (!txSection || isExplicitlyNA(txSection)) {
      errors.push(
        `${label}: Backend, Migration, or Contract/Settlement/SDK changes require fixture or transaction references`,
      );
    }
  }

  // 5. Conditional sections (required ONLY when relevant)
  const migrationSection = extractSection(markdown, /^###\s+Database Migrations & Rollback\b/i);
  if (areas.migration) {
    if (!migrationSection || isExplicitlyNA(migrationSection)) {
      errors.push(`${label}: Database Migration changes require completing Database Migrations & Rollback`);
    } else if (!/Rollback/i.test(migrationSection)) {
      errors.push(`${label}: Database Migrations & Rollback must describe a rollback or recovery plan`);
    }
  }

  const securitySection = extractSection(
    markdown,
    /^###\s+Security, Authority & Compatibility Assumptions\b/i,
  );
  if (areas.backend || areas.migration || areas.contract) {
    if (!securitySection || isExplicitlyNA(securitySection)) {
      errors.push(
        `${label}: Backend, Migration, or Contract/Settlement/SDK changes require completing Security, Authority & Compatibility Assumptions`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    areas,
    migrationMarkedNA: isExplicitlyNA(migrationSection),
    uiMarkedNA: isExplicitlyNA(uiSection),
    securityMarkedNA: isExplicitlyNA(securitySection),
  };
}

export function validatePrTemplateSuite(repoRoot = repoRootFromModule()) {
  const errors = [];
  const templatePath = path.join(repoRoot, TEMPLATE_REL);
  const guidePath = path.join(repoRoot, GUIDE_REL);

  if (!fs.existsSync(templatePath)) errors.push(`Missing ${TEMPLATE_REL}`);
  if (!fs.existsSync(guidePath)) errors.push(`Missing ${GUIDE_REL}`);
  if (errors.length > 0) return { ok: false, errors, draftResults: [] };

  const templateMd = fs.readFileSync(templatePath, 'utf8');
  const guideMd = fs.readFileSync(guidePath, 'utf8');

  // Check template structure & conditional phrasing
  for (const heading of REQUIRED_TEMPLATE_HEADINGS) {
    if (!heading.test(templateMd)) {
      errors.push(`${TEMPLATE_REL}: missing required heading matching ${heading}`);
    }
  }
  if (!/only when relevant/i.test(templateMd)) {
    errors.push(`${TEMPLATE_REL}: must explicitly mark migration/security sections as "only when relevant"`);
  }

  for (const [label, content] of [
    [TEMPLATE_REL, templateMd],
    [GUIDE_REL, guideMd],
  ]) {
    for (const { name, pattern } of SECRET_PATTERNS) {
      if (pattern.test(content)) {
        errors.push(`Secret hygiene violation in ${label}: matched ${name}`);
      }
    }
  }

  // Check relative links in guide
  const guideDir = path.dirname(guidePath);
  for (const match of guideMd.matchAll(/\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/g)) {
    const target = match[1].trim();
    if (target.startsWith('http://') || target.startsWith('https://')) continue;
    if (!fs.existsSync(path.resolve(guideDir, target))) {
      errors.push(`Broken relative link in ${GUIDE_REL}: ${target}`);
    }
  }

  // Validate all three representative drafts
  const draftResults = [];
  for (const draftName of REPRESENTATIVE_DRAFTS) {
    const draftPath = path.join(repoRoot, DRAFTS_DIR_REL, draftName);
    if (!fs.existsSync(draftPath)) {
      errors.push(`Missing representative draft: ${DRAFTS_DIR_REL}/${draftName}`);
      continue;
    }
    const content = fs.readFileSync(draftPath, 'utf8');
    const result = validatePrDraftBody(content, draftName);
    draftResults.push({ name: draftName, ...result });
    errors.push(...result.errors);
  }

  return { ok: errors.length === 0, errors, draftResults };
}

function main() {
  const result = validatePrTemplateSuite();
  if (!result.ok) {
    console.error('PR template validation FAILED:');
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  const summary = result.draftResults
    .map(
      (d) =>
        `${d.name} (uiNA=${d.uiMarkedNA}, migrationNA=${d.migrationMarkedNA}, securityNA=${d.securityMarkedNA})`,
    )
    .join(', ');
  console.log(`PASS: ${TEMPLATE_REL} and ${result.draftResults.length} representative drafts validated: ${summary}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
