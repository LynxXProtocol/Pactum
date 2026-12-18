import { describe, it, expect, vi } from 'vitest';
import {
  createHttpDeliveryTransport,
  validateUploadFile,
  type XmlHttpRequestLike,
} from './deliveryApi';
import { assertPrivateSubmission, privateEvidencePath } from './privateEvidence';
import { DeliveryApiError } from './types';
import { createFixtureSubmission, FIXTURE_PACT_ID, FIXTURE_SELLER } from './fixtures';

class FakeXhr implements XmlHttpRequestLike {
  upload: { onprogress: ((event: { loaded: number; total: number }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = null;
  aborted = false;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
}

describe('delivery upload validation', () => {
  it('accepts supported non-empty files and rejects invalid input', () => {
    expect(validateUploadFile({ name: 'proof.pdf', type: 'application/pdf', size: 100 })).toEqual({
      ok: true,
    });
    expect(validateUploadFile({ name: '', type: 'application/pdf', size: 100 }).ok).toBe(false);
    expect(validateUploadFile({ name: 'empty.pdf', type: 'application/pdf', size: 0 }).ok).toBe(false);
    expect(
      validateUploadFile({ name: 'huge.pdf', type: 'application/pdf', size: 30 * 1024 * 1024 }).ok,
    ).toBe(false);
    expect(validateUploadFile({ name: 'script.exe', type: 'application/x-msdownload', size: 10 }).ok).toBe(
      false,
    );
  });
});

describe('private evidence guards', () => {
  it('rejects public link fields and URL-shaped evidence ids', () => {
    const submission = createFixtureSubmission();
    expect(assertPrivateSubmission(submission).pactId).toBe(FIXTURE_PACT_ID);

    const withPublicUrl = structuredClone(submission);
    (withPublicUrl.revisions[0].evidence as unknown as Record<string, unknown>).publicUrl =
      'https://cdn.example/evidence.pdf';
    expect(() => assertPrivateSubmission(withPublicUrl)).toThrow(DeliveryApiError);

    const withUrlId = structuredClone(submission);
    withUrlId.revisions[0].evidence.evidenceId = 'https://cdn.example/evidence.pdf';
    expect(() => assertPrivateSubmission(withUrlId)).toThrow(DeliveryApiError);

    expect(() => privateEvidencePath('1', 'rev_1', 'https://public.example/file')).toThrow(
      DeliveryApiError,
    );
    expect(privateEvidencePath('1', 'rev_1', 'evd_fixture_0001')).toBe(
      '/commitments/1/proof-of-delivery/revisions/rev_1/evidence/evd_fixture_0001',
    );
  });
});

describe('HTTP delivery transport', () => {
  it('returns null for an empty submission and maps authorization errors', async () => {
    const notFound = vi.fn().mockResolvedValue(new Response('{}', { status: 404 }));
    const transport = createHttpDeliveryTransport({
      baseUrl: 'https://api.example',
      fetchImpl: notFound as unknown as typeof fetch,
    });
    await expect(transport.fetchSubmission('1', FIXTURE_SELLER)).resolves.toBeNull();

    const forbidden = vi.fn().mockResolvedValue(new Response('{}', { status: 403 }));
    const forbiddenTransport = createHttpDeliveryTransport({
      baseUrl: 'https://api.example',
      fetchImpl: forbidden as unknown as typeof fetch,
    });
    await expect(forbiddenTransport.fetchSubmission('1', FIXTURE_SELLER)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      retryable: false,
    });
  });

  it('sends auth headers, reports upload progress and validates the response', async () => {
    let xhr!: FakeXhr;
    const transport = createHttpDeliveryTransport({
      baseUrl: 'https://api.example',
      fetchImpl: vi.fn() as unknown as typeof fetch,
      xhrFactory: () => {
        xhr = new FakeXhr();
        return xhr;
      },
    });
    const submission = createFixtureSubmission();
    const progress: number[] = [];
    const pending = transport.uploadRevision(
      {
        pactId: 'pact-1',
        sellerAddress: FIXTURE_SELLER,
        file: {
          name: 'proof.pdf',
          type: 'application/pdf',
          size: 3,
          body: new Blob(['abc'], { type: 'application/pdf' }),
        },
        note: 'Final proof',
        idempotencyKey: 'key-1',
      },
      (percent) => progress.push(percent),
    );

    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe('https://api.example/commitments/pact-1/proof-of-delivery/revisions');
    expect(xhr.headers['X-Pactum-Address']).toBe(FIXTURE_SELLER);
    expect(xhr.headers['X-Idempotency-Key']).toBe('key-1');
    expect(xhr.body).toBeInstanceOf(FormData);

    xhr.upload.onprogress?.({ loaded: 1, total: 4 });
    xhr.upload.onprogress?.({ loaded: 4, total: 4 });
    xhr.status = 201;
    xhr.responseText = JSON.stringify(submission);
    xhr.onload?.();
    await expect(pending).resolves.toMatchObject({ id: submission.id });
    expect(progress).toEqual([25, 100, 100]);
  });

  it('maps upload failures and rejects public-link responses', async () => {
    let xhr!: FakeXhr;
    const transport = createHttpDeliveryTransport({
      baseUrl: 'https://api.example',
      fetchImpl: vi.fn() as unknown as typeof fetch,
      xhrFactory: () => {
        xhr = new FakeXhr();
        return xhr;
      },
    });
    const input = {
      pactId: '1',
      sellerAddress: FIXTURE_SELLER,
      file: {
        name: 'proof.pdf',
        type: 'application/pdf',
        size: 3,
        body: new Blob(['abc']),
      },
      note: '',
      idempotencyKey: 'key-2',
    };
    const failed = transport.uploadRevision(input, () => undefined);
    xhr.status = 403;
    xhr.responseText = '{}';
    xhr.onload?.();
    await expect(failed).rejects.toMatchObject({ code: 'FORBIDDEN', retryable: false });

    const badBody = transport.uploadRevision({ ...input, idempotencyKey: 'key-3' }, () => undefined);
    const tampered = structuredClone(createFixtureSubmission());
    (tampered.revisions[0].evidence as unknown as Record<string, unknown>).url = 'https://x.test/a';
    xhr.status = 201;
    xhr.responseText = JSON.stringify(tampered);
    xhr.onload?.();
    await expect(badBody).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('confirms explicitly with an idempotency key and reads evidence with auth headers', async () => {
    const submission = createFixtureSubmission({ status: 'submitted' });
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('/confirm')) {
        expect(init?.method).toBe('POST');
        expect(init?.headers).toMatchObject({
          'X-Pactum-Address': FIXTURE_SELLER,
          'X-Idempotency-Key': 'confirm-key',
        });
        expect(JSON.parse(String(init?.body))).toEqual({
          revisionId: 'rev_fixture_0002',
          sellerAddress: FIXTURE_SELLER,
          confirmed: true,
        });
        return new Response(JSON.stringify(submission), { status: 200 });
      }
      expect(String(url)).toBe(
        'https://api.example/commitments/pact-1/proof-of-delivery/revisions/rev_fixture_0002/evidence/evd_fixture_0002',
      );
      expect(init?.headers).toEqual({ 'X-Pactum-Address': FIXTURE_SELLER });
      return new Response('private bytes', { status: 200 });
    });
    const transport = createHttpDeliveryTransport({
      baseUrl: 'https://api.example',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const confirmed = await transport.confirmSubmission({
      pactId: 'pact-1',
      sellerAddress: FIXTURE_SELLER,
      revisionId: 'rev_fixture_0002',
      idempotencyKey: 'confirm-key',
    });
    expect(confirmed.status).toBe('submitted');
    const blob = await transport.openPrivateEvidence({
      pactId: 'pact-1',
      revisionId: 'rev_fixture_0002',
      evidenceId: 'evd_fixture_0002',
      sellerAddress: FIXTURE_SELLER,
    });
    expect(await blob.text()).toBe('private bytes');
  });
});
