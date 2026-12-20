import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  FixedClock,
  sha256Hex,
  toBytes,
  type PactSnapshot,
  type SettlementPolicy,
} from '@pactum/settlement';
import { buildOpenApiSpec, type OpenApiSpec } from './openapi';
import { correlationIdMiddleware } from '../middleware/correlationId';
import { errorHandler } from '../middleware/errorHandler';
import { InMemoryPactStore, InMemoryPolicyStore, PaymentPactService } from '../payments/service';
import { createPaymentsRouter } from '../routes/payments';

// Public-only deterministic testnet fixture addresses (no private keys).
const FIXTURE_BUYER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const FIXTURE_SELLER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665';
const FIXTURE_ESCROW = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const FIXTURE_POLICY_ID = 'policy-standard-v1';
const FIXTURE_TERMS_DIGEST = sha256Hex(toBytes('pactum-public-fixture-terms-v1'));

export interface GeneratedExampleExchange {
  id: string;
  role: 'seller' | 'buyer' | 'unauthenticated';
  title: string;
  description: string;
  request: {
    method: 'GET' | 'POST';
    path: string;
    headers: Record<string, string>;
    body?: Record<string, unknown>;
  };
  response: {
    status: number;
    headers: {
      'x-correlation-id': string;
      'content-type': string;
    };
    body: Record<string, unknown>;
  };
}

export interface GeneratedPaymentExamplesBundle {
  contractVersion: string;
  basePath: string;
  authentication: {
    header: string;
    format: string;
    description: string;
  };
  idempotency: {
    header: string;
    bodyFallback: string;
    scope: string;
  };
  correlationId: {
    header: string;
    errorField: string;
    description: string;
  };
  examples: GeneratedExampleExchange[];
}

function validateExchangeAgainstOpenApi(
  spec: OpenApiSpec,
  openApiPath: string,
  exchange: GeneratedExampleExchange,
): void {
  const pathItem = spec.paths[openApiPath];
  if (!pathItem) {
    throw new Error(`OpenAPI spec is missing path: ${openApiPath}`);
  }
  const methodKey = exchange.request.method.toLowerCase() as 'get' | 'post';
  const operation = pathItem[methodKey];
  if (!operation) {
    throw new Error(`OpenAPI spec is missing ${exchange.request.method} ${openApiPath}`);
  }
  const statusKey = String(exchange.response.status);
  if (!operation.responses[statusKey]) {
    throw new Error(
      `OpenAPI spec for ${exchange.request.method} ${openApiPath} does not document status ${statusKey}`,
    );
  }
  if (!exchange.response.headers['x-correlation-id']) {
    throw new Error(`Example ${exchange.id} is missing X-Correlation-Id response header`);
  }
  if (exchange.response.status >= 400) {
    const errObj = exchange.response.body.error as Record<string, unknown> | undefined;
    if (
      !errObj ||
      typeof errObj.code !== 'string' ||
      typeof errObj.message !== 'string' ||
      typeof errObj.status !== 'number' ||
      typeof errObj.correlationId !== 'string'
    ) {
      throw new Error(`Example ${exchange.id} error body does not match ApiError schema`);
    }
  }
}

async function callEndpoint(
  baseUrl: string,
  method: 'GET' | 'POST',
  reqPath: string,
  headers: Record<string, string>,
  body?: Record<string, unknown>,
): Promise<GeneratedExampleExchange['response']> {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const parsedBody = (await res.json()) as Record<string, unknown>;
  return {
    status: res.status,
    headers: {
      'x-correlation-id': res.headers.get('x-correlation-id') ?? '',
      'content-type': res.headers.get('content-type') ?? 'application/json',
    },
    body: parsedBody,
  };
}

function renderCurlCommand(ex: GeneratedExampleExchange): string {
  const lines = [`curl -i -X ${ex.request.method} "http://localhost:3000${ex.request.path}"`];
  for (const [key, val] of Object.entries(ex.request.headers)) {
    lines.push(`  -H "${key}: ${val}"`);
  }
  if (ex.request.body !== undefined) {
    lines.push(`  -H "Content-Type: application/json"`);
    lines.push(`  -d '${JSON.stringify(ex.request.body)}'`);
  }
  return lines.join(' \\\n');
}

function renderExamplesMarkdown(bundle: GeneratedPaymentExamplesBundle): string {
  const sections: string[] = [
    '# Payment Pacts API Examples (Generated)',
    '',
    `> Generated from the versioned OpenAPI \`${bundle.contractVersion}\` contract and verified against \`@pactum/settlement\`.`,
    '',
    '## Quick Reference',
    '',
    `- **Authentication:** \`${bundle.authentication.header}\` (${bundle.authentication.format}) — ${bundle.authentication.description}`,
    `- **Idempotency:** \`${bundle.idempotency.header}\` (or \`${bundle.idempotency.bodyFallback}\` in JSON body) — ${bundle.idempotency.scope}`,
    `- **Correlation IDs:** \`${bundle.correlationId.header}\` — ${bundle.correlationId.description}`,
    '',
  ];

  for (const ex of bundle.examples) {
    sections.push(`## ${ex.title}`);
    sections.push('');
    sections.push(`- **Role:** \`${ex.role}\``);
    sections.push(`- **Outcome:** HTTP \`${ex.response.status}\``);
    sections.push('');
    sections.push(ex.description);
    sections.push('');
    sections.push('### Request');
    sections.push('');
    sections.push('```bash');
    sections.push(renderCurlCommand(ex));
    sections.push('```');
    sections.push('');
    sections.push('### Response');
    sections.push('');
    sections.push(
      `\`HTTP/1.1 ${ex.response.status}\` · \`X-Correlation-Id: ${ex.response.headers['x-correlation-id']}\``,
    );
    sections.push('');
    sections.push('```json');
    sections.push(JSON.stringify(ex.response.body, null, 2));
    sections.push('```');
    sections.push('');
  }

  return sections.join('\n');
}

function renderReadmeMarkdown(bundle: GeneratedPaymentExamplesBundle): string {
  return [
    '# Payment Pacts API Documentation',
    '',
    'This directory contains deterministic, contract-validated API examples for the Pactum Payment Pacts HTTP boundary (`/api/v1/pacts`), covering both **Seller** and **Buyer** roles, authentication, idempotency, correlation IDs, and unified error responses.',
    '',
    '## Files',
    '',
    '- [`examples.md`](./examples.md) — Human-readable request/response and error examples with `curl` commands.',
    '- [`examples.json`](./examples.json) — Machine-readable fixture bundle validated against the OpenAPI spec.',
    '- [`openapi.json`](./openapi.json) — Versioned OpenAPI `3.0.3` specification snapshot.',
    '- [`pact-inbox.md`](./pact-inbox.md) — Paginated authenticated pact inbox (`GET /pacts`, `GET /api/pacts`): filters, stable cursor pagination, projection boundary, and as-of freshness metadata (PACT-077).',
    '',
    '## Authentication & Roles',
    '',
    `- Every mutating endpoint requires \`${bundle.authentication.header}\` set to the caller's Stellar public key (\`G...\`).`,
    '- **Seller** (`pact.seller`) is authorized to submit delivery revisions (`POST /api/v1/pacts/:pactId/deliveries`).',
    '- **Buyer** (`pact.buyer`) is authorized to approve revisions (`POST /api/v1/pacts/:pactId/deliveries/:revision/approve`) and open/withdraw deadline escalations (`POST /api/v1/pacts/:pactId/escalation*`).',
    '- Missing authentication fails closed with `401 UNAUTHORIZED`; calling with the wrong role fails closed with `403 SELLER_ROLE_REQUIRED` or `403 BUYER_ROLE_REQUIRED`.',
    '',
    '## Idempotency & Concurrency',
    '',
    '- `POST /api/v1/pacts/:pactId/deliveries` requires an `Idempotency-Key` header (or `idempotencyKey` body field).',
    '- Replaying the same `Idempotency-Key` with the exact same payload returns `200 OK` with `"duplicate": true` and the original revision.',
    '- Reusing an `Idempotency-Key` with a different payload is rejected with `409 IDEMPOTENCY_KEY_REUSED`.',
    '- `expectedRevision` enforces optimistic concurrency (`409 REVISION_CONFLICT` with `currentRevision` and `nextRevision` on mismatch).',
    '',
    '## Correlation IDs & Unified Errors',
    '',
    '- Every response includes `X-Correlation-Id` (echoing a valid incoming `X-Correlation-Id` / `X-Request-Id` or generating a UUIDv4).',
    '- All errors use the unified envelope `{ "error": { "code", "message", "status", "correlationId", "details"? } }` without exposing private agreement terms or secret keys.',
    '',
    '## Regenerate & Verify Locally',
    '',
    '```bash',
    'npm --prefix packages/settlement run build',
    'npm --prefix backend run docs:generate-examples',
    'node backend/dist/openapi/generatePaymentExamples.js --check',
    '```',
    '',
  ].join('\n');
}

export async function generatePaymentApiArtifacts(options?: {
  outDir?: string;
  write?: boolean;
}): Promise<{
  spec: OpenApiSpec;
  bundle: GeneratedPaymentExamplesBundle;
  files: Record<string, string>;
}> {
  const spec = buildOpenApiSpec();
  const clock = new FixedClock(1_700_000_000);

  const policy: SettlementPolicy = {
    policyId: FIXTURE_POLICY_ID,
    version: 1,
    revisionLimit: 5,
    deadlineGraceSeconds: 3600,
    supportedNetworks: ['testnet'],
    supportedAssets: ['native'],
    remedies: ['refund', 'dispute'],
  };

  const deliveryPact: PactSnapshot = {
    pactId: 'pact-fixture-0001',
    network: 'testnet',
    asset: { code: 'XLM', issuer: null },
    amount: 500_000_000n,
    escrowAddress: FIXTURE_ESCROW,
    buyer: FIXTURE_BUYER,
    seller: FIXTURE_SELLER,
    termsDigest: FIXTURE_TERMS_DIGEST,
    dueAt: 1_700_010_000,
    fundingState: 'funded',
    lifecycle: 'active',
    acceptedPolicyId: FIXTURE_POLICY_ID,
    acceptedPolicyVersion: 1,
  };

  const overduePact: PactSnapshot = {
    ...deliveryPact,
    pactId: 'pact-fixture-overdue-0002',
    dueAt: 1_699_990_000, // already past dueAt + 3600s grace at clock=1_700_000_000
  };

  const service = new PaymentPactService({
    pacts: new InMemoryPactStore([deliveryPact, overduePact]),
    policies: new InMemoryPolicyStore([policy]),
    clock,
  });

  const app = express();
  app.use(correlationIdMiddleware);
  app.use(express.json());
  app.use('/api/v1/pacts', createPaymentsRouter(service));
  app.use(errorHandler);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const examples: GeneratedExampleExchange[] = [];

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const deliveryContent = 'milestone-1-deliverable-summary-v1';
    const deliveryEvidence = 'sha256-build-manifest-v1';
    const contentDigest = sha256Hex(toBytes(deliveryContent));

    // 1. Seller submits delivery revision (201)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries`;
      const headers = {
        'X-Actor-Address': FIXTURE_SELLER,
        'Idempotency-Key': 'delivery-rev1-attempt-1',
        'X-Correlation-Id': 'corr-example-seller-submit-001',
      };
      const body = {
        expectedRevision: 1,
        content: deliveryContent,
        evidence: deliveryEvidence,
        declaredContentDigest: contentDigest,
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'seller-submit-delivery-201',
        role: 'seller',
        title: '1. Seller: Submit Delivery Revision (201 Created)',
        description:
          'Seller submits revision 1 with an `Idempotency-Key` and optional `declaredContentDigest` verified by the backend.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/deliveries', ex);
      examples.push(ex);
    }

    // 2. Seller idempotent retry (200)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries`;
      const headers = {
        'X-Actor-Address': FIXTURE_SELLER,
        'Idempotency-Key': 'delivery-rev1-attempt-1',
        'X-Correlation-Id': 'corr-example-seller-retry-002',
      };
      const body = {
        expectedRevision: 1,
        content: deliveryContent,
        evidence: deliveryEvidence,
        declaredContentDigest: contentDigest,
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'seller-submit-delivery-idempotent-200',
        role: 'seller',
        title: '2. Seller: Idempotent Delivery Retry (200 OK)',
        description:
          'Replaying the same `Idempotency-Key` and payload returns the original revision with `duplicate: true`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/deliveries', ex);
      examples.push(ex);
    }

    // 3. Seller idempotency key reuse conflict (409)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries`;
      const headers = {
        'X-Actor-Address': FIXTURE_SELLER,
        'Idempotency-Key': 'delivery-rev1-attempt-1',
        'X-Correlation-Id': 'corr-example-idempotency-conflict-003',
      };
      const body = {
        expectedRevision: 1,
        content: 'different-artifact-bytes',
        evidence: deliveryEvidence,
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'seller-idempotency-conflict-409',
        role: 'seller',
        title: '3. Seller: Idempotency Key Reuse Conflict (409 Conflict)',
        description:
          'Reusing an existing `Idempotency-Key` with different payload bytes fails closed with `IDEMPOTENCY_KEY_REUSED`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/deliveries', ex);
      examples.push(ex);
    }

    // 4. Seller optimistic concurrency conflict (409)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries`;
      const headers = {
        'X-Actor-Address': FIXTURE_SELLER,
        'Idempotency-Key': 'delivery-rev2-stale-attempt',
        'X-Correlation-Id': 'corr-example-revision-conflict-004',
      };
      const body = {
        expectedRevision: 1,
        content: 'milestone-1-deliverable-summary-v2',
        evidence: deliveryEvidence,
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'seller-revision-conflict-409',
        role: 'seller',
        title: '4. Seller: Optimistic Concurrency Conflict (409 Conflict)',
        description:
          'Submitting with a stale `expectedRevision` returns `REVISION_CONFLICT` with `currentRevision` and `nextRevision`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/deliveries', ex);
      examples.push(ex);
    }

    // 5. Unauthenticated request (401)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries`;
      const headers = {
        'Idempotency-Key': 'delivery-unauth-attempt',
        'X-Correlation-Id': 'corr-example-unauth-005',
      };
      const body = {
        expectedRevision: 2,
        content: 'milestone-1-deliverable-summary-v2',
        evidence: deliveryEvidence,
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'unauthenticated-delivery-401',
        role: 'unauthenticated',
        title: '5. Unauthenticated Caller: Missing Actor Header (401 Unauthorized)',
        description:
          'Requests without `X-Actor-Address` fail closed at the service boundary with `UNAUTHORIZED`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/deliveries', ex);
      examples.push(ex);
    }

    // 6. Buyer calling seller-only endpoint (403)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries`;
      const headers = {
        'X-Actor-Address': FIXTURE_BUYER,
        'Idempotency-Key': 'delivery-wrong-role-attempt',
        'X-Correlation-Id': 'corr-example-seller-role-403-006',
      };
      const body = {
        expectedRevision: 2,
        content: 'buyer-should-not-submit',
        evidence: deliveryEvidence,
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'buyer-submit-forbidden-403',
        role: 'buyer',
        title: '6. Buyer: Role Authorization Failure on Delivery Submit (403 Forbidden)',
        description:
          'Only `pact.seller` can submit delivery revisions; calling as `pact.buyer` returns `SELLER_ROLE_REQUIRED`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/deliveries', ex);
      examples.push(ex);
    }

    // 7. Buyer approves delivery revision (200)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries/1/approve`;
      const headers = {
        'X-Actor-Address': FIXTURE_BUYER,
        'X-Correlation-Id': 'corr-example-buyer-approve-007',
      };
      const body = {
        contentDigest,
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'buyer-approve-delivery-200',
        role: 'buyer',
        title: '7. Buyer: Approve Delivery Revision (200 OK)',
        description: 'Buyer binds approval to revision `1` and its exact `contentDigest`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(
        spec,
        '/api/v1/pacts/{pactId}/deliveries/{revision}/approve',
        ex,
      );
      examples.push(ex);
    }

    // 8. Seller attempting buyer approval (403)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries/1/approve`;
      const headers = {
        'X-Actor-Address': FIXTURE_SELLER,
        'X-Correlation-Id': 'corr-example-buyer-role-403-008',
      };
      const body = {
        contentDigest,
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'seller-approve-forbidden-403',
        role: 'seller',
        title: '8. Seller: Role Authorization Failure on Approval (403 Forbidden)',
        description:
          'Only `pact.buyer` can approve delivery revisions; calling as `pact.seller` returns `BUYER_ROLE_REQUIRED`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(
        spec,
        '/api/v1/pacts/{pactId}/deliveries/{revision}/approve',
        ex,
      );
      examples.push(ex);
    }

    // 9. Buyer digest mismatch (422)
    {
      const reqPath = `/api/v1/pacts/${deliveryPact.pactId}/deliveries/1/approve`;
      const headers = {
        'X-Actor-Address': FIXTURE_BUYER,
        'X-Correlation-Id': 'corr-example-digest-mismatch-009',
      };
      const body = {
        contentDigest: '0'.repeat(64),
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'buyer-approve-digest-mismatch-422',
        role: 'buyer',
        title: '9. Buyer: Approval Digest Mismatch (422 Unprocessable Entity)',
        description:
          'Approving with a `contentDigest` that does not match the stored revision digest fails with `DIGEST_MISMATCH`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(
        spec,
        '/api/v1/pacts/{pactId}/deliveries/{revision}/approve',
        ex,
      );
      examples.push(ex);
    }

    // 10. Buyer assesses overdue pact (200)
    {
      const reqPath = `/api/v1/pacts/${overduePact.pactId}/escalation`;
      const headers = {
        'X-Correlation-Id': 'corr-example-escalation-assess-010',
      };
      const response = await callEndpoint(baseUrl, 'GET', reqPath, headers);
      const ex: GeneratedExampleExchange = {
        id: 'buyer-assess-escalation-200',
        role: 'buyer',
        title: '10. Buyer: Assess Deadline Escalation Eligibility (200 OK)',
        description:
          'Deterministically evaluates `dueAt + deadlineGraceSeconds` against the canonical clock and returns eligible remedies.',
        request: { method: 'GET', path: reqPath, headers },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/escalation', ex);
      examples.push(ex);
    }

    // 11. Buyer opens escalation (201)
    {
      const reqPath = `/api/v1/pacts/${overduePact.pactId}/escalation`;
      const headers = {
        'X-Actor-Address': FIXTURE_BUYER,
        'X-Correlation-Id': 'corr-example-escalation-open-011',
      };
      const body = { remedy: 'refund' };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, body);
      const ex: GeneratedExampleExchange = {
        id: 'buyer-open-escalation-201',
        role: 'buyer',
        title: '11. Buyer: Open Deadline Escalation (201 Created)',
        description:
          'Buyer opens a `refund` escalation once eligible. `reputationEffect` remains `none`.',
        request: { method: 'POST', path: reqPath, headers, body },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/escalation', ex);
      examples.push(ex);
    }

    // 12. Buyer withdraws escalation (200)
    {
      const reqPath = `/api/v1/pacts/${overduePact.pactId}/escalation/withdraw`;
      const headers = {
        'X-Actor-Address': FIXTURE_BUYER,
        'X-Correlation-Id': 'corr-example-escalation-withdraw-012',
      };
      const response = await callEndpoint(baseUrl, 'POST', reqPath, headers, {});
      const ex: GeneratedExampleExchange = {
        id: 'buyer-withdraw-escalation-200',
        role: 'buyer',
        title: '12. Buyer: Withdraw Deadline Escalation (200 OK)',
        description: 'Buyer withdraws an open escalation.',
        request: { method: 'POST', path: reqPath, headers, body: {} },
        response,
      };
      validateExchangeAgainstOpenApi(spec, '/api/v1/pacts/{pactId}/escalation/withdraw', ex);
      examples.push(ex);
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  const bundle: GeneratedPaymentExamplesBundle = {
    contractVersion: spec.info.version,
    basePath: '/api/v1/pacts',
    authentication: {
      header: 'X-Actor-Address',
      format: 'Stellar public key (G[A-Z2-7]{55})',
      description: 'Identifies the acting Buyer or Seller at the service boundary.',
    },
    idempotency: {
      header: 'Idempotency-Key',
      bodyFallback: 'idempotencyKey',
      scope:
        'Scoped per pactId; replays return 200 duplicate=true, mismatched payloads return 409 IDEMPOTENCY_KEY_REUSED.',
    },
    correlationId: {
      header: 'X-Correlation-Id',
      errorField: 'error.correlationId',
      description:
        'Propagated across HTTP responses, structured logs, background jobs, and transaction attempts.',
    },
    examples,
  };

  const files: Record<string, string> = {
    'openapi.json': `${JSON.stringify(spec, null, 2)}\n`,
    'examples.json': `${JSON.stringify(bundle, null, 2)}\n`,
    'examples.md': `${renderExamplesMarkdown(bundle)}\n`,
    'README.md': `${renderReadmeMarkdown(bundle)}\n`,
  };

  if (options?.write) {
    const outDir = options.outDir ?? path.resolve(__dirname, '../../../docs/payment-pacts');
    fs.mkdirSync(outDir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(outDir, name), content, 'utf8');
    }
  }

  return { spec, bundle, files };
}

async function main(): Promise<void> {
  const isCheck = process.argv.includes('--check');
  const outDir = path.resolve(__dirname, '../../../docs/payment-pacts');
  const { files } = await generatePaymentApiArtifacts({
    outDir,
    write: !isCheck,
  });

  if (isCheck) {
    for (const [name, expected] of Object.entries(files)) {
      const targetPath = path.join(outDir, name);
      if (!fs.existsSync(targetPath)) {
        throw new Error(`Missing generated file: ${targetPath}`);
      }
      const actual = fs.readFileSync(targetPath, 'utf8');
      if (actual !== expected) {
        throw new Error(
          `Generated artifact drift detected in ${targetPath}. Run 'npm --prefix backend run docs:generate-examples'.`,
        );
      }
    }
    console.log('Verified docs/payment-pacts artifacts match the versioned OpenAPI contract.');
  } else {
    console.log(`Generated ${Object.keys(files).length} Payment Pacts API artifacts in ${outDir}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
