import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const roles = ['buyer', 'seller'];
const tasks = ['onboarding', 'payment', 'dispute'];
const concepts = ['heldFunds', 'fees', 'disputes'];
const severity = ['blocker', 'major', 'minor'];

// Reject unexpected fields so raw notes and identifiers cannot enter study files.
function hasOnlyFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => fields.includes(key));
}

export function evaluate(input) {
  if (!hasOnlyFields(input, ['version', 'source', 'sessions']) || input.version !== 1 || !['observed', 'synthetic'].includes(input.source) ||
      !Array.isArray(input.sessions)) throw new Error('Invalid study envelope');
  const seen = new Set();
  const result = Object.fromEntries(roles.map(role => [role, {
    sessions: 0, completed: 0, tasks: Object.fromEntries(tasks.map(t => [t, { attempted: 0, completed: 0 }])),
    comprehension: Object.fromEntries(concepts.map(c => [c, { assessed: 0, correct: 0 }])),
    dropouts: 0, dropoutReasons: { confusion: 0, technical: 0, time: 0, other: 0 },
  }]));
  const findings = [];
  for (const s of input.sessions) {
    if (!hasOnlyFields(s, ['id', 'role', 'status', 'dropoutReason', 'tasks', 'comprehension', 'findings']) || typeof s.id !== 'string' || !/^P[0-9]{2,4}$/.test(s.id) || seen.has(s.id) || !roles.includes(s.role) ||
        !['completed', 'dropped'].includes(s.status) || !hasOnlyFields(s.tasks, tasks) ||
        !hasOnlyFields(s.comprehension, concepts) ||
        !Array.isArray(s.findings)) throw new Error('Invalid or duplicate session');
    seen.add(s.id);
    const r = result[s.role];
    r.sessions++;
    if (s.status === 'completed') r.completed++;
    else {
      if (!['confusion', 'technical', 'time', 'other'].includes(s.dropoutReason))
        throw new Error('Dropout reason required');
      r.dropouts++;
      r.dropoutReasons[s.dropoutReason]++;
    }
    for (const task of tasks) {
      const value = s.tasks[task];
      if (![true, false, null].includes(value)) throw new Error('Invalid task observation');
      if (value !== null) r.tasks[task].attempted++;
      if (value === true) r.tasks[task].completed++;
    }
    for (const concept of concepts) {
      const value = s.comprehension[concept];
      if (![true, false, null].includes(value)) throw new Error('Invalid comprehension observation');
      if (value !== null) r.comprehension[concept].assessed++;
      if (value === true) r.comprehension[concept].correct++;
    }
    for (const f of s.findings) {
      if (!hasOnlyFields(f, ['severity', 'task', 'code']) || !severity.includes(f.severity) || !tasks.includes(f.task) ||
          typeof f.code !== 'string' || !/^[a-z0-9_]{1,60}$/.test(f.code))
        throw new Error('Invalid finding');
      findings.push({ session: s.id, role: s.role, task: f.task, code: f.code, severity: f.severity });
    }
  }
  findings.sort((a, b) => severity.indexOf(a.severity) - severity.indexOf(b.severity) ||
    a.code.localeCompare(b.code) || a.session.localeCompare(b.session));
  // Coverage is descriptive. Missing task or concept observations in either role
  // cannot be presented as a complete pilot.
  const coverage = roles.every(role =>
    tasks.every(task => result[role].tasks[task].attempted > 0) &&
    concepts.every(concept => result[role].comprehension[concept].assessed > 0));
  const grouped = new Map();
  for (const finding of findings) {
    const key = [finding.severity, finding.task, finding.code].join('|');
    if (!grouped.has(key)) grouped.set(key, {
      severity: finding.severity, task: finding.task, code: finding.code, sessions: new Set(),
    });
    grouped.get(key).sessions.add(finding.session);
  }
  const prioritizedFindings = [...grouped.values()].map(({ sessions, ...finding }) => ({
    ...finding, affectedSessions: sessions.size,
  })).sort((a, b) => severity.indexOf(a.severity) - severity.indexOf(b.severity) ||
    b.affectedSessions - a.affectedSessions || a.code.localeCompare(b.code) || a.task.localeCompare(b.task));
  return { source: input.source, status: input.source === 'synthetic' ? 'fixture_only' :
    coverage ? 'observations_recorded' : 'insufficient_evidence',
    roles: result, findings, prioritizedFindings,
    disclaimer: 'Descriptive pilot results only; no market-fit or population claims.' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = evaluate(JSON.parse(await readFile(process.argv[2], 'utf8')));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
