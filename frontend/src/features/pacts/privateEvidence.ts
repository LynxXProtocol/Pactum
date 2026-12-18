import { DeliveryApiError, type DeliveryEvidenceMeta, type DeliverySubmission } from './types';

/**
 * Private evidence guard (PACT-100).
 *
 * The backend contract returns opaque evidence ids and requires an
 * authenticated request header to read bytes. A response that contains any
 * public-link field or a URL-shaped evidence id is rejected, so a backend
 * regression cannot silently turn private evidence into a shareable link.
 */

const EVIDENCE_ID = /^[A-Za-z0-9_-]{8,128}$/;
const PUBLIC_URL_FIELDS = [
  'url',
  'publicUrl',
  'public_url',
  'downloadUrl',
  'download_url',
  'shareUrl',
  'share_url',
  'href',
  'path',
];

export function isPrivateEvidenceId(value: unknown): value is string {
  return typeof value === 'string' && EVIDENCE_ID.test(value);
}

export function assertPrivateEvidenceMeta(evidence: unknown): DeliveryEvidenceMeta {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw new DeliveryApiError('VALIDATION', 'Malformed evidence metadata.');
  }
  const record = evidence as Record<string, unknown>;
  for (const field of PUBLIC_URL_FIELDS) {
    if (field in record) {
      throw new DeliveryApiError(
        'VALIDATION',
        'Private evidence must not expose a public link.',
      );
    }
  }
  if (!isPrivateEvidenceId(record.evidenceId)) {
    throw new DeliveryApiError('VALIDATION', 'Evidence id must be an opaque identifier.');
  }
  if (
    typeof record.fileName !== 'string' ||
    record.fileName.length === 0 ||
    record.fileName.length > 255
  ) {
    throw new DeliveryApiError('VALIDATION', 'Evidence file name is invalid.');
  }
  if (
    typeof record.contentType !== 'string' ||
    record.contentType.length === 0 ||
    record.contentType.length > 128
  ) {
    throw new DeliveryApiError('VALIDATION', 'Evidence content type is invalid.');
  }
  if (
    typeof record.sizeBytes !== 'number' ||
    !Number.isFinite(record.sizeBytes) ||
    record.sizeBytes < 0
  ) {
    throw new DeliveryApiError('VALIDATION', 'Evidence size is invalid.');
  }
  if (record.sha256 !== undefined && typeof record.sha256 !== 'string') {
    throw new DeliveryApiError('VALIDATION', 'Evidence checksum is invalid.');
  }
  return {
    evidenceId: record.evidenceId,
    fileName: record.fileName,
    contentType: record.contentType,
    sizeBytes: record.sizeBytes,
    ...(record.sha256 ? { sha256: record.sha256 } : {}),
  };
}

/** Validates a submission snapshot before it reaches UI state. */
export function assertPrivateSubmission(snapshot: unknown): DeliverySubmission {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new DeliveryApiError('VALIDATION', 'Malformed proof-of-delivery response.');
  }
  const record = snapshot as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.pactId !== 'string') {
    throw new DeliveryApiError('VALIDATION', 'Submission identity is invalid.');
  }
  if (typeof record.sellerAddress !== 'string' || !Array.isArray(record.revisions)) {
    throw new DeliveryApiError('VALIDATION', 'Submission fields are invalid.');
  }
  const revisions = record.revisions.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new DeliveryApiError('VALIDATION', 'Malformed delivery revision.');
    }
    const rev = raw as Record<string, unknown>;
    if (
      typeof rev.id !== 'string' ||
      typeof rev.number !== 'number' ||
      typeof rev.createdAt !== 'string' ||
      typeof rev.createdBy !== 'string' ||
      typeof rev.note !== 'string' ||
      typeof rev.status !== 'string' ||
      !['draft', 'submitted', 'superseded'].includes(rev.status)
    ) {
      throw new DeliveryApiError('VALIDATION', 'Delivery revision fields are invalid.');
    }
    return {
      id: rev.id,
      number: rev.number,
      createdAt: rev.createdAt,
      createdBy: rev.createdBy,
      note: rev.note,
      status: rev.status as DeliveryRevisionStatusValue,
      evidence: assertPrivateEvidenceMeta(rev.evidence),
    };
  });
  const receipt = record.confirmationReceipt;
  if (
    receipt !== undefined &&
    receipt !== null &&
    (typeof receipt !== 'object' ||
      typeof (receipt as Record<string, unknown>).receiptId !== 'string')
  ) {
    throw new DeliveryApiError('VALIDATION', 'Confirmation receipt is invalid.');
  }
  return {
    id: record.id,
    pactId: record.pactId,
    sellerAddress: record.sellerAddress,
    status: record.status as DeliverySubmission['status'],
    revisions,
    currentRevisionId:
      typeof record.currentRevisionId === 'string' ? record.currentRevisionId : null,
    submittedAt: typeof record.submittedAt === 'string' ? record.submittedAt : null,
    confirmationReceipt: (receipt ?? null) as DeliverySubmission['confirmationReceipt'],
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString(),
    stale: record.stale === true,
  };
}

type DeliveryRevisionStatusValue = DeliverySubmission['revisions'][number]['status'];

/** Builds the authenticated private read path. Never returns a public link. */
export function privateEvidencePath(pactId: string, revisionId: string, evidenceId: string): string {
  if (!isPrivateEvidenceId(evidenceId)) {
    throw new DeliveryApiError('VALIDATION', 'Evidence id must be an opaque identifier.');
  }
  return `/commitments/${encodeURIComponent(pactId)}/proof-of-delivery/revisions/${encodeURIComponent(
    revisionId,
  )}/evidence/${encodeURIComponent(evidenceId)}`;
}
