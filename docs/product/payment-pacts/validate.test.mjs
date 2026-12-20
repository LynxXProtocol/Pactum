import { spawnSync } from "node:child_process";
import { deepEqual } from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { ValidationError, loadDataset, runValidation } from "./validate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MAIN_FIXTURE = join(HERE, "fixtures", "walkthroughs.synthetic.json");
const PROCEED_FIXTURE = join(HERE, "fixtures", "positive", "proceed-branch.json");
const NEGATIVE = (name) => join(HERE, "fixtures", "negative", `${name}.json`);
const DECISION_JSON = join(HERE, "decision.json");
const SCRIPT = join(HERE, "validate.mjs");

function load(name) {
  return loadDataset(name);
}

function expectValidationError(value, code, path) {
  try {
    runValidation(value);
  } catch (error) {
    if (!(error instanceof ValidationError)) {
      throw error;
    }
    const match = error.errors.find((item) => item.code === code && item.path === path);
    if (!match) {
      throw new Error(
        `expected ${code} at ${path}, got: ${error.errors.map((item) => `${item.path} [${item.code}]`).join("; ")}`,
      );
    }
    return error;
  }
  throw new Error(`expected ValidationError containing ${code} at ${path}`);
}

test("main synthetic dataset reports observed completion and a demand-neutral change decision", () => {
  const output = runValidation(load(MAIN_FIXTURE));

  deepEqual(output.decision, "change");
  deepEqual(output.mechanicsDecision, "proceed");
  deepEqual(output.reason, "synthetic_evidence_requires_real_validation");
  deepEqual(output.criteria.results, {
    walkthroughs: 5,
    consentedWalkthroughs: 5,
    excludedConsent: 0,
    rolesCovered: ["buyer", "seller"],
    bothRoles: true,
    completed: 4,
    completionRate: 0.8,
    objectionsRaised: 3,
    objectionsResolved: 3,
    objectionsUnresolved: 0,
    integrityFailures: 0,
  });
  deepEqual(output.criteria.checks, {
    sufficientEvidence: true,
    bothRoles: true,
    noUnresolvedObjections: true,
    completionThresholdMet: true,
    syntheticEvidenceBlock: true,
  });
});

test("consented_real dataset that meets every criterion yields proceed", () => {
  const output = runValidation(load(PROCEED_FIXTURE));

  deepEqual(output.decision, "proceed");
  deepEqual(output.mechanicsDecision, "proceed");
  deepEqual(output.reason, "all_criteria_met");
  deepEqual(output.criteria.results.completionRate, 1);
  deepEqual(output.criteria.results.objectionsUnresolved, 0);
});

test("fewer than five consented walkthroughs yields insufficient_evidence", () => {
  const output = runValidation(load(NEGATIVE("insufficient")));

  deepEqual(output.decision, "insufficient_evidence");
  deepEqual(output.reason, "insufficient_consented_walkthroughs");
  deepEqual(output.mechanicsDecision, "insufficient_evidence");
  deepEqual(output.criteria.results.consentedWalkthroughs, 3);
});

test("an unresolved reservation objection forces change", () => {
  const output = runValidation(load(NEGATIVE("unresolved-objection")));

  deepEqual(output.decision, "change");
  deepEqual(output.reason, "unresolved_reservation_objection");
  deepEqual(output.mechanicsDecision, "change");
  deepEqual(output.criteria.results.objectionsUnresolved, 1);
});

test("completion below the pre-registered threshold forces change", () => {
  const output = runValidation(load(NEGATIVE("low-completion")));

  deepEqual(output.decision, "change");
  deepEqual(output.reason, "completion_below_threshold");
  deepEqual(output.mechanicsDecision, "change");
  deepEqual(output.criteria.results.completed, 3);
  deepEqual(output.criteria.results.completionRate, 0.6);
});

test("a completed task that contradicts its reservation yields stop", () => {
  const output = runValidation(load(NEGATIVE("integrity-contradiction")));

  deepEqual(output.decision, "stop");
  deepEqual(output.reason, "integrity_contradiction");
  deepEqual(output.mechanicsDecision, "stop");
  deepEqual(output.criteria.results.integrityFailures, 1);
});

test("sensitive data in free text is rejected without echoing the value", () => {
  const raw = JSON.parse(readFileSync(NEGATIVE("sensitive-data"), "utf8"));
  const error = expectValidationError(raw, "SENSITIVE_DATA", "$.walkthroughs[1].notes");

  if (error.message.includes("buyer@example.invalid")) {
    throw new Error("validation error leaked a private value");
  }
});

test("a walkthrough missing the seller role is a schema failure", () => {
  const raw = JSON.parse(readFileSync(NEGATIVE("missing-role"), "utf8"));
  expectValidationError(raw, "SCHEMA", "$.walkthroughs[1].roles");
});

test("unknown top-level properties are rejected", () => {
  const dataset = load(MAIN_FIXTURE);
  dataset.leakedField = "not allowed";

  expectValidationError(dataset, "SCHEMA", "$.leakedField");
});

test("an unresolved objection with a resolution is rejected by invariant checks", () => {
  const dataset = load(MAIN_FIXTURE);
  dataset.walkthroughs[0].objectionToReservation.raised = true;
  dataset.walkthroughs[0].objectionToReservation.category = "timing";
  dataset.walkthroughs[0].objectionToReservation.resolved = false;
  dataset.walkthroughs[0].objectionToReservation.resolution = "staged_release";

  expectValidationError(
    dataset,
    "INVARIANT",
    "$.walkthroughs[0].objectionToReservation.resolution",
  );
});

test("validation output is deterministic across repeated runs", () => {
  const first = runValidation(load(MAIN_FIXTURE));
  const second = runValidation(load(MAIN_FIXTURE));

  deepEqual(first, second);
});

test("committed decision.json matches the current harness output", () => {
  if (!existsSync(DECISION_JSON)) {
    throw new Error("decision.json is missing; run validate.mjs to regenerate it");
  }

  deepEqual(runValidation(load(MAIN_FIXTURE)), JSON.parse(readFileSync(DECISION_JSON, "utf8")));
});

test("CLI exits zero when --expect matches and writes deterministic artifacts", () => {
  const out = mkdtempSync(join(tmpdir(), "pact-cli-ok-"));
  const result = spawnSync(
    process.execPath,
    [SCRIPT, "--fixtures", MAIN_FIXTURE, "--out", out, "--expect", "change"],
    { encoding: "utf8" },
  );

  if (result.status !== 0) {
    throw new Error(`expected exit 0, got ${result.status}: ${result.stderr}`);
  }
  if (!existsSync(join(out, "decision.json")) || !existsSync(join(out, "decision.md"))) {
    throw new Error("CLI did not write decision.json and decision.md");
  }
  deepEqual(JSON.parse(readFileSync(join(out, "decision.json"), "utf8")), runValidation(load(MAIN_FIXTURE)));
});

test("CLI exits two when --expect does not match", () => {
  const out = mkdtempSync(join(tmpdir(), "pact-cli-expect-"));
  const result = spawnSync(
    process.execPath,
    [SCRIPT, "--fixtures", MAIN_FIXTURE, "--out", out, "--expect", "proceed"],
    { encoding: "utf8" },
  );

  if (result.status !== 2) {
    throw new Error(`expected exit 2, got ${result.status}: ${result.stderr}`);
  }
});

test("CLI exits one for a missing fixture and invalid JSON", () => {
  const missing = spawnSync(
    process.execPath,
    [SCRIPT, "--fixtures", join(HERE, "fixtures", "does-not-exist.json"), "--out", tmpdir()],
    { encoding: "utf8" },
  );
  if (missing.status !== 1) {
    throw new Error(`expected exit 1 for missing fixture, got ${missing.status}`);
  }

  const invalidDir = mkdtempSync(join(tmpdir(), "pact-cli-invalid-"));
  const invalidPath = join(invalidDir, "broken.json");
  writeFileSync(invalidPath, "{ not json", "utf8");
  const invalid = spawnSync(
    process.execPath,
    [SCRIPT, "--fixtures", invalidPath, "--out", tmpdir()],
    { encoding: "utf8" },
  );
  if (invalid.status !== 1) {
    throw new Error(`expected exit 1 for invalid JSON, got ${invalid.status}`);
  }
  if (invalid.stderr.includes("{ not json")) {
    throw new Error("invalid JSON error leaked file contents");
  }
});

test("CLI exits one and does not leak sensitive values for sensitive fixtures", () => {
  const result = spawnSync(
    process.execPath,
    [SCRIPT, "--fixtures", NEGATIVE("sensitive-data"), "--out", tmpdir()],
    { encoding: "utf8" },
  );

  if (result.status !== 1) {
    throw new Error(`expected exit 1, got ${result.status}`);
  }
  if (result.stderr.includes("buyer@example.invalid")) {
    throw new Error("CLI stderr leaked a sensitive value");
  }
  if (!result.stderr.includes("SENSITIVE_DATA")) {
    throw new Error("CLI stderr did not report the sensitive-data code");
  }
});