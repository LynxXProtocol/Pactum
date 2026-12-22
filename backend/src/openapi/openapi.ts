import { Router, Request, Response } from 'express';
import { commitmentSchema } from '../schemas/commitment';

export type OpenApiParameter = {
  name: string;
  in: 'query' | 'header' | 'path' | 'cookie';
  description?: string;
  required?: boolean;
  schema: Record<string, unknown>;
};

export type OpenApiRequestBody = {
  description?: string;
  required?: boolean;
  content: {
    'application/json': {
      schema: Record<string, unknown>;
    };
  };
};

export type OpenApiResponse = {
  description: string;
  headers?: Record<string, { description?: string; schema: Record<string, unknown> }>;
  content?: {
    'application/json'?: {
      schema: Record<string, unknown>;
    };
    'text/plain'?: {
      schema: Record<string, unknown>;
    };
  };
};

export type OpenApiOperation = {
  summary: string;
  description?: string;
  tags?: string[];
  parameters?: OpenApiParameter[];
  requestBody?: OpenApiRequestBody;
  security?: Array<Record<string, string[]>>;
  responses: Record<string, OpenApiResponse>;
};

export type OpenApiPathItem = {
  get?: OpenApiOperation;
  post?: OpenApiOperation;
  put?: OpenApiOperation;
  delete?: OpenApiOperation;
  patch?: OpenApiOperation;
};

export type OpenApiSpec = {
  openapi: string;
  info: {
    title: string;
    version: string;
    description: string;
    contact?: {
      name?: string;
      url?: string;
    };
  };
  servers: Array<{ url: string; description?: string }>;
  paths: Record<string, OpenApiPathItem>;
  components: {
    securitySchemes?: Record<string, unknown>;
    schemas: Record<string, unknown>;
  };
};

/**
 * Converts a Zod Schema to an OpenAPI 3.0 Schema Object
 */
export function zodToOpenApiSchema(schema: any): Record<string, unknown> {
  if (!schema || !schema._def) {
    return { type: 'object' };
  }

  const def = schema._def;
  const typeName = def.type;

  switch (typeName) {
    case 'string': {
      const res: Record<string, unknown> = { type: 'string' };
      if (def.checks) {
        for (const check of def.checks) {
          const c = check?._zod?.def ?? check;
          if (c.check === 'min_length' || c.check === 'min') res.minLength = c.minimum ?? c.value;
          if (c.check === 'max_length' || c.check === 'max') res.maxLength = c.maximum ?? c.value;
          if (c.check === 'string_format' && c.format === 'datetime') res.format = 'date-time';
        }
      }
      return res;
    }
    case 'number': {
      const res: Record<string, unknown> = { type: 'number' };
      if (def.checks) {
        for (const check of def.checks) {
          const c = check?._zod?.def ?? check;
          if (c.check === 'greater_than' || c.check === 'min') res.minimum = c.value ?? c.minimum;
          if (c.check === 'less_than' || c.check === 'max') res.maximum = c.value ?? c.maximum;
        }
      }
      return res;
    }
    case 'boolean':
      return { type: 'boolean' };
    case 'enum':
      return {
        type: 'string',
        enum: schema.options ?? Object.values(def.entries ?? {}),
      };
    case 'optional':
      return zodToOpenApiSchema(def.innerType);
    case 'nullable':
      return {
        ...zodToOpenApiSchema(def.innerType),
        nullable: true,
      };
    case 'array':
      return {
        type: 'array',
        items: zodToOpenApiSchema(def.element ?? def.type),
      };
    case 'object': {
      const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];

      for (const [key, propSchema] of Object.entries(shape as Record<string, any>)) {
        properties[key] = zodToOpenApiSchema(propSchema);
        if (propSchema?._def?.type !== 'optional') {
          required.push(key);
        }
      }

      const out: Record<string, unknown> = {
        type: 'object',
        properties,
      };
      if (required.length > 0) {
        out.required = required;
      }
      return out;
    }
    default:
      return { type: 'string' };
  }
}

/**
 * Builds the complete OpenAPI 3.0 specification for Pactum Trust Layer API
 */
export function buildOpenApiSpec(): OpenApiSpec {
  const commitmentOpenApiSchema = zodToOpenApiSchema(commitmentSchema);

  return {
    openapi: '3.0.3',
    info: {
      title: 'Pactum Trust Layer API',
      version: '1.0.0',
      description:
        'OpenAPI 3.0 specification for Pactum Trust Layer — on-chain Soroban commitments, reputation scoring, and analytics.',
      contact: {
        name: 'Pactum Protocol Core Team',
        url: 'https://github.com/LynxXProtocol/Pactum',
      },
    },
    servers: [
      {
        url: '/',
        description: 'Current Environment API Root',
      },
    ],
    paths: {
      '/health': {
        get: {
          summary: 'Service Health Check',
          description: 'Returns the health status and current server timestamp.',
          tags: ['System'],
          responses: {
            '200': {
              description: 'Service is operational',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      status: { type: 'string', example: 'ok' },
                      timestamp: { type: 'string', format: 'date-time' },
                    },
                    required: ['status', 'timestamp'],
                  },
                },
              },
            },
          },
        },
      },
      '/ready': {
        get: {
          summary: 'Service Readiness Probe',
          description:
            'Reports whether the API can serve traffic. Returns 200 only when every ' +
            'configured dependency is reachable, and 503 otherwise. A configured Redis ' +
            'cluster that failed to initialize is reported as down (never as ready); an ' +
            'unconfigured Redis is reported as skipped. Compose gates dependent services ' +
            'on this endpoint.',
          tags: ['System'],
          responses: {
            '200': {
              description: 'All configured dependencies are reachable',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      status: { type: 'string', enum: ['ready'] },
                      checks: {
                        type: 'object',
                        properties: {
                          redis: { type: 'string', enum: ['ok', 'skipped'] },
                          postgres: { type: 'string', enum: ['ok'] },
                        },
                        required: ['redis', 'postgres'],
                      },
                      timestamp: { type: 'string', format: 'date-time' },
                    },
                    required: ['status', 'checks', 'timestamp'],
                  },
                },
              },
            },
            '503': {
              description: 'A configured dependency is unreachable',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      status: { type: 'string', enum: ['not_ready'] },
                      checks: {
                        type: 'object',
                        properties: {
                          redis: { type: 'string', enum: ['ok', 'down', 'skipped'] },
                          postgres: { type: 'string', enum: ['ok', 'down'] },
                        },
                        required: ['redis', 'postgres'],
                      },
                      timestamp: { type: 'string', format: 'date-time' },
                    },
                    required: ['status', 'checks', 'timestamp'],
                  },
                },
              },
            },
          },
        },
      },
      '/metrics': {
        get: {
          summary: 'Prometheus Metrics Scraping Endpoint',
          description: 'Exposes Prometheus system and application metrics.',
          tags: ['System'],
          responses: {
            '200': {
              description: 'Prometheus metrics',
              content: {
                'text/plain': {
                  schema: { type: 'string' },
                },
              },
            },
          },
        },
      },
      '/notifications/preferences': {
        get: {
          summary: 'Get notification preferences',
          description:
            'Returns optional email reminder consent and the user timezone. Required in-app settlement notifications remain enabled independently.',
          tags: ['Notifications'],
          security: [{ ActorAddress: [] }],
          responses: {
            '200': { description: 'Current notification preferences' },
            '401': { description: 'Authentication required' },
            '503': { description: 'Preferences could not be loaded' },
          },
        },
        patch: {
          summary: 'Update notification preferences',
          description:
            'Updates optional email reminder consent and/or an IANA timezone. Enabling email reminders is explicit consent. The response includes a one-time unsubscribe token; store it securely when configuring email delivery.',
          tags: ['Notifications'],
          security: [{ ActorAddress: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    emailReminders: { type: 'boolean' },
                    timezone: {
                      type: 'string',
                      minLength: 1,
                      maxLength: 100,
                      example: 'Africa/Lagos',
                    },
                  },
                  additionalProperties: false,
                  minProperties: 1,
                },
              },
            },
          },
          responses: {
            '200': { description: 'Preferences updated' },
            '400': { description: 'Invalid preferences or timezone' },
            '401': { description: 'Authentication required' },
            '503': { description: 'Preferences could not be saved' },
          },
        },
      },
      '/notifications/unsubscribe': {
        post: {
          summary: 'Unsubscribe from optional email reminders',
          description:
            'Processes an opaque one-click unsubscribe token. This does not disable required in-app settlement notifications.',
          tags: ['Notifications'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { token: { type: 'string' } },
                  required: ['token'],
                  additionalProperties: false,
                },
              },
            },
          },
          responses: {
            '200': { description: 'Email reminders disabled' },
            '404': { description: 'Invalid or already-used unsubscribe token' },
            '503': { description: 'Unsubscribe could not be processed' },
          },
        },
      },
      '/commitments': {
        get: {
          summary: 'List Commitments',
          description: 'Fetch and filter commitments across actors, status, or templates.',
          tags: ['Commitments'],
          parameters: [
            {
              name: 'template',
              in: 'query',
              description: 'Filter by commitment template',
              required: false,
              schema: {
                type: 'string',
                enum: ['Freeform', 'RefundDeposit', 'SLAGuarantee', 'MilestoneCheckIn'],
              },
            },
            {
              name: 'cursor',
              in: 'query',
              description: 'Pagination cursor for keyset pagination',
              required: false,
              schema: { type: 'string' },
            },
            {
              name: 'limit',
              in: 'query',
              description: 'Maximum number of items to return',
              required: false,
              schema: { type: 'integer', default: 20, minimum: 1, maximum: 100 },
            },
          ],
          responses: {
            '200': {
              description: 'List of commitments',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      message: { type: 'string' },
                      filter: { type: 'object' },
                      items: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/Commitment' },
                      },
                      next_cursor: { type: 'string', nullable: true },
                    },
                  },
                },
              },
            },
          },
        },
        post: {
          summary: 'Create Commitment',
          description: 'Create a new on-chain or off-chain commitment.',
          tags: ['Commitments'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Commitment' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Commitment created successfully',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      message: { type: 'string' },
                      data: { $ref: '#/components/schemas/Commitment' },
                    },
                  },
                },
              },
            },
            '400': {
              description: 'Validation error',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      error: { type: 'string' },
                      details: { type: 'array', items: { type: 'object' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/commitments/{id}': {
        get: {
          summary: 'Get Commitment by ID',
          description: 'Retrieve detailed state of a commitment by ID.',
          tags: ['Commitments'],
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Commitment details',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      message: { type: 'string' },
                      id: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
        put: {
          summary: 'Update Commitment by ID',
          description: 'Update the parameters or state of an existing commitment.',
          tags: ['Commitments'],
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Commitment' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Commitment updated successfully',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      message: { type: 'string' },
                      data: { $ref: '#/components/schemas/Commitment' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/pacts/{pactId}/receipt': {
        get: {
          summary: 'Read the versioned payment receipt for a pact',
          description:
            'Returns a receipt whose schemaVersion is negotiated from the `version` query parameter or the '
            + '`Accept` header. `receiptId` is the SHA-256 of the body without it, so a client can verify what it got. '
            + 'Unsettled pacts answer 409; versions are advertised at /pacts/{pactId}/receipt/versions.',
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: 'pactId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'version', in: 'query', required: false, schema: { type: 'string', enum: ['pact-payment-receipt.v1'] } },
          ],
          responses: {
            '200': {
              description: 'Versioned payment receipt',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['schemaVersion', 'receiptId', 'outcome', 'pact', 'amounts', 'settlement'],
                    properties: {
                      schemaVersion: { type: 'string', enum: ['pact-payment-receipt.v1'] },
                      receiptId: { type: 'string' },
                      outcome: { type: 'string', enum: ['paid', 'refunded', 'partially_resolved', 'cancelled'] },
                    },
                  },
                },
              },
            },
            '400': { description: 'UNSUPPORTED_RECEIPT_VERSION' },
            '401': { description: 'Missing or invalid bearer token' },
            '404': { description: 'Unknown pact, or caller is not a participant' },
            '409': { description: 'RECEIPT_NOT_AVAILABLE / RECEIPT_NOT_FINAL' },
          },
        },
      },
      '/pacts/{pactId}/receipt/versions': {
        get: {
          summary: 'Advertise supported payment receipt schema versions',
          parameters: [{ name: 'pactId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Supported and default receipt versions' } },
        },
      },
      '/pacts/public-receipts': {
        post: {
          summary: 'Publish a consented completion receipt',
          description:
            'Publishes an allowlisted settlement reference for the authenticated subject. Chain data is public and may reveal additional information.',
          tags: ['Payment Pacts'],
          security: [{ BearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['pactId', 'consentVersion', 'publish'],
                  properties: {
                    pactId: { type: 'string', minLength: 1, maxLength: 128 },
                    consentVersion: { type: 'string', enum: ['pact-public-receipt.v1'] },
                    publish: { type: 'boolean', enum: [true] },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Existing or newly created consent link', content: { 'application/json': { schema: {
              type: 'object', required: ['token', 'sharePath', 'consentVersion', 'publicChainVisibilityNotice'],
              properties: { token: { type: 'string' }, sharePath: { type: 'string' },
                consentVersion: { type: 'string', enum: ['pact-public-receipt.v1'] },
                publicChainVisibilityNotice: { type: 'string', description: 'Unpublishing revokes this app-hosted link but cannot remove settlement details already recorded on a public chain.' } },
            } } } },
            '400': { description: 'Explicit consent is missing or invalid' },
            '401': { description: 'Authentication required' },
            '404': { description: 'No eligible verified receipt for this subject' },
            '503': { description: 'Receipt service unavailable' },
          },
        },
      },
      '/pacts/public-receipts/{token}': {
        get: {
          summary: 'Read a public completion receipt',
          description: 'Returns settlement evidence only. A receipt does not certify work quality.',
          tags: ['Payment Pacts'],
          parameters: [
            {
              name: 'token',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
            },
          ],
          responses: {
            '200': {
              description: 'Allowlisted public evidence',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['version', 'network', 'contractId', 'outcome', 'transactionHash'],
                    properties: {
                      version: { type: 'string', enum: ['pact-public-receipt.v1'] },
                      network: { type: 'string', enum: ['testnet', 'mainnet', 'futurenet'] },
                      contractId: { type: 'string', pattern: '^C[A-Z2-7]{55}$' },
                      outcome: { type: 'string', enum: ['paid', 'late'] },
                      transactionHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                    },
                  },
                },
              },
            },
            '404': { description: 'Unknown, revoked or no longer eligible' },
            '503': { description: 'Receipt service unavailable' },
          },
        },
        delete: {
          summary: 'Revoke a public receipt link',
          description: 'Idempotently revokes this app-hosted link. Settlement details already recorded on the public Stellar/Soroban ledger cannot be removed.',
          tags: ['Payment Pacts'],
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: 'token',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
            },
          ],
          responses: {
            '204': {
              description: 'Link revoked; public-chain records remain visible',
              headers: {
                'X-Pactum-Public-Chain-Notice': {
                  description: 'Explains that revoking the app-hosted link cannot remove public-chain settlement data.',
                  schema: { type: 'string' },
                },
              },
            },
            '401': { description: 'Authentication required' },
            '404': { description: 'Link not found or not owned by this subject' },
            '503': { description: 'Receipt service unavailable' },
          },
        },
      },
      '/pacts': {
        get: {
          summary: 'List Authenticated User Pact Inbox',
          description:
            'Returns a stable cursor-paginated inbox of active and historical pacts where the authenticated subject is buyer, seller, or resolver (including linked addresses). Supports role, payment_status, and work_status filters plus as-of ledger and data-freshness metadata. Mounted at /pacts and /api/pacts. Compatibility: a bare request with no query string keeps the legacy unpaged behavior and reports limit as the returned item count; supplying any query parameter opts into pagination with default limit 20.',
          tags: ['Payment Pacts'],
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: 'role',
              in: 'query',
              required: false,
              description: 'Filter by the authenticated subject role in the pact.',
              schema: { type: 'string', enum: ['buyer', 'seller', 'resolver'] },
            },
            {
              name: 'payment_status',
              in: 'query',
              required: false,
              description:
                'Filter by canonical funding/payment status. Values are never collapsed or inferred beyond the injected projection boundary.',
              schema: {
                type: 'string',
                enum: [
                  'draft',
                  'awaiting_funding',
                  'funding_pending',
                  'funded',
                  'released',
                  'refunded',
                  'cancelled',
                ],
              },
            },
            {
              name: 'work_status',
              in: 'query',
              required: false,
              description: 'Filter by independent delivery/work approval status.',
              schema: {
                type: 'string',
                enum: ['no_delivery', 'awaiting_approval', 'approved', 'approval_stale'],
              },
            },
            {
              name: 'cursor',
              in: 'query',
              required: false,
              description:
                'Opaque keyset cursor returned as next_cursor. Legacy unversioned {time,id} cursors are accepted; malformed or unsupported versions fail closed with 400.',
              schema: { type: 'string', minLength: 1, maxLength: 1024 },
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              description:
                'Maximum number of inbox items to return. Omitted on a request with at least one query parameter defaults to 20; a bare request without query parameters remains legacy-unpaged.',
              schema: { type: 'integer', default: 20, minimum: 1, maximum: 100 },
            },
          ],
          responses: {
            '200': {
              description: 'Stable keyset-paginated pact inbox page with freshness metadata',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: [
                      'items',
                      'next_cursor',
                      'limit',
                      'has_more',
                      'filter',
                      'as_of',
                      'freshness',
                    ],
                    properties: {
                      items: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/PactInboxItem' },
                      },
                      next_cursor: { type: 'string', nullable: true },
                      limit: {
                        type: 'integer',
                        minimum: 0,
                        maximum: 100,
                        description:
                          'Applied page size. 1-100 for paged requests; a legacy bare request reports the returned item count, including 0 for an empty legacy response.',
                      },
                      has_more: { type: 'boolean' },
                      filter: {
                        type: 'object',
                        properties: {
                          role: { type: 'string', enum: ['buyer', 'seller', 'resolver'] },
                          payment_status: {
                            type: 'string',
                            enum: [
                              'draft',
                              'awaiting_funding',
                              'funding_pending',
                              'funded',
                              'released',
                              'refunded',
                              'cancelled',
                            ],
                          },
                          work_status: {
                            type: 'string',
                            enum: [
                              'no_delivery',
                              'awaiting_approval',
                              'approved',
                              'approval_stale',
                            ],
                          },
                        },
                      },
                      as_of: {
                        type: 'object',
                        required: [
                          'ledger_sequence',
                          'ledger_hash',
                          'ledger_closed_at',
                          'observed_at',
                        ],
                        properties: {
                          ledger_sequence: { type: 'integer', nullable: true },
                          ledger_hash: { type: 'string', nullable: true },
                          ledger_closed_at: { type: 'string', format: 'date-time', nullable: true },
                          observed_at: { type: 'string', format: 'date-time' },
                        },
                      },
                      freshness: {
                        type: 'object',
                        required: ['status', 'age_seconds', 'max_age_seconds'],
                        properties: {
                          status: { type: 'string', enum: ['fresh', 'stale', 'unknown'] },
                          age_seconds: { type: 'integer', nullable: true },
                          max_age_seconds: { type: 'integer' },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': {
              description:
                'Malformed filter, limit, unknown query parameter, or invalid/unsupported cursor',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      error: { type: 'string' },
                      message: { type: 'string' },
                      details: { type: 'array', items: { type: 'object' } },
                    },
                  },
                },
              },
            },
            '401': { description: 'Missing or invalid bearer session token' },
            '500': {
              description: 'Unexpected pact inbox store failure (sanitized message)',
            },
            '503': {
              description:
                'Injected payment/work projection or ledger freshness metadata is unavailable',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/PactInboxError' },
                },
              },
            },
          },
        },
      },
      '/reputation/{address}/paid-history': {
        get: {
          summary: 'Get Opted-In Public Paid-History Aggregates',
          description:
            'Returns policy-allowlisted aggregate counts only when the subject has public visibility, allowPublicProfile, and allowReputationIndexing enabled. Pact IDs, counterparties, amounts, timestamps, terms, evidence references, and receipt links are not included. Missing, private, or unpublished profiles return the same 404. Responses are not cacheable.',
          tags: ['Reputation'],
          parameters: [
            {
              name: 'address',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
            },
          ],
          responses: {
            '200': {
              description: 'Allowlisted aggregate summary',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: [
                      'policyVersion',
                      'subject',
                      'eligible',
                      'reasonCodes',
                      'requirements',
                      'categories',
                      'qualifying',
                      'diagnostics',
                    ],
                    properties: {
                      policyVersion: { type: 'string', enum: ['pact-005.v1'] },
                      subject: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
                      eligible: { type: 'boolean' },
                      reasonCodes: {
                        type: 'array',
                        items: {
                          type: 'string',
                          enum: [
                            'insufficient_qualifying_history',
                            'insufficient_distinct_counterparties',
                          ],
                        },
                      },
                      requirements: {
                        type: 'object',
                        additionalProperties: false,
                        required: [
                          'minimumQualifyingCompletedPacts',
                          'minimumDistinctCounterparties',
                          'maxCountedPactsPerCounterparty',
                        ],
                        properties: {
                          minimumQualifyingCompletedPacts: { type: 'integer', minimum: 0 },
                          minimumDistinctCounterparties: { type: 'integer', minimum: 0 },
                          maxCountedPactsPerCounterparty: { type: 'integer', minimum: 0 },
                        },
                      },
                      categories: {
                        type: 'object',
                        additionalProperties: false,
                        required: [
                          'paid',
                          'late',
                          'splitResolved',
                          'refunded',
                          'disputed',
                          'cancelled',
                          'legacy',
                        ],
                        properties: {
                          paid: { type: 'integer', minimum: 0 },
                          late: { type: 'integer', minimum: 0 },
                          splitResolved: { type: 'integer', minimum: 0 },
                          refunded: { type: 'integer', minimum: 0 },
                          disputed: { type: 'integer', minimum: 0 },
                          cancelled: { type: 'integer', minimum: 0 },
                          legacy: { type: 'integer', minimum: 0 },
                        },
                      },
                      qualifying: {
                        type: 'object',
                        additionalProperties: false,
                        required: [
                          'total',
                          'paidOnTime',
                          'late',
                          'splitResolved',
                          'distinctCounterparties',
                          'repeatedCounterpartyExcluded',
                        ],
                        properties: {
                          total: { type: 'integer', minimum: 0 },
                          paidOnTime: { type: 'integer', minimum: 0 },
                          late: { type: 'integer', minimum: 0 },
                          splitResolved: { type: 'integer', minimum: 0 },
                          distinctCounterparties: { type: 'integer', minimum: 0 },
                          repeatedCounterpartyExcluded: { type: 'integer', minimum: 0 },
                        },
                      },
                      diagnostics: {
                        type: 'object',
                        additionalProperties: false,
                        required: [
                          'inputRecords',
                          'acceptedRecords',
                          'rejectedRecords',
                          'duplicateRecordsIgnored',
                          'rejectionReasons',
                        ],
                        properties: {
                          inputRecords: { type: 'integer', minimum: 0 },
                          acceptedRecords: { type: 'integer', minimum: 0 },
                          rejectedRecords: { type: 'integer', minimum: 0 },
                          duplicateRecordsIgnored: { type: 'integer', minimum: 0 },
                          rejectionReasons: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                              invalid_record: { type: 'integer', minimum: 0 },
                              subject_mismatch: { type: 'integer', minimum: 0 },
                              unverified_evidence: { type: 'integer', minimum: 0 },
                              evidence_kind_mismatch: { type: 'integer', minimum: 0 },
                              self_dealing: { type: 'integer', minimum: 0 },
                              category_terms_mismatch: { type: 'integer', minimum: 0 },
                              duplicate_conflict: { type: 'integer', minimum: 0 },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { description: 'Malformed Stellar address' },
            '404': { description: 'Profile is missing, private, or not published' },
            '503': { description: 'Paid-history aggregate unavailable' },
          },
        },
      },
      '/reputation/{address}': {
        get: {
          summary: 'Get Account Reputation',
          description: 'Query trust score and reputation summary for a Stellar address.',
          tags: ['Reputation'],
          parameters: [
            {
              name: 'address',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
            },
          ],
          responses: {
            '200': {
              description: 'Reputation score details',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      address: { type: 'string' },
                      score: { type: 'number' },
                      tier: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/reputation/export/certificate': {
        post: {
          summary: 'Export Reputation Certificate (Verifiable Credential)',
          description:
            'Generates a KMS-signed Verifiable Credential containing verified reputation data. PACT-088: Credentials now derive from verified facts only (on-chain trust score + PACT-005 paid-history evaluation). Requires authentication and ownership of the address.',
          tags: ['Reputation'],
          parameters: [
            {
              name: 'X-Pactum-Actor-Address',
              in: 'header',
              required: true,
              description: 'Authenticated Stellar address of the caller (must match body address)',
              schema: { type: 'string' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    address: {
                      type: 'string',
                      pattern: '^G[A-Z2-7]{55}$',
                      example: 'GABC123...',
                      description: 'Stellar address to generate certificate for',
                    },
                  },
                  required: ['address'],
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Certificate generated successfully with verified data',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      message: { type: 'string' },
                      certificate: {
                        type: 'string',
                        description: 'JWT-encoded W3C Verifiable Credential',
                      },
                      verifiedData: {
                        type: 'object',
                        properties: {
                          address: { type: 'string' },
                          trustScore: {
                            type: 'number',
                            nullable: true,
                            description: 'On-chain trust score (null if archived or unavailable)',
                          },
                          paidHistoryEligible: { type: 'boolean' },
                          policyVersion: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { description: 'Invalid Stellar address format' },
            '401': { description: 'Missing authentication header' },
            '403': { description: 'Caller does not own the requested address' },
            '500': { description: 'Failed to generate certificate' },
          },
        },
      },
      '/pacts/{pactId}/versions/compare': {
        get: {
          summary: 'Compare Two Pact Versions',
          description:
            'Deterministically compares two pinned pact versions, reporting canonical terms hash equality, field-level material changes (amount, asset, deadline), and party changes. Only pact participants may compare.',
          tags: ['Payment Pacts'],
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: 'pactId',
              in: 'path',
              required: true,
              description: 'Pact identifier',
              schema: { type: 'string' },
            },
            {
              name: 'fromVersion',
              in: 'query',
              required: true,
              description: 'Earlier version number (alias: from)',
              schema: { type: 'integer', minimum: 1 },
            },
            {
              name: 'toVersion',
              in: 'query',
              required: true,
              description: 'Later version number (alias: to)',
              schema: { type: 'integer', minimum: 1 },
            },
          ],
          responses: {
            '200': {
              description: 'Deterministic version comparison result',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
            '400': { description: 'Malformed version query parameters' },
            '401': { description: 'Missing authentication' },
            '403': { description: 'Caller is not a pact participant' },
            '404': { description: 'Pact or pinned version not found' },
            '409': { description: 'Stored terms hash integrity mismatch' },
          },
        },
      },
      '/api/pacts/{pactId}/versions/compare': {
        get: {
          summary: 'Compare Two Pact Versions (API Alias)',
          description: 'Alias of /pacts/{pactId}/versions/compare.',
          tags: ['Payment Pacts'],
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: 'pactId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            {
              name: 'fromVersion',
              in: 'query',
              required: true,
              schema: { type: 'integer', minimum: 1 },
            },
            {
              name: 'toVersion',
              in: 'query',
              required: true,
              schema: { type: 'integer', minimum: 1 },
            },
          ],
          responses: {
            '200': {
              description: 'Deterministic version comparison result',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
          },
        },
      },
      '/pacts/disputes/cases': {
        get: {
          summary: 'List Eligible Resolver Dispute Cases',
          description:
            'Returns active disputes assigned to the authenticated resolver. Conflict-of-interest cases are excluded and access is audited without exposing private pact terms.',
          tags: ['Payment Pacts'],
          responses: {
            '200': { description: 'Eligible resolver cases' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Designated resolver role required' },
            '500': { description: 'Resolver case query failed' },
          },
        },
      },
      '/pacts/profile/{address}/export': {
        get: {
          summary: 'Export Owned Pact Metadata & Profile Settings',
          description:
            'Exports authenticated owner profile settings and owned pact metadata with exact integer/decimal amounts, separating app-hosted data from immutable chain evidence.',
          tags: ['Profile Access'],
          parameters: [
            {
              name: 'address',
              in: 'path',
              required: true,
              description: 'Owner Stellar public key (G... 56 characters)',
              schema: { type: 'string' },
            },
            {
              name: 'X-Pactum-Actor-Address',
              in: 'header',
              required: true,
              description: 'Authenticated Stellar address of the caller (must match path address)',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Structured profile and owned pact export',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
            '400': { description: 'Malformed Stellar address' },
            '401': { description: 'Missing authentication header' },
            '403': { description: 'Caller does not own the requested profile' },
          },
        },
      },
      '/pacts/profile/{address}/access': {
        get: {
          summary: 'Get Visibility-Controlled Profile Summary',
          description:
            'Returns app-hosted profile visibility settings subject to private/counterparties_only/public access controls. Public aggregate paid-history is available separately only while visibility is public, allowPublicProfile is true, and allowReputationIndexing is true; private pact details are never included.',
          tags: ['Profile Access'],
          parameters: [
            {
              name: 'address',
              in: 'path',
              required: true,
              description: 'Target Stellar public key (G... 56 characters)',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Visible profile summary',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
            '401': { description: 'Authentication required for counterparty-restricted profile' },
            '403': { description: 'Profile is private or restricted' },
          },
        },
        patch: {
          summary: 'Update App-Hosted Profile Visibility Controls',
          description:
            'Updates visibility, displayName, and indexing preferences for the authenticated owner with optional optimistic concurrency control (expectedVersion). Setting visibility to public opts the profile into publishing aggregate paid-history unless allowPublicProfile or allowReputationIndexing is explicitly false; setting visibility private or either flag false unpublishes it.',
          tags: ['Profile Access'],
          parameters: [
            {
              name: 'address',
              in: 'path',
              required: true,
              description: 'Owner Stellar public key (G... 56 characters)',
              schema: { type: 'string' },
            },
            {
              name: 'X-Pactum-Actor-Address',
              in: 'header',
              required: true,
              description: 'Authenticated Stellar address of the owner',
              schema: { type: 'string' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    visibility: {
                      type: 'string',
                      enum: ['private', 'counterparties_only', 'public'],
                    },
                    allowPublicProfile: { type: 'boolean' },
                    allowReputationIndexing: { type: 'boolean' },
                    displayName: { type: 'string', nullable: true, maxLength: 80 },
                    expectedVersion: { type: 'integer', minimum: 1 },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Updated profile visibility settings',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      publicChainVisibilityNotice: {
                        type: 'string',
                        description:
                          'Disabling public profile visibility or reputation indexing hides the app-hosted aggregate but cannot erase public-chain settlement records; selected receipt links must be revoked separately.',
                      },
                    },
                  },
                },
              },
            },
            '400': { description: 'Malformed input' },
            '401': { description: 'Missing authentication header' },
            '403': { description: 'Forbidden' },
            '409': { description: 'Optimistic concurrency version conflict' },
          },
        },
      },
      '/pacts/profile/{address}/app-data': {
        delete: {
          summary: 'Delete App-Hosted Profile & Pact Metadata',
          description:
            'Idempotently deletes mutable app-hosted profile and private pact metadata while explicitly preserving immutable Stellar/Soroban chain evidence references.',
          tags: ['Profile Access'],
          parameters: [
            {
              name: 'address',
              in: 'path',
              required: true,
              description: 'Owner Stellar public key (G... 56 characters)',
              schema: { type: 'string' },
            },
            {
              name: 'X-Pactum-Actor-Address',
              in: 'header',
              required: true,
              description: 'Authenticated Stellar address of the owner',
              schema: { type: 'string' },
            },
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: true,
              description: 'Unique idempotency key (8-128 URL-safe chars)',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description:
                'Deletion result showing app records removed and immutable chain evidence preserved',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
            '400': { description: 'Missing or malformed Idempotency-Key or address' },
            '401': { description: 'Missing authentication header' },
            '403': { description: 'Forbidden' },
            '409': { description: 'Idempotency-Key reused for a different account' },
          },
        },
      },
      '/pacts/{id}/commands/approve-release': {
        post: {
          summary: 'Build buyer approval/release signing intent',
          description: 'Validates buyer authority and binds the command to the accepted pact version/terms hash and delivery revision digest. Returns a client-signing intent; does not sign or submit.',
          tags: ['Pacts'],
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['expectedVersion','revision','contentDigest'], properties: { expectedVersion: { type: 'integer', minimum: 1 }, revision: { type: 'integer', minimum: 1 }, contentDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' }, evidenceDigest: { type: 'string', pattern: '^[a-f0-9]{64}$', nullable: true }, idempotencyKey: { type: 'string' } } } } } },
          responses: { '201': { description: 'Signing intent created' }, '200': { description: 'Idempotent replay' }, '400': { description: 'Invalid request' }, '401': { description: 'Unauthorized' }, '403': { description: 'Forbidden' }, '404': { description: 'Not found' }, '409': { description: 'State/version conflict' } },
        },
      },
      '/pacts/{id}/commands/cancel/consent': {
        post: {
          summary: 'Record cancellation consent signing intent',
          description: 'Validates buyer/seller authority and records cancellation consent bound to the accepted pact version/terms hash and reason digest. Returns a client-signing intent; does not sign or submit.',
          tags: ['Pacts'],
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['expectedVersion','reasonDigest'], properties: { expectedVersion: { type: 'integer', minimum: 1 }, reasonDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' }, idempotencyKey: { type: 'string' } } } } } },
          responses: { '201': { description: 'Signing intent created' }, '200': { description: 'Idempotent replay' }, '400': { description: 'Invalid request' }, '401': { description: 'Unauthorized' }, '403': { description: 'Forbidden' }, '404': { description: 'Not found' }, '409': { description: 'State/version conflict' } },
        },
      },
      '/pacts/{id}/commands/cancel/execute': {
        post: {
          summary: 'Build mutual cancellation execute signing intent',
          description: 'Validates buyer/seller authority and requires both consents for the same accepted pact state/reason digest. Returns a client-signing intent; does not sign or submit.',
          tags: ['Pacts'],
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['expectedVersion','reasonDigest'], properties: { expectedVersion: { type: 'integer', minimum: 1 }, reasonDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' }, idempotencyKey: { type: 'string' } } } } } },
          responses: { '201': { description: 'Signing intent created' }, '200': { description: 'Idempotent replay' }, '400': { description: 'Invalid request' }, '401': { description: 'Unauthorized' }, '403': { description: 'Forbidden' }, '404': { description: 'Not found' }, '409': { description: 'State/version conflict or missing mutual consent' } },
        },
      },
      '/pacts/{id}/disputes/open': {
        post: {
          summary: 'Open Dispute on Accepted Pact (Buyer or Seller)',
          description:
            'Opens an active dispute on an accepted pact. Enforces participant authorization and Idempotency-Key replay protection.',
          tags: ['Payment Pacts'],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': { description: 'Dispute opened' },
            '200': { description: 'Idempotent replay of already-opened dispute' },
            '400': { description: 'Malformed request or missing Idempotency-Key' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Only pact buyer or seller may open a dispute' },
            '404': { description: 'Pact not found' },
            '409': { description: 'Pact state or idempotency conflict' },
          },
        },
      },
      '/pacts/{id}/disputes/evidence': {
        post: {
          summary: 'Submit Private Dispute Evidence (Buyer or Seller)',
          description:
            'Validates content type via magic bytes, encrypts payload at rest (AES-256-GCM), and records idempotent participant evidence metadata without exposing plaintext.',
          tags: ['Payment Pacts'],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': { description: 'Evidence recorded' },
            '200': { description: 'Idempotent replay of recorded evidence' },
            '400': { description: 'Malformed payload or missing Idempotency-Key' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Only pact buyer or seller may submit evidence' },
            '404': { description: 'Pact not found' },
            '409': { description: 'Dispute not active or idempotency conflict' },
            '413': { description: 'Evidence exceeds size cap' },
            '415': { description: 'Unsupported or spoofed content type' },
          },
        },
        get: {
          summary: 'List Restricted Dispute Evidence Metadata',
          description:
            'Returns sanitized evidence metadata to buyer, seller, or the assigned resolver while the dispute is active. Resolver access is revoked after resolution.',
          tags: ['Payment Pacts'],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'List of sanitized evidence metadata records' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Access denied or resolver access revoked' },
            '404': { description: 'Pact not found' },
          },
        },
      },
      '/pacts/{id}/disputes/evidence/{evidenceId}/read-token': {
        post: {
          summary: 'Issue Short-Lived Evidence Read Token',
          description:
            'Issues a short-lived signed token for authorized buyer, seller, or active-dispute resolver.',
          tags: ['Payment Pacts'],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'evidenceId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': { description: 'Signed short-lived read token issued' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Access denied' },
            '404': { description: 'Pact or evidence not found' },
          },
        },
      },
      '/pacts/{id}/disputes/rationales': {
        post: {
          summary: 'Append Immutable Decision Rationale (Resolver Only)',
          description:
            'Appends a hash-chained, immutable decision rationale entry recorded by the designated pact resolver.',
          tags: ['Payment Pacts'],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': { description: 'Rationale appended' },
            '200': { description: 'Idempotent replay of appended rationale' },
            '400': { description: 'Malformed rationale or missing Idempotency-Key' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Designated resolver role required' },
            '409': { description: 'Dispute missing or idempotency conflict' },
          },
        },
        get: {
          summary: 'List Append-Only Decision Rationales',
          description:
            'Returns the ordered hash-chained decision rationale entries to authorized pact participants (buyer, seller, resolver).',
          tags: ['Payment Pacts'],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Ordered decision rationale chain' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Access denied' },
            '404': { description: 'Pact not found' },
          },
        },
      },
      '/pacts/{id}/disputes/allocations': {
        post: {
          summary: 'Execute Resolver Payout & Refund Allocation (Resolver Only)',
          description:
            'Executes an idempotent, conserved resolver payout/refund/fee allocation strictly to the agreed pact parties while appending an immutable decision rationale and closing the dispute.',
          tags: ['Payment Pacts'],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': { description: 'Resolver allocation finalized' },
            '200': { description: 'Idempotent replay of finalized allocation' },
            '400': { description: 'Invalid recipient, sum mismatch, or malformed payload' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Designated resolver role required' },
            '404': { description: 'Pact not found' },
            '409': { description: 'Dispute not active, already resolved, or idempotency conflict' },
          },
        },
        get: {
          summary: 'Fetch Finalized Resolver Allocation',
          description:
            'Returns the finalized resolver allocation record to authorized pact participants (buyer, seller, resolver).',
          tags: ['Payment Pacts'],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Finalized resolver allocation' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Access denied' },
            '404': { description: 'Pact or allocation not found' },
          },
        },
      },
      '/api/analytics': {
        get: {
          summary: 'Get Network Analytics',
          description: 'Aggregated analytics for commitments, volumes, and dispute ratios.',
          tags: ['Analytics'],
          responses: {
            '200': {
              description: 'Network analytics',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/pacts/{pactId}/deliveries': {
        get: {
          summary: 'List Delivery Revisions (Buyer or Seller)',
          description:
            'Returns every delivery revision of the pact, oldest first, with its linked evidence metadata, its previous-revision reference, the approvals and the current approval state. Only the pact buyer or seller may read it. When the server is configured with sessions, a bearer token is required and X-Actor-Address, if sent, must be an address that session controls.',
          tags: ['Payment Pacts'],
          security: [{ BearerAuth: [] }, { ActorAddress: [] }],
          parameters: [
            {
              name: 'pactId',
              in: 'path',
              required: true,
              description: 'Unique payment pact identifier',
              schema: { type: 'string' },
            },
            {
              name: 'X-Actor-Address',
              in: 'header',
              required: false,
              description: 'Stellar public key (G...) of the buyer or seller acting',
              schema: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
            },
          ],
          responses: {
            '200': {
              description: 'Delivery history',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DeliveryHistoryResponse' },
                },
              },
            },
            '401': {
              description: 'Missing or invalid authentication',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
            },
            '403': {
              description: 'Caller is not the pact buyer or seller (FORBIDDEN)',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
            },
            '404': {
              description: 'Pact not found (PACT_NOT_FOUND)',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
            },
          },
        },
        post: {
          summary: 'Submit Delivery Revision (Seller)',
          description:
            'Records an immutable delivery revision for a funded, active payment pact. Requires the seller role and an Idempotency-Key. Link uploaded evidence with `evidenceIds` (each must be evidence the seller uploaded to this pact); the revision then lists that evidence and its `evidenceDigest` is the sha256 of the canonical `pact-079.delivery-evidence.v1` manifest. The legacy inline `evidence` string is still accepted. Each revision keeps a reference to the revision before it. A stale `expectedRevision` is rejected with 409 REVISION_CONFLICT carrying `currentRevision` and `nextRevision`. When the server is configured with sessions, a bearer token is required and X-Actor-Address, if sent, must be an address that session controls.',
          tags: ['Payment Pacts'],
          security: [{ BearerAuth: [] }, { ActorAddress: [] }],
          parameters: [
            {
              name: 'pactId',
              in: 'path',
              required: true,
              description: 'Unique payment pact identifier',
              schema: { type: 'string' },
            },
            {
              name: 'X-Actor-Address',
              in: 'header',
              required: false,
              description:
                'Stellar public key (G...) of the pact seller. Required without a bearer session; optional with one.',
              schema: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
            },
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: true,
              description: 'Caller-supplied idempotency key scoped per pact',
              schema: { type: 'string', minLength: 1, maxLength: 128 },
            },
            {
              name: 'X-Correlation-Id',
              in: 'header',
              required: false,
              description: 'Optional request correlation ID echoed in response and logs',
              schema: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,128}$' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SubmitDeliveryRequest' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Delivery revision recorded',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DeliverySubmissionResponse' },
                },
              },
            },
            '200': {
              description: 'Idempotent replay of an already recorded delivery revision',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DeliverySubmissionResponse' },
                },
              },
            },
            '400': {
              description: 'Validation or missing idempotency key error',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '401': {
              description: 'Missing actor authentication',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '403': {
              description: 'Caller is not the pact seller (SELLER_ROLE_REQUIRED)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '409': {
              description:
                'State, concurrency, or idempotency conflict (REVISION_CONFLICT, IDEMPOTENCY_KEY_REUSED, PACT_NOT_FUNDED, PACT_ALREADY_SETTLED, PACT_FROZEN, REVISION_LIMIT_EXCEEDED)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '422': {
              description:
                'Content, digest or evidence validation failure (DIGEST_MISMATCH, DELIVERY_EMPTY, EVIDENCE_REFERENCE_INVALID with details.reason not_found or not_uploaded_by_seller)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '503': {
              description:
                'Evidence linking is unavailable (SERVICE_UNAVAILABLE); nothing was recorded, retry later',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
          },
        },
      },
      '/api/v1/pacts/{pactId}/deliveries/{revision}/approve': {
        post: {
          summary: 'Approve Delivery Revision (Buyer)',
          description:
            'Binds buyer approval to an exact delivery revision and contentDigest. Requires the buyer role. When the server is configured with sessions, a bearer token is required and X-Actor-Address, if sent, must be an address that session controls.',
          tags: ['Payment Pacts'],
          security: [{ BearerAuth: [] }, { ActorAddress: [] }],
          parameters: [
            {
              name: 'pactId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            {
              name: 'revision',
              in: 'path',
              required: true,
              schema: { type: 'integer', minimum: 1 },
            },
            {
              name: 'X-Actor-Address',
              in: 'header',
              required: true,
              description: 'Authenticated Stellar public key (G...) of the pact buyer',
              schema: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ApproveDeliveryRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Delivery revision approved (or idempotent duplicate approval)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DeliveryApprovalResponse' },
                },
              },
            },
            '401': {
              description: 'Missing actor authentication',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '403': {
              description: 'Caller is not the pact buyer (BUYER_ROLE_REQUIRED)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '404': {
              description: 'Pact or revision not found',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '409': {
              description: 'Stale revision (STALE_REVISION) or invalid pact state',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '422': {
              description: 'Digest mismatch (DIGEST_MISMATCH)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
          },
        },
      },
      '/api/v1/pacts/{pactId}/escalation': {
        get: {
          summary: 'Assess Deadline Escalation Eligibility',
          description:
            'Deterministically assesses whether a pact is past dueAt + accepted policy graceSeconds and eligible for buyer escalation.',
          tags: ['Payment Pacts'],
          parameters: [
            {
              name: 'pactId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Deterministic deadline assessment',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DeadlineAssessmentResponse' },
                },
              },
            },
            '404': {
              description: 'Pact not found',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
          },
        },
        post: {
          summary: 'Open Deadline Escalation (Buyer)',
          description:
            'Opens a buyer deadline escalation (refund or dispute) once dueAt + graceSeconds has elapsed.',
          tags: ['Payment Pacts'],
          security: [{ ActorAddress: [] }],
          parameters: [
            {
              name: 'pactId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            {
              name: 'X-Actor-Address',
              in: 'header',
              required: true,
              description: 'Authenticated Stellar public key (G...) of the pact buyer',
              schema: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
            },
          ],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/OpenEscalationRequest' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Escalation opened',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/EscalationResponse' },
                },
              },
            },
            '200': {
              description: 'Existing open escalation returned idempotently',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/EscalationResponse' },
                },
              },
            },
            '401': {
              description: 'Missing actor authentication',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '403': {
              description: 'Caller is not the pact buyer (BUYER_ROLE_REQUIRED)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '409': {
              description: 'Deadline not elapsed (DEADLINE_NOT_ELAPSED) or escalation unavailable',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
          },
        },
      },
      '/api/v1/pacts/{pactId}/escalation/withdraw': {
        post: {
          summary: 'Withdraw Deadline Escalation (Buyer)',
          description: 'Withdraws an open deadline escalation for a payment pact.',
          tags: ['Payment Pacts'],
          security: [{ ActorAddress: [] }],
          parameters: [
            {
              name: 'pactId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            {
              name: 'X-Actor-Address',
              in: 'header',
              required: true,
              description: 'Authenticated Stellar public key (G...) of the pact buyer',
              schema: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
            },
          ],
          responses: {
            '200': {
              description: 'Escalation withdrawn',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/EscalationWithdrawResponse' },
                },
              },
            },
            '401': {
              description: 'Missing actor authentication',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '403': {
              description: 'Caller is not the pact buyer (BUYER_ROLE_REQUIRED)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
            '409': {
              description: 'No open escalation to withdraw',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ApiError' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        ActorAddress: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Actor-Address',
          description:
            'Stellar public key (G...) identifying the acting Buyer or Seller. On servers configured with sessions it only selects one of the addresses the bearer session controls.',
        },
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'Pactum session token',
          description: 'Session token issued by /auth and sent as Authorization: Bearer <token>. Required for delivery routes when sessions are configured.',
        },
      },
      schemas: {
        Commitment: commitmentOpenApiSchema,
        PactInboxItem: {
          type: 'object',
          required: [
            'id',
            'seller',
            'buyer',
            'resolver',
            'status',
            'currentVersion',
            'acceptedVersion',
            'termsHash',
            'terms',
            'createdAt',
            'updatedAt',
            'acceptedAt',
            'role',
            'paymentStatus',
            'workStatus',
          ],
          properties: {
            id: { type: 'string' },
            seller: { type: 'string' },
            buyer: { type: 'string', nullable: true },
            resolver: { type: 'string', nullable: true },
            status: { type: 'string', enum: ['draft', 'accepted', 'frozen', 'cancelled'] },
            currentVersion: { type: 'integer' },
            acceptedVersion: { type: 'integer', nullable: true },
            termsHash: { type: 'string' },
            terms: { type: 'object' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            acceptedAt: { type: 'string', format: 'date-time', nullable: true },
            role: { type: 'string', enum: ['buyer', 'seller', 'resolver'] },
            paymentStatus: {
              type: 'string',
              enum: [
                'draft',
                'awaiting_funding',
                'funding_pending',
                'funded',
                'released',
                'refunded',
                'cancelled',
              ],
            },
            workStatus: {
              type: 'string',
              enum: ['no_delivery', 'awaiting_approval', 'approved', 'approval_stale'],
            },
          },
        },
        PactInboxError: {
          type: 'object',
          required: ['error', 'message'],
          properties: {
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        ApiError: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message', 'status', 'correlationId'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                status: { type: 'integer' },
                correlationId: { type: 'string' },
                details: { type: 'object', additionalProperties: true },
              },
            },
          },
        },
        SubmitDeliveryRequest: {
          type: 'object',
          description: 'Send exactly one of `evidenceIds` (uploaded evidence) or `evidence` (legacy inline payload).',
          required: ['expectedRevision', 'content'],
          properties: {
            expectedRevision: { type: 'integer', minimum: 1 },
            content: { type: 'string', minLength: 1 },
            evidence: { type: 'string', description: 'Legacy inline evidence payload.' },
            evidenceIds: {
              type: 'array',
              minItems: 1,
              maxItems: 20,
              uniqueItems: true,
              description: 'Ids of evidence the seller uploaded to this pact (PACT-075).',
              items: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' },
            },
            idempotencyKey: { type: 'string', minLength: 1, maxLength: 128 },
            declaredContentDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
            declaredEvidenceDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
          },
        },
        ApproveDeliveryRequest: {
          type: 'object',
          required: ['contentDigest'],
          properties: {
            contentDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
          },
        },
        OpenEscalationRequest: {
          type: 'object',
          properties: {
            remedy: { type: 'string', enum: ['refund', 'dispute'] },
          },
        },
        DeliveryRevision: {
          type: 'object',
          required: [
            'pactId',
            'revision',
            'seller',
            'contentDigest',
            'evidenceDigest',
            'idempotencyKey',
            'submittedAt',
          ],
          properties: {
            pactId: { type: 'string' },
            revision: { type: 'integer' },
            seller: { type: 'string' },
            contentDigest: { type: 'string' },
            evidenceDigest: { type: 'string' },
            previousRevision: { type: 'integer', nullable: true },
            previousContentDigest: { type: 'string', nullable: true },
            idempotencyKey: { type: 'string' },
            submittedAt: { type: 'integer' },
            evidence: {
              type: 'array',
              description: 'Uploaded evidence linked to this revision. Empty for legacy inline evidence.',
              items: { $ref: '#/components/schemas/DeliveryEvidenceRef' },
            },
          },
        },
        DeliveryEvidenceRef: {
          type: 'object',
          required: ['evidenceId', 'version', 'sha256', 'contentType', 'sizeBytes'],
          properties: {
            evidenceId: { type: 'string' },
            version: { type: 'integer', minimum: 1 },
            sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
            contentType: { type: 'string' },
            sizeBytes: { type: 'integer', minimum: 1 },
          },
        },
        DeliveryApprovalState: {
          type: 'object',
          required: ['status', 'latestRevision', 'approvedRevision'],
          properties: {
            status: {
              type: 'string',
              enum: ['no_delivery', 'awaiting_approval', 'approved', 'approval_stale'],
            },
            latestRevision: { type: 'integer', nullable: true },
            approvedRevision: { type: 'integer', nullable: true },
          },
        },
        DeliveryHistoryResponse: {
          type: 'object',
          required: ['correlationId', 'pactId', 'approvalState', 'revisions', 'approvals'],
          properties: {
            correlationId: { type: 'string' },
            pactId: { type: 'string' },
            approvalState: { $ref: '#/components/schemas/DeliveryApprovalState' },
            revisions: {
              type: 'array',
              items: { $ref: '#/components/schemas/DeliveryRevision' },
            },
            approvals: {
              type: 'array',
              items: { $ref: '#/components/schemas/DeliveryApproval' },
            },
          },
        },
        DeliverySubmissionResponse: {
          type: 'object',
          required: ['correlationId', 'duplicate', 'revision'],
          properties: {
            correlationId: { type: 'string' },
            duplicate: { type: 'boolean' },
            revision: { $ref: '#/components/schemas/DeliveryRevision' },
          },
        },
        DeliveryApproval: {
          type: 'object',
          required: ['pactId', 'revision', 'buyer', 'contentDigest', 'approvedAt'],
          properties: {
            pactId: { type: 'string' },
            revision: { type: 'integer' },
            buyer: { type: 'string' },
            contentDigest: { type: 'string' },
            approvedAt: { type: 'integer' },
          },
        },
        DeliveryApprovalResponse: {
          type: 'object',
          required: ['correlationId', 'duplicate', 'approval'],
          properties: {
            correlationId: { type: 'string' },
            duplicate: { type: 'boolean' },
            approval: { $ref: '#/components/schemas/DeliveryApproval' },
          },
        },
        DeadlineAssessment: {
          type: 'object',
          required: [
            'pactId',
            'eligibility',
            'dueAt',
            'graceSeconds',
            'escalationDeadlineAt',
            'overdueSeconds',
            'deliveryState',
            'remedies',
            'policyId',
            'policyVersion',
          ],
          properties: {
            pactId: { type: 'string' },
            eligibility: {
              type: 'string',
              enum: [
                'not_due',
                'eligible',
                'delivered',
                'not_funded',
                'settled',
                'frozen',
                'invalid_due_time',
              ],
            },
            dueAt: { type: 'integer' },
            graceSeconds: { type: 'integer' },
            escalationDeadlineAt: { type: 'integer' },
            overdueSeconds: { type: 'integer' },
            nextEvaluationAt: { type: 'integer', nullable: true },
            deliveryState: {
              type: 'string',
              enum: ['no_delivery', 'awaiting_approval', 'approval_stale', 'approved'],
            },
            remedies: { type: 'array', items: { type: 'string', enum: ['refund', 'dispute'] } },
            policyId: { type: 'string' },
            policyVersion: { type: 'integer' },
            escalation: { $ref: '#/components/schemas/Escalation', nullable: true },
          },
        },
        DeadlineAssessmentResponse: {
          type: 'object',
          required: ['correlationId', 'assessment'],
          properties: {
            correlationId: { type: 'string' },
            assessment: { $ref: '#/components/schemas/DeadlineAssessment' },
          },
        },
        Escalation: {
          type: 'object',
          required: [
            'pactId',
            'attempt',
            'buyer',
            'remedy',
            'dueAt',
            'escalatedAt',
            'deadlineAt',
            'policyId',
            'policyVersion',
            'reputationEffect',
            'status',
          ],
          properties: {
            pactId: { type: 'string' },
            attempt: { type: 'integer' },
            buyer: { type: 'string' },
            remedy: { type: 'string', enum: ['refund', 'dispute'] },
            dueAt: { type: 'integer' },
            escalatedAt: { type: 'integer' },
            deadlineAt: { type: 'integer' },
            policyId: { type: 'string' },
            policyVersion: { type: 'integer' },
            latestContentDigest: { type: 'string', nullable: true },
            latestRevision: { type: 'integer', nullable: true },
            reputationEffect: { type: 'string', enum: ['none'] },
            status: { type: 'string', enum: ['open', 'withdrawn'] },
            withdrawnAt: { type: 'integer', nullable: true },
          },
        },
        EscalationResponse: {
          type: 'object',
          required: ['correlationId', 'duplicate', 'escalation'],
          properties: {
            correlationId: { type: 'string' },
            duplicate: { type: 'boolean' },
            escalation: { $ref: '#/components/schemas/Escalation' },
          },
        },
        EscalationWithdrawResponse: {
          type: 'object',
          required: ['correlationId', 'escalation'],
          properties: {
            correlationId: { type: 'string' },
            escalation: { $ref: '#/components/schemas/Escalation' },
          },
        },
      },
    },
  };
}

/**
 * Creates Swagger UI HTML embedding the live OpenAPI JSON spec
 */
export function renderSwaggerHtml(specUrl = '/api-docs/json'): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Pactum Trust Layer — OpenAPI 3.0 Documentation</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.11.0/swagger-ui.css" />
  <link rel="icon" type="image/png" href="https://unpkg.com/swagger-ui-dist@5.11.0/favicon-32x32.png" sizes="32x32" />
  <style>
    html { box-sizing: border-box; overflow: -moz-scrollbars-vertical; overflow-y: scroll; }
    *, *:before, *:after { box-sizing: inherit; }
    body { margin: 0; background: #fafafa; font-family: sans-serif; }
    .topbar { display: none; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5.11.0/swagger-ui-bundle.js"></script>
  <script src="https://unpkg.com/swagger-ui-dist@5.11.0/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = function() {
      window.ui = SwaggerUIBundle({
        url: "${specUrl}",
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis,
          SwaggerUIStandalonePreset
        ],
        plugins: [
          SwaggerUIBundle.plugins.DownloadUrl
        ],
        layout: "StandaloneLayout"
      });
    };
  </script>
</body>
</html>`;
}

/**
 * Express router exposing Swagger UI and raw OpenAPI JSON
 */
export function createOpenApiRouter(): Router {
  const router = Router();
  const spec = buildOpenApiSpec();

  router.get('/json', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/json');
    res.json(spec);
  });

  router.get('/', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/html');
    res.send(renderSwaggerHtml('/api-docs/json'));
  });

  return router;
}
