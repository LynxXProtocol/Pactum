import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_FIXTURES = join(SCRIPT_DIR, "fixtures", "walkthroughs.synthetic.json");
const DEFAULT_OUT = SCRIPT_DIR;

const SCHEMA_VERSION = 1;
const REQUIRED_CONSENTED_WALKTHROUGHS = 5;
const MIN_COMPLETION_RATE = 0.8;
const MAX_WALKTHROUGHS = 1000;
const EVIDENCE_CLASSES = ["synthetic", "consented_real"];
const RESERVATION_STATUSES = ["reserved", "released", "refunded", "failed", "cancelled"];
const OBJECTION_CATEGORIES = [
  "cost_of_reservation",
  "liquidity_constraint",
  "unclear_release_conditions",
  "timing",
];
const OBJECTION_RESOLUTIONS = [
  "staged_release",
  "escrow_terms_documented",
  "partial_upfront",
  "accepted_risk",
];
const TASK_STATUSES = ["completed", "partially_completed", "not_completed", "not_started"];
const NON_SUCCESSFUL_RESERVATION = new Set(["failed", "cancelled", "refunded"]);
const WALKTHROUGH_KEYS = [
  "id",
  "roles",
  "consent",
  "reservation",
  "objectionToReservation",
  "task",
  "notes",
];
const DATASET_KEYS = ["schemaVersion", "evidenceClass", "dataset", "walkthroughs"];
const CONSENT_KEYS = ["buyer", "seller"];
const RESERVATION_KEYS = ["amount", "asset", "status"];
const OBJECTION_KEYS = ["raised", "category", "resolution", "resolved"];
const TASK_KEYS = ["status"];

const STELLAR_ADDRESS = /^[GTXYZ][A-Z2-7]{55}$/;
const STELLAR_SECRET = /^S[A-Z2-7]{55}$/;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const HEX_64 = /\b[0-9a-fA-F]{64}\b/;
const SENSITIVE_KEY = /secret|mnemonic|private\s*key|passphrase|api[_-]?key|access[_-]?token|auth[_-]?token|seed/i;

export class ValidationError extends Error {
  constructor(errors) {
    super(
      `validation failed: ${errors.map((error) => `${error.path} [${error.code}]`).join("; ")}`,
    );
    this.name = "ValidationError";
    this.errors = errors;
  }
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addError(errors, path, code, requirement) {
  errors.push({ path, code, requirement });
}

function isPlainString(value, maxLength) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    !/[\u0000-\u001F\u007F]/.test(value)
  );
}

function checkAllowedKeys(value, allowed, path, errors) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      addError(errors, `${path}.${key}`, "SCHEMA", "unexpected property");
    }
  }
}

function validateWalkthrough(walkthrough, path, errors, seenIds) {
  if (!isObject(walkthrough)) {
    addError(errors, path, "SCHEMA", "must be an object");
    return;
  }

  checkAllowedKeys(walkthrough, WALKTHROUGH_KEYS, path, errors);

  if (typeof walkthrough.id !== "string" || !/^w-[0-9]{3}$/.test(walkthrough.id)) {
    addError(errors, `${path}.id`, "SCHEMA", "must match /^w-[0-9]{3}$/");
  } else if (seenIds.has(walkthrough.id)) {
    addError(errors, `${path}.id`, "DUPLICATE_ID", `duplicate walkthrough id ${walkthrough.id}`);
  } else {
    seenIds.add(walkthrough.id);
  }

  if (!Array.isArray(walkthrough.roles) || walkthrough.roles.length !== 2) {
    addError(errors, `${path}.roles`, "SCHEMA", "must contain exactly buyer and seller");
  } else {
    const roles = new Set(walkthrough.roles);
    if (roles.size !== 2 || !roles.has("buyer") || !roles.has("seller")) {
      addError(errors, `${path}.roles`, "SCHEMA", "must contain exactly buyer and seller");
    }
  }

  if (!isObject(walkthrough.consent)) {
    addError(errors, `${path}.consent`, "SCHEMA", "must be an object");
  } else {
    checkAllowedKeys(walkthrough.consent, CONSENT_KEYS, `${path}.consent`, errors);
    for (const role of CONSENT_KEYS) {
      if (typeof walkthrough.consent[role] !== "boolean") {
        addError(errors, `${path}.consent.${role}`, "SCHEMA", "must be a boolean");
      }
    }
  }

  if (!isObject(walkthrough.reservation)) {
    addError(errors, `${path}.reservation`, "SCHEMA", "must be an object");
  } else {
    checkAllowedKeys(walkthrough.reservation, RESERVATION_KEYS, `${path}.reservation`, errors);
    if (
      typeof walkthrough.reservation.amount !== "number" ||
      !Number.isFinite(walkthrough.reservation.amount) ||
      walkthrough.reservation.amount <= 0
    ) {
      addError(
        errors,
        `${path}.reservation.amount`,
        "SCHEMA",
        "must be a finite number greater than zero",
      );
    }
    if (
      typeof walkthrough.reservation.asset !== "string" ||
      !/^[A-Z0-9]{2,12}$/.test(walkthrough.reservation.asset)
    ) {
      addError(
        errors,
        `${path}.reservation.asset`,
        "SCHEMA",
        "must be an uppercase alphanumeric asset code of 2-12 characters",
      );
    }
    if (!RESERVATION_STATUSES.includes(walkthrough.reservation.status)) {
      addError(
        errors,
        `${path}.reservation.status`,
        "SCHEMA",
        `must be one of ${RESERVATION_STATUSES.join(", ")}`,
      );
    }
  }

  if (!isObject(walkthrough.objectionToReservation)) {
    addError(errors, `${path}.objectionToReservation`, "SCHEMA", "must be an object");
  } else {
    checkAllowedKeys(
      walkthrough.objectionToReservation,
      OBJECTION_KEYS,
      `${path}.objectionToReservation`,
      errors,
    );

    const objection = walkthrough.objectionToReservation;
    if (typeof objection.raised !== "boolean") {
      addError(errors, `${path}.objectionToReservation.raised`, "SCHEMA", "must be a boolean");
    }
    if (objection.category !== null && !OBJECTION_CATEGORIES.includes(objection.category)) {
      addError(
        errors,
        `${path}.objectionToReservation.category`,
        "SCHEMA",
        `must be null or one of ${OBJECTION_CATEGORIES.join(", ")}`,
      );
    }
    if (objection.resolution !== null && !OBJECTION_RESOLUTIONS.includes(objection.resolution)) {
      addError(
        errors,
        `${path}.objectionToReservation.resolution`,
        "SCHEMA",
        `must be null or one of ${OBJECTION_RESOLUTIONS.join(", ")}`,
      );
    }
    if (typeof objection.resolved !== "boolean") {
      addError(errors, `${path}.objectionToReservation.resolved`, "SCHEMA", "must be a boolean");
    }

    if (objection.raised === false) {
      if (objection.category !== null || objection.resolution !== null || objection.resolved !== false) {
        addError(
          errors,
          `${path}.objectionToReservation`,
          "INVARIANT",
          "a walkthrough without a reservation objection must have null category/resolution and resolved=false",
        );
      }
    } else if (objection.category === null) {
      addError(
        errors,
        `${path}.objectionToReservation.category`,
        "INVARIANT",
        "an active reservation objection must include a category",
      );
    }

    if (objection.resolved !== true && objection.resolution !== null) {
      addError(
        errors,
        `${path}.objectionToReservation.resolution`,
        "INVARIANT",
        "resolution must be null unless the objection is resolved",
      );
    }
    if (objection.resolved === true && objection.resolution === null) {
      addError(
        errors,
        `${path}.objectionToReservation.resolution`,
        "INVARIANT",
        "a resolved objection must include a resolution",
      );
    }
  }

  if (!isObject(walkthrough.task)) {
    addError(errors, `${path}.task`, "SCHEMA", "must be an object");
  } else {
    checkAllowedKeys(walkthrough.task, TASK_KEYS, `${path}.task`, errors);
    if (!TASK_STATUSES.includes(walkthrough.task.status)) {
      addError(
        errors,
        `${path}.task.status`,
        "SCHEMA",
        `must be one of ${TASK_STATUSES.join(", ")}`,
      );
    }
  }

  if (!isPlainString(walkthrough.notes, 500)) {
    addError(
      errors,
      `${path}.notes`,
      "SCHEMA",
      "must be a non-empty string of at most 500 characters without control characters",
    );
  }
}

function scanSensitive(value, path, errors) {
  if (typeof value === "string") {
    if (
      STELLAR_ADDRESS.test(value) ||
      STELLAR_SECRET.test(value) ||
      EMAIL.test(value) ||
      HEX_64.test(value)
    ) {
      addError(
        errors,
        path,
        "SENSITIVE_DATA",
        "value matches a credential, key, seed, address, or email pattern",
      );
    }
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => scanSensitive(item, `${path}[${index}]`, errors));
    return;
  }

  if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) {
        addError(
          errors,
          `${path}.${key}`,
          "SENSITIVE_DATA",
          "property name suggests a secret, key, or credential",
        );
      }
      scanSensitive(child, `${path}.${key}`, errors);
    }
  }
}

export function validateDataset(root) {
  const errors = [];

  if (!isObject(root)) {
    throw new ValidationError([
      { path: "$", code: "SCHEMA", requirement: "dataset must be a JSON object" },
    ]);
  }

  checkAllowedKeys(root, DATASET_KEYS, "$", errors);

  if (root.schemaVersion !== SCHEMA_VERSION) {
    addError(errors, "$.schemaVersion", "SCHEMA", `must be the integer ${SCHEMA_VERSION}`);
  }
  if (!EVIDENCE_CLASSES.includes(root.evidenceClass)) {
    addError(
      errors,
      "$.evidenceClass",
      "SCHEMA",
      `must be one of ${EVIDENCE_CLASSES.join(", ")}`,
    );
  }
  if (!isPlainString(root.dataset, 120)) {
    addError(
      errors,
      "$.dataset",
      "SCHEMA",
      "must be a non-empty string of at most 120 characters without control characters",
    );
  }

  if (!Array.isArray(root.walkthroughs)) {
    addError(errors, "$.walkthroughs", "SCHEMA", "must be an array");
  } else {
    if (root.walkthroughs.length < 1) {
      addError(errors, "$.walkthroughs", "SCHEMA", "must contain at least one walkthrough");
    }
    if (root.walkthroughs.length > MAX_WALKTHROUGHS) {
      addError(errors, "$.walkthroughs", "SCHEMA", `must contain at most ${MAX_WALKTHROUGHS} walkthroughs`);
    }
    const seenIds = new Set();
    root.walkthroughs.forEach((walkthrough, index) =>
      validateWalkthrough(walkthrough, `$.walkthroughs[${index}]`, errors, seenIds),
    );
  }

  if (errors.length > 0) {
    throw new ValidationError(errors);
  }

  scanSensitive(root, "$", errors);
  if (errors.length > 0) {
    throw new ValidationError(errors);
  }

  return root;
}

export function loadDataset(inputPath) {
  let target = resolve(inputPath);
  try {
    if (statSync(target).isDirectory()) {
      const preferred = join(target, "walkthroughs.json");
      const fallback = join(target, "dataset.json");
      target = existsSync(preferred) ? preferred : fallback;
      if (!existsSync(target)) {
        throw new ValidationError([
          { path: target, code: "MISSING_FILE", requirement: "directory must contain walkthroughs.json or dataset.json" },
        ]);
      }
    }
  } catch (error) {
    if (error instanceof ValidationError) {
      throw error;
    }
    if (error && error.code === "ENOENT") {
      throw new ValidationError([
        { path: target, code: "MISSING_FILE", requirement: "fixture file or directory must exist" },
      ]);
    }
    throw error;
  }

  let raw;
  try {
    raw = readFileSync(target, "utf8");
  } catch (error) {
    throw new ValidationError([
      { path: target, code: "MISSING_FILE", requirement: "fixture must be readable" },
    ]);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError([
      { path: target, code: "INVALID_JSON", requirement: "fixture must be valid JSON" },
    ]);
  }

  return validateDataset(parsed);
}

function round4(value) {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

function sanitizeWalkthrough(walkthrough) {
  return {
    id: walkthrough.id,
    roles: [...walkthrough.roles].sort(),
    consent: { buyer: walkthrough.consent.buyer, seller: walkthrough.consent.seller },
    reservationStatus: walkthrough.reservation.status,
    objection: {
      raised: walkthrough.objectionToReservation.raised,
      category: walkthrough.objectionToReservation.category,
      resolved: walkthrough.objectionToReservation.resolved,
    },
    taskStatus: walkthrough.task.status,
  };
}

export function runValidation(root) {
  const dataset = validateDataset(root);
  const walkthroughs = dataset.walkthroughs;

  const consented = walkthroughs.filter(
    (walkthrough) => walkthrough.consent.buyer && walkthrough.consent.seller,
  );
  const excludedConsent = walkthroughs.length - consented.length;
  const rolesCovered = [...new Set(consented.flatMap((walkthrough) => walkthrough.roles))].sort();
  const bothRoles = rolesCovered.includes("buyer") && rolesCovered.includes("seller");
  const completed = consented.filter((walkthrough) => walkthrough.task.status === "completed");
  const completionRate =
    consented.length === 0 ? 0 : round4(completed.length / consented.length);

  const objectionsRaised = consented.filter(
    (walkthrough) => walkthrough.objectionToReservation.raised,
  );
  const objectionsResolved = objectionsRaised.filter(
    (walkthrough) => walkthrough.objectionToReservation.resolved,
  );
  const objectionsUnresolved = objectionsRaised.filter(
    (walkthrough) => !walkthrough.objectionToReservation.resolved,
  );
  const integrityFailures = walkthroughs.filter(
    (walkthrough) =>
      walkthrough.task.status === "completed" &&
      NON_SUCCESSFUL_RESERVATION.has(walkthrough.reservation.status),
  );

  const sufficientEvidence =
    consented.length >= REQUIRED_CONSENTED_WALKTHROUGHS && bothRoles;
  const noUnresolvedObjections = objectionsUnresolved.length === 0;
  const completionThresholdMet = completionRate >= MIN_COMPLETION_RATE;
  const syntheticEvidenceBlock = dataset.evidenceClass !== "consented_real";

  let decision;
  let reason;
  let mechanicsDecision;

  if (integrityFailures.length > 0) {
    decision = "stop";
    reason = "integrity_contradiction";
    mechanicsDecision = "stop";
  } else if (!sufficientEvidence) {
    decision = "insufficient_evidence";
    reason = bothRoles
      ? "insufficient_consented_walkthroughs"
      : "missing_role_coverage";
    mechanicsDecision = "insufficient_evidence";
  } else if (!noUnresolvedObjections) {
    decision = "change";
    reason = "unresolved_reservation_objection";
    mechanicsDecision = "change";
  } else if (!completionThresholdMet) {
    decision = "change";
    reason = "completion_below_threshold";
    mechanicsDecision = "change";
  } else if (syntheticEvidenceBlock) {
    decision = "change";
    reason = "synthetic_evidence_requires_real_validation";
    mechanicsDecision = "proceed";
  } else {
    decision = "proceed";
    reason = "all_criteria_met";
    mechanicsDecision = "proceed";
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    dataset: dataset.dataset,
    evidenceClass: dataset.evidenceClass,
    decision,
    mechanicsDecision,
    reason,
    criteria: {
      requiredConsentedWalkthroughs: REQUIRED_CONSENTED_WALKTHROUGHS,
      minCompletionRate: MIN_COMPLETION_RATE,
      unresolvedObjectionsAllowed: false,
      syntheticEvidenceAllowsProceed: false,
      results: {
        walkthroughs: walkthroughs.length,
        consentedWalkthroughs: consented.length,
        excludedConsent,
        rolesCovered,
        bothRoles,
        completed: completed.length,
        completionRate,
        objectionsRaised: objectionsRaised.length,
        objectionsResolved: objectionsResolved.length,
        objectionsUnresolved: objectionsUnresolved.length,
        integrityFailures: integrityFailures.length,
      },
      checks: {
        sufficientEvidence,
        bothRoles,
        noUnresolvedObjections,
        completionThresholdMet,
        syntheticEvidenceBlock,
      },
    },
    walkthroughs: walkthroughs.map(sanitizeWalkthrough),
  };
}

const REASON_TEXT = {
  integrity_contradiction:
    "A completed task contradicts its reservation state (failed, cancelled, or refunded).",
  insufficient_consented_walkthroughs:
    "Fewer than five walkthroughs have explicit consent from both parties.",
  missing_role_coverage:
    "The consented set does not cover both the buyer and seller roles.",
  unresolved_reservation_objection:
    "At least one walkthrough has an unresolved objection to reserving funds.",
  completion_below_threshold:
    "Observed task completion is below the pre-registered 0.8 threshold.",
  synthetic_evidence_requires_real_validation:
    "Evidence is synthetic; it validates mechanics but cannot establish real demand.",
  all_criteria_met:
    "All pre-registered criteria are met with consented real evidence.",
};

function criterionResult(enabled) {
  return enabled ? "pass" : "fail";
}

export function renderMarkdown(output) {
  const { criteria } = output;
  const results = criteria.results;
  const checks = criteria.checks;
  const lines = [
    "# Payment Pacts funded-agreement validation",
    "",
    `- Dataset: ${output.dataset}`,
    `- Evidence class: \`${output.evidenceClass}\``,
    `- Decision: **${output.decision}**`,
    `- Mechanics decision: **${output.mechanicsDecision}**`,
    `- Reason: \`${output.reason}\``,
    "",
    "## Observed results",
    "",
    "| Metric | Value |",
    "| --- | --- |",
    `| Walkthroughs | ${results.walkthroughs} |`,
    `| Consented walkthroughs | ${results.consentedWalkthroughs} |`,
    `| Excluded for missing consent | ${results.excludedConsent} |`,
    `| Roles covered | ${results.rolesCovered.join(", ") || "none"} |`,
    `| Both roles covered | ${checks.bothRoles ? "yes" : "no"} |`,
    `| Completed tasks | ${results.completed} |`,
    `| Completion rate | ${results.completionRate} |`,
    `| Reservation objections raised | ${results.objectionsRaised} |`,
    `| Reservation objections resolved | ${results.objectionsResolved} |`,
    `| Reservation objections unresolved | ${results.objectionsUnresolved} |`,
    `| Integrity contradictions | ${results.integrityFailures} |`,
    "",
    "## Pre-registered criteria",
    "",
    "| Criterion | Requirement | Result |",
    "| --- | --- | --- |",
    `| Consented walkthroughs | >= ${criteria.requiredConsentedWalkthroughs} | ${criterionResult(checks.sufficientEvidence)} |`,
    `| Role coverage | both buyer and seller | ${criterionResult(checks.bothRoles)} |`,
    `| Unresolved reservation objections | 0 | ${criterionResult(checks.noUnresolvedObjections)} |`,
    `| Completion rate | >= ${criteria.minCompletionRate} | ${criterionResult(checks.completionThresholdMet)} |`,
    `| Synthetic evidence | cannot yield proceed | ${criterionResult(checks.syntheticEvidenceBlock)} |`,
    "",
    "## Walkthroughs",
    "",
    "| ID | Roles | Consent | Reservation | Objection | Task |",
    "| --- | --- | --- | --- | --- | --- |",
    ...output.walkthroughs.map(
      (walkthrough) =>
        `| ${walkthrough.id} | ${walkthrough.roles.join(", ")} | ${walkthrough.consent.buyer && walkthrough.consent.seller ? "both" : "incomplete"} | ${walkthrough.reservationStatus} | ${walkthrough.objection.raised ? `${walkthrough.objection.category ?? "unspecified"} (${walkthrough.objection.resolved ? "resolved" : "unresolved"})` : "none"} | ${walkthrough.taskStatus} |`,
    ),
    "",
    "## Decision rationale",
    "",
    REASON_TEXT[output.reason] ?? "The decision did not match a pre-registered reason code.",
    "",
    "The decision is based only on the supplied fixtures and the criteria above. It reports observed task completion and objection handling; it does not infer or claim demand.",
    "",
    "## Mechanics versus demand",
    "",
    output.mechanicsDecision === "proceed"
      ? "The funded-agreement flow behaved correctly end to end in these walkthroughs (consent, reservation, objection handling, and observed completion)."
      : output.mechanicsDecision === "change"
        ? "The funded-agreement flow has at least one mechanics gap that must be addressed before broader use."
        : "The funded-agreement flow could not be evaluated cleanly from these walkthroughs.",
    "",
    output.decision === "change" && output.reason === "synthetic_evidence_requires_real_validation"
      ? "Because the evidence is synthetic, the product decision is to run consented real-world walkthroughs before treating this as demand. Perfect synthetic mechanics would not justify a proceed claim."
      : "No demand claim is made by this report.",
    "",
    "## Compatibility and scope",
    "",
    "This harness changes no application, protocol, contract, or API behavior. Existing commitment states and callers remain untouched. The funded-agreement model here is a validation fixture and decision contract only; it does not alter `contracts/registry` or any backend route.",
    "",
    "## Reproduce",
    "",
    "Run from the repository root:",
    "",
    "```sh",
    "node docs/product/payment-pacts/validate.mjs",
    "```",
    "",
    'This run processed the dataset passed via `--fixtures` and wrote `decision.json` and `decision.md` to the harness directory. The default command above reproduces the committed synthetic dataset.',
    "",
    "Run the automated checks:",
    "",
    "```sh",
    "node --test docs/product/payment-pacts/validate.test.mjs",
    "```",
    "",
  ];

  return lines.join("\n");
}

function parseArgs(argv) {
  const args = {
    fixtures: DEFAULT_FIXTURES,
    out: DEFAULT_OUT,
    expect: null,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--fixtures") {
      args.fixtures = argv[index + 1];
      index += 1;
      if (!args.fixtures) {
        throw new Error("--fixtures requires a path");
      }
    } else if (argument === "--out") {
      args.out = argv[index + 1];
      index += 1;
      if (!args.out) {
        throw new Error("--out requires a directory");
      }
    } else if (argument === "--expect") {
      args.expect = argv[index + 1];
      index += 1;
      if (!args.expect) {
        throw new Error("--expect requires a decision");
      }
    } else if (argument === "--help" || argument === "-h") {
      args.help = true;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }

  return args;
}

const HELP = `Usage: node validate.mjs [--fixtures <path>] [--out <dir>] [--expect <decision>]

Reads a funded-agreement walkthrough dataset and writes deterministic
decision.json and decision.md outputs.

Exit codes:
  0  a decision was produced (and matches --expect when provided)
  1  input, schema, or sensitive-data validation failed
  2  --expect did not match the produced decision
`;

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`error: ${error.message}\n`);
    process.exit(1);
  }

  if (args.help) {
    process.stdout.write(HELP);
    return;
  }

  let output;
  try {
    output = runValidation(loadDataset(args.fixtures));
  } catch (error) {
    if (error instanceof ValidationError) {
      process.stderr.write("validation failed:\n");
      for (const item of error.errors) {
        process.stderr.write(`  - ${item.path} [${item.code}]: ${item.requirement}\n`);
      }
      process.exit(1);
    }
    throw error;
  }

  mkdirSync(args.out, { recursive: true });
  writeFileSync(join(args.out, "decision.json"), `${JSON.stringify(output, null, 2)}\n`);
  writeFileSync(join(args.out, "decision.md"), renderMarkdown(output));

  const verdict =
    output.decision === "proceed" ? "PASS" : output.decision === "stop" ? "FAIL" : "REVIEW";
  process.stdout.write(`${verdict}: ${output.decision} (${output.reason})\n`);

  if (args.expect && args.expect !== output.decision) {
    process.stderr.write(`expected decision "${args.expect}" but got "${output.decision}"\n`);
    process.exit(2);
  }
}

const isEntryPoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryPoint) {
  main();
}