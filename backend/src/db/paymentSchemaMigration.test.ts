import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { calculateMigrationChecksum } from './timescale';
import { validateMigrationPrefixList } from './migration-validator';

interface PriorSchemaSnapshot {
  version: string;
  capturedAtMigration: string;
  legacyMigrations: Array<{ file: string; sha256: string }>;
  legacyTables: string[];
}

const dbDir = __dirname;
const migrationsDir = path.join(dbDir, 'migrations');
const rollbacksDir = path.join(dbDir, 'rollbacks');
const fixturePath = path.join(
  dbDir,
  '..',
  '..',
  'tests',
  'fixtures',
  'payment-schema-prior-014.json',
);

function readSnapshot(): PriorSchemaSnapshot {
  return JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as PriorSchemaSnapshot;
}

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '');
}

function listedObjects(sql: string): { tables: string[]; views: string[] } {
  const clean = stripSqlComments(sql);
  const tables = [...clean.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_][a-z0-9_]*)/gi)].map(
    (match) => match[1],
  );
  const views = [...clean.matchAll(/CREATE (?:OR REPLACE )?VIEW\s+([a-z_][a-z0-9_]*)/gi)].map(
    (match) => match[1],
  );
  return { tables, views };
}

describe('Additive payment-schema migration baseline (PACT-020 / #399)', () => {
  it('keeps every historical migration byte-for-byte compatible with the prior snapshot', () => {
    const snapshot = readSnapshot();
    assert.equal(snapshot.version, 'payment-schema-snapshot.v1');
    assert.equal(snapshot.capturedAtMigration, '014_user_notification_preferences.sql');

    const pre015Files = fs
      .readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql') && file < '015')
      .sort();
    assert.deepEqual(
      pre015Files,
      snapshot.legacyMigrations.map((entry) => entry.file).sort(),
      'A historical migration was added, removed, or renamed',
    );

    for (const entry of snapshot.legacyMigrations) {
      const sql = fs.readFileSync(path.join(migrationsDir, entry.file), 'utf8');
      assert.equal(
        calculateMigrationChecksum(sql),
        entry.sha256,
        `Historical migration ${entry.file} changed`,
      );
    }
  });

  it('adds migration 020 after the snapshot with a unique sequential prefix', () => {
    const snapshot = readSnapshot();
    const files = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql'));
    const result = validateMigrationPrefixList(files);
    assert.equal(result.valid, true, result.errors.join('; '));

    const newFiles = files.filter((file) => file >= '020').sort();
    assert.deepEqual(newFiles, ['020_payment_schema_baseline.sql']);
    assert.equal(result.prefixMap.get('020')?.length, 1, 'Prefix 020 must remain unique');
    assert.ok(
      files.every(
        (file) => snapshot.legacyMigrations.some((e) => e.file === file) || file >= '015',
      ),
    );
    assert.deepEqual([...result.duplicates.keys()].sort(), ['012', '013', '019']);
  });

  it('migration 020 is additive, idempotent, and does not alter legacy relations', () => {
    const snapshot = readSnapshot();
    const sql = fs.readFileSync(
      path.join(migrationsDir, '020_payment_schema_baseline.sql'),
      'utf8',
    );
    const clean = stripSqlComments(sql);

    const objects = listedObjects(sql);
    assert.deepEqual(objects.tables, ['payment_pacts', 'payment_events']);
    assert.deepEqual(objects.views, ['payment_pact_legacy_projection']);

    const destructiveStatements =
      clean.match(/^\s*(ALTER|DROP|TRUNCATE|DELETE|UPDATE|INSERT|GRANT|REVOKE)\b/gim) ?? [];
    assert.deepEqual(
      destructiveStatements,
      [],
      'Migration 020 must not contain destructive or privilege-changing statements',
    );

    for (const legacyTable of snapshot.legacyTables) {
      const pattern = new RegExp(
        `\\b${legacyTable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
        'i',
      );
      assert.equal(
        pattern.test(clean),
        false,
        `Migration 020 must not touch legacy relation ${legacyTable}`,
      );
    }

    assert.match(clean, /CREATE TABLE IF NOT EXISTS payment_pacts/);
    assert.match(clean, /CREATE TABLE IF NOT EXISTS payment_events/);
    assert.match(clean, /CHECK \(funding_state IN/);
    assert.match(clean, /UNIQUE \(source_transaction_hash, source_event_index\)/);
    assert.match(clean, /WHEN 'refunded' THEN NULL/);
    assert.match(clean, /WHEN 'cancelled' THEN NULL/);
  });

  it('manual rollback removes only 020 objects and leaves the prior schema recoverable', () => {
    const snapshot = readSnapshot();
    const rollbackSql = fs.readFileSync(
      path.join(rollbacksDir, '020_payment_schema_baseline_rollback.sql'),
      'utf8',
    );
    const cleanRollback = stripSqlComments(rollbackSql);

    const rollbackFiles = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql'));
    assert.equal(
      rollbackFiles.some((file) => file.includes('rollback')),
      false,
      'Rollback scripts must never be auto-applied from migrations/',
    );

    const dropStatements = [
      ...cleanRollback.matchAll(/DROP\s+(VIEW|TABLE)\s+IF\s+EXISTS\s+([a-z_][a-z0-9_]*)/gi),
    ].map((match) => ({ kind: match[1].toLowerCase(), name: match[2] }));
    assert.deepEqual(dropStatements, [
      { kind: 'view', name: 'payment_pact_legacy_projection' },
      { kind: 'table', name: 'payment_events' },
      { kind: 'table', name: 'payment_pacts' },
    ]);
    assert.doesNotMatch(cleanRollback, /\bCASCADE\b/i);
    assert.doesNotMatch(cleanRollback, /\bschema_migrations\b/i);
    for (const legacyTable of snapshot.legacyTables) {
      assert.doesNotMatch(cleanRollback, new RegExp(`\\b${legacyTable}\\b`, 'i'));
    }

    // Simulate apply then manual recovery against the realistic prior snapshot.
    const migration = listedObjects(
      fs.readFileSync(path.join(migrationsDir, '020_payment_schema_baseline.sql'), 'utf8'),
    );
    const afterApply = new Set([...snapshot.legacyTables, ...migration.tables]);
    assert.equal(afterApply.size, snapshot.legacyTables.length + 2);

    for (const drop of dropStatements) {
      if (drop.kind === 'table') afterApply.delete(drop.name);
    }
    assert.deepEqual(
      [...afterApply].sort(),
      [...snapshot.legacyTables].sort(),
      'Rollback must restore exactly the prior table set',
    );
  });
});
