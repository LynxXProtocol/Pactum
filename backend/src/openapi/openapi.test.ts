import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildOpenApiSpec, zodToOpenApiSchema } from './openapi';
import { commitmentSchema } from '../schemas/commitment';
import { z } from 'zod';

describe('OpenAPI 3.0 Documentation Generator (Pactum #126)', () => {
  it('should convert Zod primitive and object schemas accurately', () => {
    const testSchema = z.object({
      id: z.string().min(5),
      count: z.number().min(1).max(100),
      active: z.boolean(),
      category: z.enum(['A', 'B', 'C']),
      optionalField: z.string().optional(),
    });

    const openApiSchema = zodToOpenApiSchema(testSchema) as any;
    assert.equal(openApiSchema.type, 'object');
    assert.equal(openApiSchema.properties.id.type, 'string');
    assert.equal(openApiSchema.properties.id.minLength, 5);
    assert.equal(openApiSchema.properties.count.type, 'number');
    assert.equal(openApiSchema.properties.count.minimum, 1);
    assert.equal(openApiSchema.properties.count.maximum, 100);
    assert.equal(openApiSchema.properties.active.type, 'boolean');
    assert.deepEqual(openApiSchema.properties.category.enum, ['A', 'B', 'C']);
    assert.ok(openApiSchema.required.includes('id'));
    assert.ok(!openApiSchema.required.includes('optionalField'));
  });

  it('should generate a valid OpenAPI 3.0.3 document with all endpoints and schemas', () => {
    const spec = buildOpenApiSpec();

    assert.equal(spec.openapi, '3.0.3');
    assert.equal(spec.info.title, 'Pactum Trust Layer API');
    assert.ok(spec.paths['/health']);
    assert.ok(spec.paths['/metrics']);
    assert.ok(spec.paths['/commitments']);
    assert.ok(spec.paths['/commitments/{id}']);
    assert.ok(spec.paths['/reputation/{address}']);
    const paidHistory = spec.paths['/reputation/{address}/paid-history']?.get;
    assert.ok(paidHistory);
    assert.ok(paidHistory.responses['404']);
    const paidHistorySuccess = paidHistory.responses['200'];
    assert.ok(paidHistorySuccess);
    const paidHistorySchema = (paidHistorySuccess as any).content['application/json'].schema;
    assert.equal(paidHistorySchema.additionalProperties, false);
    assert.equal('pactId' in paidHistorySchema.properties, false);
    assert.ok(spec.paths['/reputation/export/certificate']);
    assert.ok(spec.paths['/api/analytics']);
    assert.ok(spec.paths['/pacts']);
    assert.ok(spec.paths['/pacts/public-receipts']?.post?.security);
    assert.ok(spec.paths['/pacts/public-receipts/{token}']?.get?.responses['200']);
    assert.ok(spec.paths['/pacts/public-receipts/{token}']?.delete?.security);
    const revokeReceipt = spec.paths['/pacts/public-receipts/{token}']?.delete;
    assert.ok(revokeReceipt);
    const revokedResponse = revokeReceipt.responses['204'];
    assert.ok(revokedResponse);
    assert.ok((revokedResponse as any).headers['X-Pactum-Public-Chain-Notice']);
    const pactInboxGet = spec.paths['/pacts']?.get;
    assert.ok(pactInboxGet);
    assert.deepEqual(
      pactInboxGet.parameters?.map((p) => p.name),
      ['role', 'payment_status', 'work_status', 'cursor', 'limit'],
    );
    assert.ok(pactInboxGet.responses['200']);
    assert.ok(pactInboxGet.responses['400']);
    assert.ok(pactInboxGet.responses['401']);
    assert.ok(pactInboxGet.responses['500']);
    assert.ok(pactInboxGet.responses['503']);
    assert.ok(spec.paths['/api/v1/pacts/{pactId}/deliveries']);
    assert.ok((spec.paths['/api/v1/pacts/{pactId}/deliveries'] as Record<string, unknown>).get);
    assert.ok(spec.components.schemas.DeliveryHistoryResponse);
    assert.ok(spec.components.schemas.DeliveryEvidenceRef);
    assert.ok(spec.paths['/api/v1/pacts/{pactId}/deliveries/{revision}/approve']);
    assert.ok(spec.paths['/api/v1/pacts/{pactId}/escalation']);
    assert.ok(spec.paths['/api/v1/pacts/{pactId}/escalation/withdraw']);

    // Check unified error & security scheme definitions
    assert.ok(spec.components.securitySchemes?.ActorAddress);
    assert.ok(spec.components.securitySchemes?.BearerAuth);
    assert.ok(spec.components.schemas.ApiError);
    assert.ok(spec.components.schemas.PactInboxItem);

    // Check Zod schema derivation
    assert.ok(spec.components.schemas.Commitment);
    const commitmentObj = spec.components.schemas.Commitment as any;
    assert.equal(commitmentObj.type, 'object');
    assert.ok(commitmentObj.properties.issuer);
    assert.ok(commitmentObj.properties.counterparty);
    assert.ok(commitmentObj.properties.due_at);
  });
});
