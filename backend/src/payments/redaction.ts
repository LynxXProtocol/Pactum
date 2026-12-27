/**
 * Privacy-safe redaction primitives for Payment Pacts structured logging
 * (issue #365).
 *
 * Ensures evidence URLs, bearer/JWT/query tokens, plaintext agreement terms,
 * and signing material never reach logs, error details, or diagnostic strings,
 * while preserving safe support identifiers (operationId, correlationId,
 * supportId, pactId, digests, and state transitions).
 */

export const REDACTED_VALUE = '[REDACTED]';
export const REDACTED_SECRET_KEY = '[REDACTED_SECRET_KEY]';
export const REDACTED_TOKEN = '[REDACTED_TOKEN]';
export const REDACTED_EVIDENCE_URL = '[REDACTED_EVIDENCE_URL]';
export const REDACTED_SIGNING_MATERIAL = '[REDACTED_SIGNING_MATERIAL]';
export const REDACTED_BINARY = '[REDACTED_BINARY]';

const DEFAULT_MAX_DEPTH = 6;

const PEM_PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const STELLAR_SECRET_VALUE_PATTERN = /\bS[A-Z2-7]{55}\b/g;

const STORAGE_URI_PATTERN = /\b(?:s3|gs|ipfs):\/\/[^\s"'<>)}\]]+/gi;

const HTTP_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>)}\]]+/gi;

const EVIDENCE_PATH_PATTERN =
  /\/(?:evidence|attachments|deliverables|uploads|private-files|pacts\/public-receipts)(?:\/|$|\?)/i;

const SIGNED_URL_QUERY_PATTERN =
  /(?:^|[?&])(?:x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|signature|sig|read_token|download_token|presigned)=/i;

const SENSITIVE_QUERY_PARAM_PATTERN =
  /([?&](?:token|access_token|refresh_token|read_token|download_token|session_token|operator_token|auth|authorization|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|api_key|apikey|key|secret|password|passphrase|xdr|signed_xdr|unsigned_xdr|envelope)=)[^&\s#]+/gi;

const RECEIPT_PATH_INLINE_PATTERN = /((?:\/api)?\/pacts\/public-receipts)\/[^?\s#]+/gi;

const AUTH_SCHEME_VALUE_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;

const JWT_VALUE_PATTERN =
  /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g;

const EXACT_SENSITIVE_KEYS = new Set<string>([
  // Evidence URLs & private evidence payloads
  'evidence',
  'evidence_url',
  'evidence_uri',
  'evidence_link',
  'evidence_path',
  'evidence_body',
  'evidence_content',
  'evidence_payload',
  'delivery_evidence',
  'signed_url',
  'signed_uri',
  'presigned_url',
  'presigned_uri',
  'download_url',
  'download_uri',
  'upload_url',
  'upload_uri',
  'attachment_url',
  'attachment_uri',
  'file_url',
  'storage_url',

  // Tokens & credentials
  'token',
  'authorization',
  'auth_header',
  'cookie',
  'set_cookie',
  'password',
  'passwd',
  'passphrase',
  'api_key',
  'secret',
  'secret_key',
  'jwt',
  'bearer',
  'x_support_operator_token',

  // Plaintext terms & private agreement content
  'terms',
  'raw_terms',
  'plaintext_terms',
  'agreement_terms',
  'private_terms',
  'contract_terms',
  'terms_text',
  'terms_body',
  'terms_content',
  'terms_plaintext',
  'agreement_text',
  'agreement_body',
  'plaintext',
  'deliverable',
  'deliverable_content',
  'delivery_content',
  'private_notes',
  'private_payload',
  'ciphertext',

  // Signing material & cryptographic keys
  'private_key',
  'private_key_hex',
  'signing_key',
  'signing_material',
  'seed',
  'seed_phrase',
  'wallet_seed',
  'mnemonic',
  'recovery_phrase',
  'master_key',
  'data_key',
  'wrapped_data_key',
  'encryption_key',
  'hmac_key',
  'signature',
  'raw_signature',
  'signed_xdr',
  'unsigned_xdr',
  'transaction_xdr',
  'tx_xdr',
  'envelope_xdr',
  'xdr',
  'xdr_envelope',
  'preimage',
  'private_pem',
]);

const SUFFIX_SENSITIVE_KEY_PATTERN =
  /(?:^|_)(?:token|secret|password|passwd|passphrase|private_key|signing_key|signing_material|api_key|signed_url|presigned_url|evidence_url|evidence_uri|evidence_link|plaintext_terms|raw_terms|private_terms|agreement_terms|xdr)$/;

function normalizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-\s]+/g, '_')
    .toLowerCase();
}

/**
 * Returns true if the property name holds evidence URLs, tokens, plaintext
 * agreement terms, secrets, or signing material and must be redacted.
 */
export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return EXACT_SENSITIVE_KEYS.has(normalized) || SUFFIX_SENSITIVE_KEY_PATTERN.test(normalized);
}

function redactHttpUrl(url: string): string {
  if (EVIDENCE_PATH_PATTERN.test(url) || SIGNED_URL_QUERY_PATTERN.test(url)) {
    return REDACTED_EVIDENCE_URL;
  }
  return url.replace(SENSITIVE_QUERY_PARAM_PATTERN, `$1${REDACTED_VALUE}`);
}

/**
 * Redacts sensitive patterns embedded inside arbitrary strings (log messages,
 * error messages, stack traces, URLs, and query strings).
 */
export function redactSensitiveString(input: string): string {
  return input
    .replace(PEM_PRIVATE_KEY_PATTERN, REDACTED_SIGNING_MATERIAL)
    .replace(STELLAR_SECRET_VALUE_PATTERN, REDACTED_SECRET_KEY)
    .replace(STORAGE_URI_PATTERN, REDACTED_EVIDENCE_URL)
    .replace(HTTP_URL_PATTERN, (url) => redactHttpUrl(url))
    .replace(RECEIPT_PATH_INLINE_PATTERN, '$1/:token')
    .replace(SENSITIVE_QUERY_PARAM_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(AUTH_SCHEME_VALUE_PATTERN, `$1 ${REDACTED_TOKEN}`)
    .replace(JWT_VALUE_PATTERN, REDACTED_TOKEN);
}

/**
 * Redacts HTTP request paths and query strings before they enter logs or
 * metric labels. Preserves receipt-path redaction while also scrubbing
 * query-string tokens (e.g. `/ws?token=...`) and evidence query parameters.
 */
export function redactPathForLogs(rawPath: string): string {
  const receiptMatch = /^((?:\/api)?\/pacts\/public-receipts)(\/[^?#]*)?(?:[?#].*)?$/i.exec(
    rawPath,
  );
  if (receiptMatch) {
    return receiptMatch[1] + (receiptMatch[2] !== undefined ? '/:token' : '');
  }

  const evidenceMatch = /^((?:\/api(?:\/v\d+)?)?\/evidence)(\/[^?#]*)?(?:[?#].*)?$/i.exec(rawPath);
  if (evidenceMatch) {
    return evidenceMatch[1] + (evidenceMatch[2] !== undefined ? '/:evidenceId' : '');
  }

  return redactSensitiveString(rawPath);
}

/**
 * Recursively redacts sensitive keys, embedded secret/token/URL strings, and
 * raw binary buffers from structured log contexts. Handles circular references,
 * Dates, Errors, and BigInts safely so JSON serialization never fails.
 */
export function redactSensitiveValue(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactSensitiveString(value);
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return REDACTED_BINARY;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }

  if (depth >= DEFAULT_MAX_DEPTH) {
    return '[MaxDepth]';
  }

  seen.add(value);

  if (value instanceof Error) {
    const errRecord: Record<string, unknown> = {
      name: value.name,
      message: redactSensitiveString(value.message),
    };
    const code = (value as { code?: unknown }).code;
    if (typeof code === 'string') {
      errRecord.code = code;
    }
    return errRecord;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValue(item, depth + 1, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      out[key] = REDACTED_VALUE;
    } else {
      out[key] = redactSensitiveValue(entry, depth + 1, seen);
    }
  }
  return out;
}
