/**
 * Production Operations Handbook Guard (Pactum #385 / PACT-135)
 *
 * The handbook at docs/payment-pacts/production-operations-handbook.md tells an
 * operator what to run during an incident. A stale or invented command there is
 * worse than no documentation, so this guard keeps the page tied to the tree:
 *
 *   1. every required operational section is present;
 *   2. every relative link resolves inside the repository;
 *   3. every backticked repository path exists;
 *   4. every documented npm script exists in the package the command names;
 *   5. every documented HTTP endpoint appears in the backend source;
 *   6. each required section cites at least one repository artifact;
 *   7. no secret-shaped material (Stellar secret keys, PEM blocks, long hex) is
 *      pasted into the page.
 *
 * Exits 0 when the page is consistent with the tree, 1 with the exact
 * inconsistencies. No network, no dependencies, deterministic output.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HANDBOOK_RELATIVE_PATH = 'docs/payment-pacts/production-operations-handbook.md';

/** Sections a production operations handbook must cover (issue #385). */
export const REQUIRED_SECTIONS = [
  { id: 'ownership', heading: /^##\s+0\..*\bownership\b/im, label: 'ownership and escalation' },
  { id: 'startup', heading: /^##\s+1\..*\bstartup\b/im, label: 'startup' },
  { id: 'alerts', heading: /^##\s+2\..*\balerts\b/im, label: 'alerts and monitoring' },
  {
    id: 'rotation',
    heading: /^##\s+3\..*\bcredential rotation\b/im,
    label: 'credential rotation',
  },
  { id: 'backup', heading: /^##\s+4\..*\bbackup\b/im, label: 'backup and restore' },
  { id: 'dispute', heading: /^##\s+5\..*\bdispute response\b/im, label: 'dispute response' },
  { id: 'walkthrough', heading: /^##\s+6\..*\bwalkthrough\b/im, label: 'staging walkthrough' },
  { id: 'validation', heading: /^##\s+7\..*\bvalidation\b/im, label: 'CI-equivalent validation' },
];

const REPO_PREFIXES = [
  'backend',
  'contracts',
  'deploy',
  'docs',
  'evm',
  'frontend',
  'packages',
  'scripts',
  'sdk',
  'zk',
];

const PATH_EXTENSIONS = [
  '.md',
  '.mjs',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.json',
  '.yml',
  '.yaml',
  '.sql',
  '.rs',
  '.toml',
  '.sh',
  '.css',
];

const SECRET_PATTERNS = [
  { name: 'Stellar secret key (S...)', pattern: /\bS[A-Z2-7]{55}\b/ },
  { name: 'PEM private key block', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: '64+ character hex secret', pattern: /\b[a-f0-9]{64,}\b/ },
  { name: 'bearer token literal', pattern: /\bBearer\s+[A-Za-z0-9._-]{24,}/ },
];

function repoRootFromModule() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/** Split markdown into fenced code blocks (ignored for prose checks) and prose. */
export function splitFences(markdown) {
  const lines = markdown.split(/\r?\n/);
  const prose = [];
  const fences = [];
  let inFence = false;
  let buffer = [];
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (inFence) {
        fences.push(buffer.join('\n'));
        buffer = [];
      }
      inFence = !inFence;
      continue;
    }
    if (inFence) buffer.push(line);
    else prose.push(line);
  }
  if (buffer.length > 0) fences.push(buffer.join('\n'));
  return { prose: prose.join('\n'), fences };
}

function extractInlineCode(prose) {
  const spans = [];
  const pattern = /`([^`\n]+)`/g;
  let match;
  while ((match = pattern.exec(prose)) !== null) spans.push(match[1].trim());
  return spans;
}

function isRepoPath(candidate) {
  if (candidate.includes(' ')) return false;
  if (candidate.startsWith('http://') || candidate.startsWith('https://')) return false;
  if (candidate.includes('*') || candidate.includes('<') || candidate.includes('$')) return false;
  const first = candidate.split('/')[0];
  if (!REPO_PREFIXES.includes(first)) return false;
  return PATH_EXTENSIONS.some((ext) => candidate.endsWith(ext));
}

function existsInside(rootDir, relativeCandidate) {
  const resolved = path.resolve(rootDir, relativeCandidate);
  const relative = path.relative(rootDir, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return { ok: false, escape: true };
  return { ok: fs.existsSync(resolved), escape: false };
}

/** Resolve `npm run <x>` and `npm --prefix <pkg> run <x>` against real scripts. */
export function checkCommandScripts(commands, rootDir) {
  const errors = [];
  let checked = 0;

  const readScripts = (packageDir) => {
    const manifestPath = path.join(packageDir, 'package.json');
    if (!fs.existsSync(manifestPath)) return { scripts: null, manifestPath };
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      return { scripts: manifest.scripts ?? {}, manifestPath };
    } catch (error) {
      return { scripts: null, manifestPath, parseError: error.message };
    }
  };

  for (const command of commands) {
    const prefixed = /npm\s+--prefix\s+(\S+)\s+run\s+([\w:.-]+)/.exec(command);
    const workspace = /npm\s+run\s+([\w:.-]+)\s+--workspace[= ](\S+)/.exec(command);
    const bare = /npm\s+run\s+([\w:.-]+)/.exec(command);

    let packageDir = rootDir;
    let scriptName = null;

    if (prefixed) {
      packageDir = path.resolve(rootDir, prefixed[1]);
      scriptName = prefixed[2];
    } else if (workspace) {
      packageDir = path.resolve(rootDir, workspace[2]);
      scriptName = workspace[1];
    } else if (bare) {
      scriptName = bare[1];
    }

    if (!scriptName) continue;
    checked += 1;

    const { scripts, manifestPath, parseError } = readScripts(packageDir);
    if (parseError) {
      errors.push(`cannot read ${path.relative(rootDir, manifestPath)}: ${parseError}`);
      continue;
    }
    if (!scripts) {
      errors.push(`no package manifest at ${path.relative(rootDir, manifestPath) || '.'}`);
      continue;
    }
    if (!Object.hasOwn(scripts, scriptName)) {
      errors.push(
        `documented script "${scriptName}" does not exist in ${path.relative(rootDir, manifestPath)}`,
      );
    }
  }

  return { checked, errors };
}

/** Every documented HTTP endpoint must appear literally in the backend source. */
export function checkEndpoints(endpoints, rootDir) {
  const backendSources = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        walk(full);
      } else if (/\.(ts|tsx|js|mjs|sql)$/.test(entry.name)) {
        backendSources.push(fs.readFileSync(full, 'utf8'));
      }
    }
  };
  walk(path.join(rootDir, 'backend', 'src'));
  const haystack = backendSources.join('\n');

  const errors = [];
  for (const endpoint of endpoints) {
    if (!haystack.includes(endpoint)) {
      errors.push(`documented endpoint ${endpoint} does not appear in backend/src`);
    }
  }
  return { checked: endpoints.length, errors };
}

export function validateOperationsHandbook(options = {}) {
  const rootDir = options.rootDir ? path.resolve(options.rootDir) : repoRootFromModule();
  const handbookPath = options.handbookPath
    ? path.resolve(options.handbookPath)
    : path.join(rootDir, HANDBOOK_RELATIVE_PATH);

  const errors = [];
  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok && detail) errors.push(detail);
  };

  if (!fs.existsSync(handbookPath)) {
    return {
      valid: false,
      errors: [`handbook not found at ${path.relative(rootDir, handbookPath)}`],
      checks: [
        {
          name: 'handbook exists',
          ok: false,
          detail: `handbook not found at ${path.relative(rootDir, handbookPath)}`,
        },
      ],
      metrics: {},
    };
  }

  const markdown = fs.readFileSync(handbookPath, 'utf8');
  const { prose, fences } = splitFences(markdown);

  // 1. Required sections, and each one must cite at least one artifact.
  const sections = [];
  for (const section of REQUIRED_SECTIONS) {
    const match = section.heading.exec(markdown);
    if (!match) {
      errors.push(`missing required section: ${section.label}`);
      sections.push({ ...section, present: false });
      continue;
    }
    const startIndex = match.index + match[0].length;
    const rest = markdown.slice(startIndex);
    const nextHeading = /^##\s+\d+\./m.exec(rest);
    const body = nextHeading ? rest.slice(0, nextHeading.index) : rest;
    sections.push({ ...section, present: true, body });
  }
  const sectionProblems = sections.filter((section) => !section.present).map((s) => s.label);
  record(
    'required sections present',
    sectionProblems.length === 0,
    sectionProblems.length ? `missing required sections: ${sectionProblems.join(', ')}` : '',
  );

  for (const section of sections) {
    if (!section.present) continue;
    const hasCitation =
      /\]\(.{0,2}\/?[^)]+\.(md|mjs|ts|json|ya?ml)\)/.test(section.body) ||
      /`(?:\.github|backend|packages|docs|deploy|contracts|scripts|sdk)\/[^`]+`/.test(section.body);
    record(
      `section "${section.label}" cites an artifact`,
      hasCitation,
      hasCitation ? '' : `section "${section.label}" does not cite any repository artifact`,
    );
  }

  // 2. Relative links resolve.
  const linkTargets = [];
  const linkPattern = /\[[^\]]*\]\(([^)\s]+)\)/g;
  let linkMatch;
  while ((linkMatch = linkPattern.exec(prose)) !== null) {
    const target = linkMatch[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    linkTargets.push(target.split('#')[0]);
  }
  const linkErrors = [];
  for (const target of linkTargets) {
    const resolved = path.resolve(path.dirname(handbookPath), target);
    const relative = path.relative(rootDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      linkErrors.push(`link escapes the repository: ${target}`);
    } else if (!fs.existsSync(resolved)) {
      linkErrors.push(`broken link: ${target}`);
    }
  }
  record(
    'relative links resolve',
    linkErrors.length === 0,
    linkErrors.length ? linkErrors.join('; ') : '',
  );

  // 3. Backticked repository paths exist.
  const inlineSpans = extractInlineCode(prose);
  const citedPaths = [...new Set(inlineSpans.filter(isRepoPath))];
  const pathErrors = [];
  for (const candidate of citedPaths) {
    const result = existsInside(rootDir, candidate);
    if (result.escape) pathErrors.push(`cited path escapes the repository: ${candidate}`);
    else if (!result.ok) pathErrors.push(`cited path does not exist: ${candidate}`);
  }
  record(
    'cited repository paths exist',
    pathErrors.length === 0,
    pathErrors.length ? pathErrors.join('; ') : '',
  );

  // 4. Documented npm scripts exist.
  const commands = fences
    .join('\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('npm') || line.startsWith('npx'));
  const scriptResult = checkCommandScripts(commands, rootDir);
  record(
    'documented npm scripts exist',
    scriptResult.errors.length === 0,
    scriptResult.errors.join('; '),
  );

  // 5. Documented endpoints exist in backend source.
  const endpointCandidates = inlineSpans.filter((span) => /^\/[a-z0-9/_.:-]*$/i.test(span));
  const endpointResult = checkEndpoints(endpointCandidates, rootDir);
  record(
    'documented endpoints exist in backend source',
    endpointResult.errors.length === 0,
    endpointResult.errors.join('; '),
  );

  // 6. No secret-shaped material.
  const secretHits = [];
  for (const { name, pattern } of SECRET_PATTERNS) {
    const match = pattern.exec(markdown);
    if (match) secretHits.push(`${name}: ${match[0].slice(0, 12)}...`);
  }
  record(
    'no secret material in the handbook',
    secretHits.length === 0,
    secretHits.length ? secretHits.join('; ') : '',
  );

  // 7. The page must be operationally useful, not an empty shell.
  const minWords = Number.isFinite(options.minWords) ? options.minWords : 600;
  const wordCount = prose.split(/\s+/).filter(Boolean).length;
  record(
    'handbook has substantive content',
    wordCount >= minWords,
    wordCount >= minWords ? '' : `handbook prose is only ${wordCount} words`,
  );

  return {
    valid: errors.length === 0,
    errors,
    checks,
    metrics: {
      words: wordCount,
      links: linkTargets.length,
      citedPaths: citedPaths.length,
      commands: commands.length,
      endpoints: endpointResult.checked,
      scripts: scriptResult.checked,
    },
  };
}

function main() {
  const result = validateOperationsHandbook();
  for (const { name, ok } of result.checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  }
  const { words, links, citedPaths, commands, endpoints } = result.metrics;
  console.log(
    `\nChecked ${words} words, ${links} links, ${citedPaths} cited paths, ` +
      `${commands} commands, ${endpoints} endpoints.`,
  );
  if (!result.valid) {
    console.error(
      `\nOperations handbook check FAILED (${result.errors.length} problem(s)):\n  - ` +
        result.errors.join('\n  - '),
    );
    process.exit(1);
  }
  console.log('Operations handbook check passed.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
