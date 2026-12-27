import type { Pool } from 'pg';
import { canonicalJson } from '@pactum/settlement';
import type { DeliveryEvidenceRef } from './deliveryStore';

/**
 * Links uploaded evidence (PACT-075) to a delivery revision (PACT-079 / #430).
 *
 * A revision that references uploaded evidence stores the evidence ids, and its
 * `evidenceDigest` is the sha256 of a canonical manifest of those records. Any
 * party can recompute the digest from the revision's `evidence` list, and the
 * digest changes if an id, version, size, type or content hash changes.
 */

export const DELIVERY_EVIDENCE_MANIFEST_SCHEMA = 'pact-079.delivery-evidence.v1';
export const MAX_EVIDENCE_PER_REVISION = 20;

/** Metadata of one uploaded evidence record. Never includes bytes or keys. */
export interface EvidenceMetadata {
  readonly id: string;
  readonly pactId: string;
  readonly uploaderId: string;
  readonly version: number;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/**
 * Read boundary over the PACT-075 evidence store. `EvidenceStore.getById`
 * satisfies it; only the metadata fields are read.
 */
export interface EvidenceMetadataReader {
  getById(evidenceId: string): Promise<EvidenceMetadata | null>;
}

export function toEvidenceRef(record: EvidenceMetadata): DeliveryEvidenceRef {
  return {
    evidenceId: record.id,
    version: record.version,
    sha256: record.sha256,
    contentType: record.contentType,
    sizeBytes: record.sizeBytes,
  };
}

/** Canonical manifest whose sha256 becomes the revision's `evidenceDigest`. */
export function buildEvidenceManifest(
  pactId: string,
  refs: readonly DeliveryEvidenceRef[],
): string {
  const evidence = [...refs]
    .sort((a, b) => (a.evidenceId < b.evidenceId ? -1 : a.evidenceId > b.evidenceId ? 1 : 0))
    .map((ref) => ({
      evidenceId: ref.evidenceId,
      version: ref.version,
      sha256: ref.sha256,
      contentType: ref.contentType,
      sizeBytes: ref.sizeBytes,
    }));
  return canonicalJson({ schema: DELIVERY_EVIDENCE_MANIFEST_SCHEMA, pactId, evidence });
}

interface EvidenceMetadataRow {
  id: string;
  pact_id: string;
  uploader_id: string;
  version: number;
  content_type: string;
  size_bytes: string | number;
  sha256: string;
}

/** Reads evidence metadata from `pact_evidence` (migration 013). Never selects ciphertext or keys. */
export class PostgresEvidenceMetadataReader implements EvidenceMetadataReader {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async getById(evidenceId: string): Promise<EvidenceMetadata | null> {
    const result = await this.pool.query<EvidenceMetadataRow>(
      `SELECT id, pact_id, uploader_id, version, content_type, size_bytes, sha256
         FROM pact_evidence WHERE id = $1`,
      [evidenceId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      pactId: row.pact_id,
      uploaderId: row.uploader_id,
      version: row.version,
      contentType: row.content_type,
      sizeBytes: Number(row.size_bytes),
      sha256: row.sha256.trim(),
    };
  }
}
