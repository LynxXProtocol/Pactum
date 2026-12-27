import { publicEnv } from '../../lib/publicEnv';
import { ReceiptApiError, type PaymentReceipt } from './receiptTypes';
import { assertPrivateReceipt } from './receiptValidation';

/**
 * Payment receipt API client (PACT-102 / issue #444).
 *
 * Interface assumption (PACT-082):
 *   GET /api/v1/pacts/:pactId/receipt
 * with `X-Actor-Address` set to the connected party. Returns the versioned
 * receipt (`receipt-082.v1`), or 404 when no receipt exists yet.
 *
 * Until the backend route is deployed, `receiptFixtures.ts` provides a
 * deterministic in-memory transport that enforces the same privacy guard.
 */

export interface ReceiptTransport {
  fetchReceipt(
    pactId: string,
    actorAddress: string,
    signal?: AbortSignal,
  ): Promise<PaymentReceipt | null>;
}

export interface HttpReceiptTransportOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

function defaultBaseUrl(): string {
  const env = publicEnv as Record<string, string | undefined> | undefined;
  return env?.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';
}

function errorForStatus(status: number, codeFromBody?: string): ReceiptApiError {
  if (codeFromBody === 'STALE') {
    return new ReceiptApiError('STALE', 'This receipt changed. Refresh and try again.', {
      status,
      retryable: true,
    });
  }
  if (status === 401) {
    return new ReceiptApiError('UNAUTHORIZED', 'Connect your wallet and authenticate again.', {
      status,
      retryable: false,
    });
  }
  if (status === 403) {
    return new ReceiptApiError('FORBIDDEN', 'Only a party on this pact can read its receipt.', {
      status,
      retryable: false,
    });
  }
  if (status === 404) {
    return new ReceiptApiError('NOT_FOUND', 'No receipt was found for this pact.', {
      status,
      retryable: false,
    });
  }
  if (status === 409 || status === 412) {
    return new ReceiptApiError('CONFLICT', 'A newer receipt already exists. Refresh first.', {
      status,
      retryable: true,
    });
  }
  if (status === 400 || status === 422) {
    return new ReceiptApiError('VALIDATION', 'The receipt request is not valid.', {
      status,
      retryable: false,
    });
  }
  if (status >= 500) {
    return new ReceiptApiError('SERVER', 'The server could not load the receipt.', {
      status,
      retryable: true,
    });
  }
  return new ReceiptApiError('NETWORK', 'The receipt request failed. Check your connection.', {
    status,
    retryable: true,
  });
}

function parseErrorCode(bodyText: string): string | undefined {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    if (typeof parsed.code === 'string') return parsed.code;
    if (
      parsed.error &&
      typeof parsed.error === 'object' &&
      typeof (parsed.error as Record<string, unknown>).code === 'string'
    ) {
      return (parsed.error as Record<string, unknown>).code as string;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function createHttpReceiptTransport(
  options: HttpReceiptTransportOptions = {},
): ReceiptTransport {
  const baseUrl = (options.baseUrl ?? defaultBaseUrl()).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async fetchReceipt(pactId, actorAddress, signal) {
      let res: Response;
      try {
        res = await fetchImpl(
          `${baseUrl}/api/v1/pacts/${encodeURIComponent(pactId)}/receipt`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'X-Actor-Address': actorAddress,
            },
            signal,
          },
        );
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw new ReceiptApiError('ABORTED', 'Receipt request was cancelled.', {
            retryable: false,
          });
        }
        throw new ReceiptApiError('NETWORK', 'Could not reach the server. Check your connection.');
      }

      if (res.status === 404) return null;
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
        throw new ReceiptApiError('VALIDATION', 'Server returned an unreadable receipt.');
      }
      try {
        return assertPrivateReceipt(body);
      } catch (error) {
        if (error instanceof ReceiptApiError) throw error;
        throw new ReceiptApiError('VALIDATION', 'Server receipt is not valid.');
      }
    },
  };
}
