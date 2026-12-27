import { assertPrivateReceipt } from './receiptValidation';
import { explorerUrl, getReceiptStatusMeta } from './receiptFormat';
import type { PaymentReceipt } from './receiptTypes';

/**
 * Private receipt export (PACT-102).
 *
 * The export is a pure projection of the validated receipt. It never contains
 * delivery evidence, private terms, signatures, seeds or shared links. The
 * status label is derived with the same rules as the UI so a refunded,
 * cancelled, disputed or merely submitted pact is never labelled completed.
 */

export const RECEIPT_EXPORT_VERSION = 'pactum.receipt-export.v1';

export const RECEIPT_PRIVACY_NOTICE =
  'This export contains payment amounts, outcome and the public explorer reference only. It does not contain private delivery evidence, private agreement terms, signatures or wallet secrets.';

export type ReceiptExportFormat = 'json' | 'csv';

export class ReceiptExportError extends Error {
  readonly code: 'VALIDATION' | 'EXPORT_UNAVAILABLE' | 'EXPORT_FAILED';
  readonly retryable: boolean;

  constructor(
    code: 'VALIDATION' | 'EXPORT_UNAVAILABLE' | 'EXPORT_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'ReceiptExportError';
    this.code = code;
    this.retryable = code === 'EXPORT_FAILED';
  }
}

export interface ReceiptExportDocument {
  readonly exportVersion: typeof RECEIPT_EXPORT_VERSION;
  readonly exportedAt: string;
  readonly receipt: {
    readonly apiVersion: 'v1';
    readonly receiptVersion: 'receipt-082.v1';
    readonly receiptId: string;
    readonly pactId: string;
    readonly network: string;
    readonly issuedAt: string;
    readonly outcome: string;
    readonly statusLabel: string;
    readonly completed: boolean;
    readonly asset: { readonly code: string; readonly issuer: string | null };
    readonly decimals: number;
    readonly amounts: {
      readonly gross: string;
      readonly fee: string;
      readonly net: string;
      readonly refund: string;
    };
    readonly explorerReference: {
      readonly transactionHash: string;
      readonly ledger: number | null;
      readonly url: string | null;
    } | null;
    readonly deliveryConfirmation: {
      readonly receiptId: string;
      readonly revisionId: string;
      readonly confirmedAt: string;
      readonly confirmedBy: string;
    } | null;
    readonly parties: { readonly buyer: string; readonly seller: string };
  };
  readonly privacy: {
    readonly includesPrivateEvidence: false;
    readonly includesPrivateTerms: false;
    readonly includesSigningMaterial: false;
    readonly notice: string;
  };
}

export interface BuildReceiptExportOptions {
  /** Deterministic clock for tests and fixtures. Defaults to current time. */
  exportedAt?: string;
}

export function buildReceiptExport(
  receipt: PaymentReceipt,
  options: BuildReceiptExportOptions = {},
): ReceiptExportDocument {
  let safe: PaymentReceipt;
  try {
    safe = assertPrivateReceipt(receipt);
  } catch (error) {
    throw new ReceiptExportError(
      'VALIDATION',
      error instanceof Error ? error.message : 'Receipt cannot be exported.',
    );
  }
  const meta = getReceiptStatusMeta(safe);
  const refund = safe.amounts.refund ?? '0';
  return {
    exportVersion: RECEIPT_EXPORT_VERSION,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    receipt: {
      apiVersion: safe.apiVersion,
      receiptVersion: safe.receiptVersion,
      receiptId: safe.receiptId,
      pactId: safe.pactId,
      network: safe.network,
      issuedAt: safe.issuedAt,
      outcome: safe.outcome,
      statusLabel: meta.label,
      completed: meta.completed,
      asset: { code: safe.asset.code, issuer: safe.asset.issuer },
      decimals: safe.decimals,
      amounts: {
        gross: safe.amounts.gross,
        fee: safe.amounts.fee,
        net: safe.amounts.net,
        refund,
      },
      explorerReference: safe.explorerRef
        ? {
            transactionHash: safe.explorerRef.transactionHash,
            ledger: safe.explorerRef.ledger ?? null,
            url: explorerUrl(safe.network, safe.explorerRef.transactionHash),
          }
        : null,
      deliveryConfirmation: safe.deliveryConfirmation
        ? {
            receiptId: safe.deliveryConfirmation.receiptId,
            revisionId: safe.deliveryConfirmation.revisionId,
            confirmedAt: safe.deliveryConfirmation.confirmedAt,
            confirmedBy: safe.deliveryConfirmation.confirmedBy,
          }
        : null,
      parties: { buyer: safe.buyer, seller: safe.seller },
    },
    privacy: {
      includesPrivateEvidence: false,
      includesPrivateTerms: false,
      includesSigningMaterial: false,
      notice: RECEIPT_PRIVACY_NOTICE,
    },
  };
}

export function serializeReceiptJson(
  receipt: PaymentReceipt,
  options: BuildReceiptExportOptions = {},
): string {
  return `${JSON.stringify(buildReceiptExport(receipt, options), null, 2)}\n`;
}

function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

const CSV_HEADERS = [
  'exportVersion',
  'exportedAt',
  'receiptVersion',
  'receiptId',
  'pactId',
  'network',
  'issuedAt',
  'outcome',
  'statusLabel',
  'completed',
  'assetCode',
  'assetIssuer',
  'decimals',
  'grossAmount',
  'feeAmount',
  'netAmount',
  'refundAmount',
  'transactionHash',
  'ledger',
  'explorerUrl',
  'deliveryReceiptId',
  'deliveryRevisionId',
  'buyer',
  'seller',
] as const;

export function serializeReceiptCsv(
  receipt: PaymentReceipt,
  options: BuildReceiptExportOptions = {},
): string {
  const document = buildReceiptExport(receipt, options);
  const r = document.receipt;
  const row = [
    document.exportVersion,
    document.exportedAt,
    r.receiptVersion,
    r.receiptId,
    r.pactId,
    r.network,
    r.issuedAt,
    r.outcome,
    r.statusLabel,
    r.completed,
    r.asset.code,
    r.asset.issuer,
    r.decimals,
    r.amounts.gross,
    r.amounts.fee,
    r.amounts.net,
    r.amounts.refund,
    r.explorerReference?.transactionHash ?? null,
    r.explorerReference?.ledger ?? null,
    r.explorerReference?.url ?? null,
    r.deliveryConfirmation?.receiptId ?? null,
    r.deliveryConfirmation?.revisionId ?? null,
    r.parties.buyer,
    r.parties.seller,
  ];
  return `${CSV_HEADERS.join(',')}\n${row.map(csvCell).join(',')}\n`;
}

export function receiptFileName(receipt: PaymentReceipt, format: ReceiptExportFormat): string {
  const safePact = receipt.pactId.replace(/[^A-Za-z0-9_-]/g, '_');
  const safeReceipt = receipt.receiptId.replace(/[^A-Za-z0-9_-]/g, '_');
  return `receipt-${safePact}-${safeReceipt}.${format}`;
}

export interface ReceiptUrlApi {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

export interface ReceiptDownloadOptions extends BuildReceiptExportOptions {
  document?: Document;
  url?: ReceiptUrlApi;
  schedule?: (fn: () => void, ms: number) => void;
}

export interface ReceiptDownloadResult {
  readonly fileName: string;
  readonly format: ReceiptExportFormat;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

/**
 * Serializes and downloads a private-safe receipt file in the current browser
 * tab. Fails explicitly when browser download APIs are unavailable.
 */
export function downloadReceipt(
  receipt: PaymentReceipt,
  format: ReceiptExportFormat,
  options: ReceiptDownloadOptions = {},
): ReceiptDownloadResult {
  const doc =
    options.document ?? (typeof document !== 'undefined' ? document : undefined);
  const urlApi =
    options.url ??
    (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? { createObjectURL: URL.createObjectURL.bind(URL), revokeObjectURL: URL.revokeObjectURL.bind(URL) }
      : undefined);
  if (!doc || !doc.body || !urlApi) {
    throw new ReceiptExportError(
      'EXPORT_UNAVAILABLE',
      'Receipt export is not available in this browser.',
    );
  }

  const content =
    format === 'json'
      ? serializeReceiptJson(receipt, options)
      : serializeReceiptCsv(receipt, options);
  const mimeType = format === 'json' ? 'application/json' : 'text/csv';
  const fileName = receiptFileName(receipt, format);
  let blob: Blob;
  let objectUrl: string;
  try {
    blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
    objectUrl = urlApi.createObjectURL(blob);
  } catch {
    throw new ReceiptExportError('EXPORT_FAILED', 'Could not prepare the receipt export.');
  }

  try {
    const anchor = doc.createElement('a');
    anchor.href = objectUrl;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    doc.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } catch {
    urlApi.revokeObjectURL(objectUrl);
    throw new ReceiptExportError('EXPORT_FAILED', 'Could not start the receipt download.');
  }

  const schedule =
    options.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  schedule(() => urlApi.revokeObjectURL(objectUrl), 1000);

  return { fileName, format, mimeType, sizeBytes: blob.size };
}
