import { z } from 'zod';

export const commitmentSchema = z.object({
  issuer: z.string().regex(/^G[A-Z2-7]{55}$/, 'issuer must be a valid Stellar public key (G...)'),
  counterparty: z
    .string()
    .regex(/^G[A-Z2-7]{55}$/, 'counterparty must be a valid Stellar public key (G...)'),
  terms_hash: z.string(),
  due_at: z.number().int().positive(),
});

export type CommitmentInput = z.infer<typeof commitmentSchema>;

// ── Versioned pact contract v1 (PACT-009) ───────────────────────────────────
// Additive only: `commitmentSchema` above stays the legacy numeric wire shape.
// New consumers use the `pact-009.v1` DTO where IDs, timestamps and amounts are
// canonical decimal strings so u64/i128 values never lose precision in JSON.
// Keep these definitions in sync with packages/domain/src/dto.ts.

export const PACT_CONTRACT_VERSION = 'pact-009.v1' as const;

const U64_MAX = (1n << 64n) - 1n;
const I128_MAX = (1n << 127n) - 1n;

const pactIdRegex = /^(?:0|[1-9][0-9]{0,19}|[a-z][a-z0-9_:-]{0,63})$/;
const unsignedDecimalRegex = /^(?:0|[1-9][0-9]*)$/;

const isUintWithin = (value: string, max: bigint): boolean =>
  unsignedDecimalRegex.test(value) && BigInt(value) <= max;

export const pactIdSchema = z
  .string()
  .regex(pactIdRegex, 'id must be a canonical string identifier')
  .refine(
    (value) => !/^[0-9]+$/.test(value) || isUintWithin(value, U64_MAX),
    'numeric id must be within u64 range',
  );

export const pactUnixSecondsSchema = z
  .string()
  .regex(unsignedDecimalRegex, 'must be a canonical unsigned decimal string')
  .refine((value) => isUintWithin(value, U64_MAX), 'must be within u64 range');

export const pactAmountMinorSchema = z
  .string()
  .regex(unsignedDecimalRegex, 'amount must be a canonical unsigned decimal string')
  .refine((value) => isUintWithin(value, I128_MAX), 'amount must be within i128 range');

export const pactLifecycleStateSchema = z.enum([
  'pending',
  'active',
  'fulfilled',
  'late',
  'breached',
  'disputed',
  'refunded',
  'cancelled',
]);

export const pactOutcomeSchema = z.enum(['fulfilled', 'late', 'breached']);
export const pactPaymentLifecycleV1Schema = z.object({
  version: z.literal('pact-015.v1'),
  state: z
    .enum([
      'draft',
      'awaiting_funding',
      'funding_pending',
      'funded',
      'released',
      'refunded',
      'cancelled',
    ])
    .nullable(),
});

export const pactDtoV1Schema = z.object({
  contract_version: z.literal(PACT_CONTRACT_VERSION),
  id: pactIdSchema,
  issuer: z.string().regex(/^G[A-Z2-7]{55}$/, 'issuer must be a valid Stellar public key (G...)'),
  counterparty: z
    .string()
    .regex(/^G[A-Z2-7]{55}$/, 'counterparty must be a valid Stellar public key (G...)'),
  terms_hash: z.string(),
  due_at: pactUnixSecondsSchema,
  status: pactLifecycleStateSchema,
  outcome: pactOutcomeSchema.nullable(),
  created_at: pactUnixSecondsSchema.nullable(),
  attested_at: pactUnixSecondsSchema.nullable(),
  encrypted: z.boolean(),
  amount_minor: pactAmountMinorSchema.nullable(),
  asset: z.string().min(1).nullable(),
  payment_lifecycle: pactPaymentLifecycleV1Schema.optional(),
});

export type PactDtoV1 = z.infer<typeof pactDtoV1Schema>;

export const pactCursorPageV1Schema = z
  .object({
    contract_version: z.literal(PACT_CONTRACT_VERSION),
    api_version: z.literal('v1'),
    items: z.array(pactDtoV1Schema),
    next_cursor: z.string().nullable(),
    limit: z.number().int().min(1).max(100),
    has_more: z.boolean(),
    filter: z.record(z.string(), z.string()),
  })
  .superRefine((value, ctx) => {
    if (value.has_more && value.next_cursor === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['next_cursor'],
        message: 'next_cursor is required when has_more is true',
      });
    }
    if (!value.has_more && value.next_cursor !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['next_cursor'],
        message: 'next_cursor must be null when has_more is false',
      });
    }
  });

export type PactCursorPageV1 = z.infer<typeof pactCursorPageV1Schema>;
