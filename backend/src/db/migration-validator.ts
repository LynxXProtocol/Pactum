/**
 * migration-validator.ts — Validates migration filename prefix uniqueness (Pactum #232).
 */

export interface MigrationValidationResult {
  valid: boolean;
  errors: string[];
  prefixMap: Map<string, string[]>;
  duplicates: Map<string, string[]>;
}

/**
 * Validates database migrations for unique numeric prefixes, allowing only the
 * exact grandfathered historical filename groups already present on main.
 */
export function validateMigrationPrefixList(files: string[]): MigrationValidationResult {
  const errors: string[] = [];
  const prefixMap = new Map<string, string[]>();
  const duplicates = new Map<string, string[]>();

  const sqlFiles = files.filter((f) => f.endsWith('.sql'));

  for (const file of sqlFiles) {
    const match = file.match(/^(\d{3})_/);
    if (!match) {
      errors.push(
        `Invalid migration filename format: '${file}'. Must start with a 3-digit zero-padded numeric prefix (e.g. 001_name.sql).`,
      );
      continue;
    }

    const prefix = match[1];
    const existing = prefixMap.get(prefix) || [];
    existing.push(file);
    prefixMap.set(prefix, existing);

    if (existing.length > 1) {
      duplicates.set(prefix, existing);
    }
  }

  // Existing applied migrations are keyed by their full filename and checksum.
  // Do not rename historic files; only these known collisions are grandfathered.
  const legacyGroups: Readonly<Record<string, readonly string[]>> = {
    '012': ['012_auth_and_pacts.sql', '012_profile_data_controls.sql', '012_transaction_intents.sql'],
    '013': ['013_evidence.sql', '013_paid_history_facts_and_corrections.sql'],
    '019': ['019_delivery_revisions.sql', '019_pact_payment_projections.sql'],
  };
  for (const [prefix, colliding] of duplicates.entries()) {
    const legacy = legacyGroups[prefix];
    if (legacy && colliding.every((file) => legacy.includes(file))) continue;
    errors.push(`Duplicate migration prefix '${prefix}' shared by: ${colliding.join(', ')}`);
  }

  return {
    valid: errors.length === 0,
    errors,
    prefixMap,
    duplicates,
  };
}
