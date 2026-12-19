/**
 * Proof-of-delivery contract types (PACT-100 / issue #442).
 *
 * Evidence is always described by opaque metadata. There is deliberately no
 * `url`, `publicUrl` or `downloadUrl` field: private evidence is fetched
 * through an authenticated endpoint, never through a shareable public link.
 */

export interface DeliveryEvidenceMeta {
  /** Opaque server-issued id. Never a URL. */
  evidenceId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256?: string;
}

export type DeliveryRevisionStatus = 'draft' | 'submitted' | 'superseded';

export interface DeliveryRevision {
  id: string;
  /** Monotonic human-visible revision number starting at 1. */
  number: number;
  createdAt: string;
  createdBy: string;
  note: string;
  evidence: DeliveryEvidenceMeta;
  status: DeliveryRevisionStatus;
}

export interface DeliveryConfirmationReceipt {
  receiptId: string;
  revisionId: string;
  confirmedAt: string;
  confirmedBy: string;
}

export type DeliverySubmissionStatus =
  | 'draft'
  | 'submitted'
  | 'changes_requested'
  | 'accepted';

export interface DeliverySubmission {
  id: string;
  pactId: string;
  sellerAddress: string;
  status: DeliverySubmissionStatus;
  /** Chronological revision history, oldest first. */
  revisions: DeliveryRevision[];
  currentRevisionId: string | null;
  submittedAt?: string | null;
  confirmationReceipt?: DeliveryConfirmationReceipt | null;
  updatedAt: string;
  /** True when the server reported this snapshot may be behind. */
  stale?: boolean;
}

export interface UploadableFile {
  name: string;
  type: string;
  size: number;
  body: Blob;
}

export interface UploadRevisionInput {
  pactId: string;
  sellerAddress: string;
  file: UploadableFile;
  note: string;
  idempotencyKey: string;
  signal?: AbortSignal;
}

export interface ConfirmSubmissionInput {
  pactId: string;
  sellerAddress: string;
  revisionId: string;
  idempotencyKey: string;
  signal?: AbortSignal;
}

export interface OpenEvidenceInput {
  pactId: string;
  revisionId: string;
  evidenceId: string;
  sellerAddress: string;
}

export type DeliveryErrorCode =
  | 'NETWORK'
  | 'TIMEOUT'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'STALE'
  | 'VALIDATION'
  | 'SERVER'
  | 'ABORTED';

export class DeliveryApiError extends Error {
  readonly code: DeliveryErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: DeliveryErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'DeliveryApiError';
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? (code === 'NETWORK' || code === 'TIMEOUT' || code === 'SERVER');
  }
}
