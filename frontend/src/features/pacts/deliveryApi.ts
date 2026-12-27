import { publicEnv } from '../../lib/publicEnv';
import {
  DeliveryApiError,
  type ConfirmSubmissionInput,
  type DeliverySubmission,
  type OpenEvidenceInput,
  type UploadRevisionInput,
} from './types';
import { assertPrivateSubmission, privateEvidencePath } from './privateEvidence';

/**
 * Proof-of-delivery API client (PACT-100 / issue #442).
 *
 * Contract assumptions (see README.md in this folder):
 *   GET  /commitments/:pactId/proof-of-delivery
 *   POST /commitments/:pactId/proof-of-delivery/revisions   (multipart)
 *   POST /commitments/:pactId/proof-of-delivery/confirm     (explicit confirm)
 *   GET  /commitments/:pactId/proof-of-delivery/revisions/:revisionId/evidence/:evidenceId
 *
 * All calls carry `X-Pactum-Address`; mutating calls also carry
 * `X-Idempotency-Key` so retries are safe. Evidence bytes are fetched with the
 * same authenticated header and are never addressed by a public URL.
 */

export interface DeliveryTransport {
  fetchSubmission(
    pactId: string,
    sellerAddress: string,
    signal?: AbortSignal,
  ): Promise<DeliverySubmission | null>;
  uploadRevision(
    input: UploadRevisionInput,
    onProgress: (percent: number) => void,
  ): Promise<DeliverySubmission>;
  confirmSubmission(input: ConfirmSubmissionInput): Promise<DeliverySubmission>;
  openPrivateEvidence(input: OpenEvidenceInput): Promise<Blob>;
}

export const MAX_EVIDENCE_BYTES = 25 * 1024 * 1024;
export const ALLOWED_EVIDENCE_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'application/zip',
];

export function validateUploadFile(file: { name: string; type: string; size: number }):
  | { ok: true }
  | { ok: false; message: string } {
  if (!file.name || file.name.trim().length === 0) {
    return { ok: false, message: 'Choose a file to upload.' };
  }
  if (file.name.length > 255) {
    return { ok: false, message: 'File name must be 255 characters or fewer.' };
  }
  if (file.size <= 0) {
    return { ok: false, message: 'The selected file is empty.' };
  }
  if (file.size > MAX_EVIDENCE_BYTES) {
    return { ok: false, message: 'File is larger than the 25 MB limit.' };
  }
  if (!ALLOWED_EVIDENCE_TYPES.includes(file.type)) {
    return { ok: false, message: 'File type is not supported. Use PDF, PNG, JPEG, WebP, text or ZIP.' };
  }
  return { ok: true };
}

export interface XmlHttpRequestLike {
  upload: { onprogress: ((event: { loaded: number; total: number }) => void) | null };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  status: number;
  responseText: string;
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(body: unknown): void;
  abort(): void;
}

export interface HttpDeliveryTransportOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  xhrFactory?: () => XmlHttpRequestLike;
  /** Test hook for a deterministic clock. */
  now?: () => number;
}

function defaultBaseUrl(): string {
  const env = publicEnv as Record<string, string | undefined> | undefined;
  return env?.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';
}

function defaultXhrFactory(): XmlHttpRequestLike {
  return new XMLHttpRequest() as unknown as XmlHttpRequestLike;
}

export function idempotencyKey(prefix: string, nowMs = Date.now()): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${nowMs}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`;
}

function errorForStatus(status: number, codeFromBody?: string): DeliveryApiError {
  if (codeFromBody === 'STALE') {
    return new DeliveryApiError('STALE', 'This submission changed. Refresh and try again.', {
      status,
      retryable: true,
    });
  }
  if (status === 401) {
    return new DeliveryApiError('UNAUTHORIZED', 'Connect the seller wallet and authenticate again.', {
      status,
      retryable: false,
    });
  }
  if (status === 403) {
    return new DeliveryApiError('FORBIDDEN', 'Only the seller on this pact can manage delivery proof.', {
      status,
      retryable: false,
    });
  }
  if (status === 404) {
    return new DeliveryApiError('NOT_FOUND', 'Proof of delivery was not found.', {
      status,
      retryable: false,
    });
  }
  if (status === 409 || status === 412) {
    return new DeliveryApiError('CONFLICT', 'A newer revision already exists. Refresh first.', {
      status,
      retryable: true,
    });
  }
  if (status === 400 || status === 413 || status === 422) {
    return new DeliveryApiError('VALIDATION', 'The submission details are not valid.', {
      status,
      retryable: false,
    });
  }
  if (status >= 500) {
    return new DeliveryApiError('SERVER', 'The server could not complete this request.', {
      status,
      retryable: true,
    });
  }
  return new DeliveryApiError('NETWORK', 'The request failed. Check your connection.', {
    status,
    retryable: true,
  });
}

function parseErrorCode(bodyText: string): string | undefined {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    return typeof parsed.code === 'string' ? parsed.code : undefined;
  } catch {
    return undefined;
  }
}

export function createHttpDeliveryTransport(
  options: HttpDeliveryTransportOptions = {},
): DeliveryTransport {
  const baseUrl = (options.baseUrl ?? defaultBaseUrl()).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const xhrFactory = options.xhrFactory ?? defaultXhrFactory;

  async function jsonRequest<T>(
    path: string,
    init: RequestInit,
    map: (value: unknown) => T,
    allowNotFound = false,
  ): Promise<T | null> {
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, init);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new DeliveryApiError('ABORTED', 'Request was cancelled.', { retryable: false });
      }
      throw new DeliveryApiError('NETWORK', 'Could not reach the server. Check your connection.');
    }
    if (allowNotFound && res.status === 404) return null;
    if (!res.ok) {
      let text = '';
      try {
        text = await res.text();
      } catch {
        text = '';
      }
      throw errorForStatus(res.status, parseErrorCode(text));
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new DeliveryApiError('VALIDATION', 'Server returned an unreadable response.');
    }
    return map(body);
  }

  return {
    async fetchSubmission(pactId, sellerAddress, signal) {
      return jsonRequest(
        `/commitments/${encodeURIComponent(pactId)}/proof-of-delivery`,
        {
          method: 'GET',
          headers: { 'X-Pactum-Address': sellerAddress },
          signal,
        },
        assertPrivateSubmission,
        true,
      );
    },

    uploadRevision(input, onProgress) {
      return new Promise<DeliverySubmission>((resolve, reject) => {
        if (input.signal?.aborted) {
          reject(new DeliveryApiError('ABORTED', 'Upload was cancelled.', { retryable: false }));
          return;
        }
        const xhr = xhrFactory();
        const form = new FormData();
        form.append('sellerAddress', input.sellerAddress);
        form.append('note', input.note);
        form.append('file', input.file.body, input.file.name);
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          input.signal?.removeEventListener('abort', onAbort);
          fn();
        };
        const onAbort = () => {
          xhr.abort();
          finish(() =>
            reject(new DeliveryApiError('ABORTED', 'Upload was cancelled.', { retryable: false })),
          );
        };
        input.signal?.addEventListener('abort', onAbort, { once: true });

        xhr.open(
          'POST',
          `${baseUrl}/commitments/${encodeURIComponent(input.pactId)}/proof-of-delivery/revisions`,
        );
        xhr.setRequestHeader('X-Pactum-Address', input.sellerAddress);
        xhr.setRequestHeader('X-Idempotency-Key', input.idempotencyKey);
        xhr.upload.onprogress = (event) => {
          if (event.total > 0) {
            const percent = Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100)));
            onProgress(percent);
          }
        };
        xhr.onerror = () => {
          finish(() =>
            reject(
              new DeliveryApiError('NETWORK', 'Upload failed. Check your connection and retry.', {
                retryable: true,
              }),
            ),
          );
        };
        xhr.onabort = () => {
          finish(() =>
            reject(new DeliveryApiError('ABORTED', 'Upload was cancelled.', { retryable: false })),
          );
        };
        xhr.onload = () => {
          if (xhr.status < 200 || xhr.status >= 300) {
            finish(() => reject(errorForStatus(xhr.status, parseErrorCode(xhr.responseText))));
            return;
          }
          try {
            const parsed: unknown = JSON.parse(xhr.responseText);
            const submission = assertPrivateSubmission(parsed);
            onProgress(100);
            finish(() => resolve(submission));
          } catch (error) {
            finish(() =>
              reject(
                error instanceof DeliveryApiError
                  ? error
                  : new DeliveryApiError('VALIDATION', 'Server returned an unreadable response.'),
              ),
            );
          }
        };
        xhr.send(form);
      });
    },

    async confirmSubmission(input) {
      const result = await jsonRequest(
        `/commitments/${encodeURIComponent(input.pactId)}/proof-of-delivery/confirm`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Pactum-Address': input.sellerAddress,
            'X-Idempotency-Key': input.idempotencyKey,
          },
          body: JSON.stringify({
            revisionId: input.revisionId,
            sellerAddress: input.sellerAddress,
            confirmed: true,
          }),
          signal: input.signal,
        },
        assertPrivateSubmission,
      );
      if (!result) {
        throw new DeliveryApiError('SERVER', 'Confirmation returned no submission.', {
          retryable: true,
        });
      }
      return result;
    },

    async openPrivateEvidence(input) {
      const path = privateEvidencePath(input.pactId, input.revisionId, input.evidenceId);
      let res: Response;
      try {
        res = await fetchImpl(`${baseUrl}${path}`, {
          method: 'GET',
          headers: { 'X-Pactum-Address': input.sellerAddress },
        });
      } catch {
        throw new DeliveryApiError('NETWORK', 'Could not open private evidence.');
      }
      if (!res.ok) throw errorForStatus(res.status);
      return res.blob();
    },
  };
}
