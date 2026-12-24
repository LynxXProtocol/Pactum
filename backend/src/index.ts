import {
  createPublicReceiptsRouter,
  PostgresReceiptLinkStore,
} from './routes/pacts/publicReceipts';
import { createPaymentReceiptsRouter } from './routes/pacts/paymentReceipts';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import commitmentsRouter, { createCommitmentsRouter } from './routes/commitments';
import exportRouter from './routes/export';
import { createProfileAccessRouter } from './routes/pacts/profileAccess';
import { createReputationRouter } from './routes/reputation';
import { createAuthRouter } from './routes/auth';
import {
  PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS,
  createIndexerPactInboxAsOfProvider,
  createPactsRouter,
  createDisputeCasesRouter,
  PostgresPactStore,
} from './routes/pacts';
import { PostgresIndexerStore } from './indexer/store';
import { createNotificationPreferencesRouter } from './routes/notifications';
import { AuthService, PostgresAuthStore } from './auth';
import analyticsRoutes from './routes/analytics';
import heReputationRouter from './routes/he_reputation';
import { createProofsRouter } from './routes/proofs';
import { createAttestorRouter } from './routes/attestor';
import { PostgresAttestorRepository } from './attestor/repository';
import { AttestorCache } from './attestor/cache';
import { RelayerService } from './relayer/relayerService';
import pool from './db/timescale';
import { PostgresReputationRepository } from './reputation/repository';
import {
  CacheInvalidatingPaidHistoryProjectorStore,
  PaidHistoryCache,
  PaidHistoryCorrectionService,
  PaidHistoryFreshnessResolver,
  PaidHistoryReadModel,
  PostgresIndexerWatermark,
  PostgresPaidHistoryCorrectionStore,
  PostgresPaidHistoryProjectorStore,
} from './reputation/paid-history';
import { createRedisClientFromEnv, ReputationCache } from './cache/reputationCache';
import { checkReadiness, toReadinessResponse, ReadinessOptions } from './health/readiness';
import { createOpenApiRouter } from './openapi/openapi';
import { errorHandler } from './middleware/errorHandler';
import { redactReceiptPath } from './middleware/receiptPath';
import { requestLogger } from './middleware/requestLogger';
import { correlationIdMiddleware } from './middleware/correlationId';
import { createSupportRouter } from './payments/supportRoutes';
import { SupportLookupService } from './payments/supportLookup';
import { createProtectedActionsRouter } from './payments/protectedActionsRoutes';
import { requireAuth } from './auth/middleware';
import feeSponsorshipRouter from './routes/sponsorship';
import { createRateLimitStore } from './payments/rateLimit';
import { logger } from './logger/logger';
import { InMemoryPactStore, InMemoryPolicyStore, PaymentPactService } from './payments/service';
import { PostgresDeliveryRevisionStore } from './payments/deliveryStore';
import { PostgresEvidenceMetadataReader } from './payments/evidenceReferences';
import { createPaymentsRouter } from './routes/payments';
import client from 'prom-client';
import { startTtlMonitorCron, createTtlRpcClient } from './indexer/cron';
import { SorobanClient } from './soroban/client';
import { rpc as SorobanRpc } from '@stellar/stellar-sdk';
import { standardLimiter, strictLimiter } from './middleware/rateLimiter';
import {
  createSponsorshipBudgetFromEnv,
  SponsorshipConfigurationError,
} from './sponsorship/sponsorshipBudget';

import { WebSocketService } from './ws/WebSocketService';
import {
  hasNetworkConfiguration,
  loadNetworkManifest,
  formatManifestError,
  formatRedactedManifest,
  type NetworkManifest,
} from './config/networks';

dotenv.config();

// ── Validated environment manifest (PACT-018 / issue #400) ──────────────────
// Validate chain/network/service identifiers before any route or RPC client is
// created. Wrong-network or partial Soroban settings fail closed. Deployments
// that set no Soroban settings at all keep the legacy degraded startup (TTL
// monitor skipped) unless REQUIRE_NETWORK_MANIFEST is set.
let networkManifest: NetworkManifest | undefined;
if (
  hasNetworkConfiguration(process.env) ||
  process.env.REQUIRE_NETWORK_MANIFEST === 'true' ||
  process.env.REQUIRE_NETWORK_MANIFEST === '1'
) {
  try {
    networkManifest = loadNetworkManifest({ env: process.env });
    logger.info('Loaded validated environment manifest', {
      manifest: formatRedactedManifest(networkManifest, process.env),
    });
  } catch (error) {
    console.error('[config] Environment manifest validation failed; refusing to start.');
    console.error(formatManifestError(error));
    process.exit(1);
  }
} else {
  logger.warn(
    'No Soroban network configuration found; starting without a validated environment manifest',
  );
}

const app = express();
// Correlation IDs are attached before any middleware that can short-circuit a
// request (rate limiting, security headers) so every response carries one.
app.use(correlationIdMiddleware);
const port = process.env.PORT || 3000;
const metricsPort = process.env.METRICS_PORT || 9090;

// PACT-386: pilot fee-sponsorship budget guard (opt-in). When enforcement is
// enabled, misconfiguration fails closed at startup (no unlimited sponsorship).
let sponsorshipBudget;
try {
  sponsorshipBudget = createSponsorshipBudgetFromEnv(process.env);
} catch (error) {
  if (error instanceof SponsorshipConfigurationError) {
    console.error(`[SponsorshipBudget] ${error.message}`);
    process.exit(1);
  }
  throw error;
}

// Prometheus metrics setup
const register = new client.Registry();

// HTTP request latency histogram
const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

// Active WebSocket connections gauge (placeholder for future WebSocket implementation)
const activeWebSocketConnections = new client.Gauge({
  name: 'websocket_active_connections',
  help: 'Number of active WebSocket connections',
  registers: [register],
});

// Collect default metrics (CPU, memory, etc.)
client.collectDefaultMetrics({ register });

// ---------------------------------------------------------------------------
// Correlation ID (PACT-021)
// Attaches X-Correlation-Id and binds AsyncLocalStorage context for every request.
// ---------------------------------------------------------------------------
app.use(correlationIdMiddleware);

// ---------------------------------------------------------------------------
// Security headers (helmet-equivalent)
// Sets HSTS, X-Content-Type-Options, X-Frame-Options, and related headers on
// every response to harden the API against common web vulnerabilities.
// ---------------------------------------------------------------------------
app.use((req: Request, res: Response, next: NextFunction): void => {
  // Strict-Transport-Security: enforce HTTPS for 1 year, include subdomains
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // Prevent MIME-type sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Disallow framing of this page (clickjacking protection)
  res.setHeader('X-Frame-Options', 'DENY');
  // Disable legacy X-XSS-Protection header (modern browsers ignore it; setting
  // to 0 prevents a known IE vulnerability)
  res.setHeader('X-XSS-Protection', '0');
  // Restrict what can be loaded by the page
  if (req.path.startsWith('/api-docs')) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self' https: 'unsafe-inline'; script-src 'self' https: 'unsafe-inline'; style-src 'self' https: 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'none'",
    );
  } else {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  }
  // Hide the server implementation detail
  res.removeHeader('X-Powered-By');
  // Control referrer information leakage
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Prevent browsers from requesting permission-gated features
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');

  next();
});

// ---------------------------------------------------------------------------
// Rate limiting
// POST / PUT / PATCH / DELETE requests use the strict limiter (10 req/min).
// All other requests (GET, HEAD, OPTIONS) use the standard limiter (100 req/min).
// ---------------------------------------------------------------------------
app.use((req: Request, res: Response, next: NextFunction): void => {
  const writeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  if (writeMethods.has(req.method)) {
    strictLimiter(req, res, next);
  } else {
    standardLimiter(req, res, next);
  }
});

app.use(cors());
app.use(express.json());
app.use(requestLogger);

// Middleware to track HTTP request duration
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = (Date.now() - start) / 1000;
    httpRequestDuration
      .labels(req.method, redactReceiptPath(req.path), res.statusCode.toString())
      .observe(duration);
  });
  next();
});

// Health check route
app.get('/health', (req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',

    timestamp: new Date().toISOString(),
  });
});

const sharedAuthService = new AuthService({
  store: new PostgresAuthStore(pool),
});
const sharedPactStore = new PostgresPactStore(pool);

// Mount the routers
app.use('/auth', createAuthRouter(sharedAuthService));
app.use('/api/auth', createAuthRouter(sharedAuthService));

const disputeCasesRouter = createDisputeCasesRouter(sharedAuthService);
app.use('/pacts/dispute-cases', disputeCasesRouter);
app.use('/api/pacts/dispute-cases', disputeCasesRouter);

const pactsRouter = createPactsRouter(sharedPactStore, sharedAuthService, {
  inboxAsOfProvider: createIndexerPactInboxAsOfProvider(new PostgresIndexerStore(pool)),
  inboxFreshnessMaxAgeSeconds: Number(
    process.env.PACT_INBOX_FRESHNESS_MAX_AGE_SECONDS ??
      PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS,
  ),
});
app.use('/pacts', pactsRouter);
app.use('/api/pacts', pactsRouter);
const notificationPreferencesRouter = createNotificationPreferencesRouter(sharedAuthService);
app.use('/notifications', notificationPreferencesRouter);
app.use('/api/notifications', notificationPreferencesRouter);

app.use('/commitments', createCommitmentsRouter(sharedAuthService));
// Export endpoint: GET /commitments/export/:address?format=csv|pdf  (Issue #209)
// Mounted before the commitmentsRouter so Express resolves /commitments/export/:address
// ahead of the /:id catch-all in commitmentsRouter.
app.use('/commitments/export', exportRouter);
app.use('/pacts/profile', requireAuth(sharedAuthService), createProfileAccessRouter());
const redis = createRedisClientFromEnv();
redis.on('error', (error) => console.error('Redis connection error', error));
const reputationCache = new ReputationCache(redis, new PostgresReputationRepository(pool), {
  ttlSeconds: Number(process.env.REPUTATION_CACHE_TTL_SECONDS ?? 300),
});
// Distributed rate-limit store (PACT-083). Uses Redis when available and
// degrades to process-local limits with explicit degraded headers when not.
const actionRateLimitStore = createRateLimitStore(redis);

// ── Paid-history read model: versioned cache + freshness (PACT-126 / #458) ──
// The cache key embeds the policy version, every projected final fact deletes the
// subject's entry, and reads carry an explicit fresh/stale envelope derived from
// the deterministic indexer watermark. The correction service backs the reputation
// router, the public-receipts router, and the read model so every paid-history
// consumer reconciles the same versioned cache.
const paidHistoryCache = new PaidHistoryCache(redis, {
  ttlSeconds: Number(process.env.PAID_HISTORY_CACHE_TTL_SECONDS ?? 60),
});
const paidHistoryProjectorStore = new CacheInvalidatingPaidHistoryProjectorStore(
  new PostgresPaidHistoryProjectorStore(pool),
  paidHistoryCache,
);
const paidHistoryCorrectionService = new PaidHistoryCorrectionService({
  projectorStore: paidHistoryProjectorStore,
  correctionStore: new PostgresPaidHistoryCorrectionStore(pool),
});
const paidHistoryReadModel = new PaidHistoryReadModel(
  paidHistoryCache,
  paidHistoryCorrectionService,
  new PaidHistoryFreshnessResolver(new PostgresIndexerWatermark(pool)),
);

const publicReceiptsRouter = createPublicReceiptsRouter(
  sharedAuthService,
  new PostgresReceiptLinkStore(pool),
  paidHistoryCorrectionService,
);
app.use('/pacts/public-receipts', publicReceiptsRouter);
app.use('/api/pacts/public-receipts', publicReceiptsRouter);

// Versioned payment receipts (PACT-082 / #433). Settlement snapshots are
// injected: this tree has no settlement persistence yet, so the source is
// wired here rather than derived. Unsettled pacts answer 409.
const paymentSettlementSource = {
  loadSettlement: async (_pactId: string) => null,
};
const paymentReceiptsRouter = createPaymentReceiptsRouter(
  sharedAuthService,
  sharedPactStore,
  paymentSettlementSource,
);
app.use('/pacts', paymentReceiptsRouter);
app.use('/api/pacts', paymentReceiptsRouter);

// ── Readiness probe (PACT-024) ─────────────────────────────────────────────
// `/health` stays a liveness probe (the process is up). `/ready` is the
// readiness probe Compose gates dependent services on: it fails closed (HTTP
// 503) when a configured dependency is unreachable, so a failed Redis
// initialization is never reported as a successful readiness state.
//
// Interface assumptions: Redis is only *required* when it is configured
// (`REDIS_CLUSTER_NODES` or `REDIS_URL`); an unconfigured deployment serves
// every request from TimescaleDB (see `backend/.env.example`), so the check is
// reported `skipped` rather than `down`. PostgreSQL/TimescaleDB is always
// required.
const redisConfigured = Boolean(process.env.REDIS_CLUSTER_NODES || process.env.REDIS_URL);
const readinessDeps: ReadinessOptions = {
  redis: redisConfigured
    ? async () => {
        const reply = await redis.ping();
        if (reply !== 'PONG') throw new Error('unexpected redis ping reply');
      }
    : undefined,
  postgres: async () => {
    await pool.query('SELECT 1');
  },
  timeoutMs: Number(process.env.READINESS_TIMEOUT_MS ?? 2000),
};

app.get('/ready', async (_req: Request, res: Response) => {
  const { statusCode, body } = toReadinessResponse(await checkReadiness(readinessDeps));
  res.status(statusCode).json(body);
});

// Homomorphic encryption layer — Issue #190
app.use('/reputation', heReputationRouter);
app.use('/api/reputation', heReputationRouter);

// ── Soroban client (shared by reputation router + TTL monitor) ─────────────
// Built once from env so both the trust-score API endpoint and the TTL monitor
// cron use the same keypair and network configuration.
const sorobanRpcUrl = networkManifest?.rpcUrl ?? process.env.SOROBAN_RPC_URL;
const sorobanContractId = networkManifest?.contractId ?? process.env.SOROBAN_CONTRACT_ID;
const sorobanPrivateKey = process.env.ORACLE_PRIVATE_KEY;
const sorobanNetworkPassphrase =
  networkManifest?.networkPassphrase ?? process.env.SOROBAN_NETWORK_PASSPHRASE;

let sharedSorobanClient: SorobanClient | undefined;
if (sorobanRpcUrl && sorobanContractId && sorobanPrivateKey && sorobanNetworkPassphrase) {
  sharedSorobanClient = new SorobanClient({
    rpcUrl: sorobanRpcUrl,
    contractId: sorobanContractId,
    networkPassphrase: sorobanNetworkPassphrase,
    privateKey: sorobanPrivateKey,
    sponsorshipBudget,
    estimatedFeeStroopsPerTx: Number(process.env.SPONSORSHIP_ESTIMATED_FEE_STROOPS ?? 250000),
  });
}

// Pass the optional SorobanClient so the /trust-score endpoint can query
// the live chain.  The router degrades gracefully when it is undefined.
const reputationRouterInstance = createReputationRouter(reputationCache, sharedSorobanClient, {
  authService: sharedAuthService,
  projectorStore: paidHistoryProjectorStore,
  correctionService: paidHistoryCorrectionService,
  paidHistoryReadModel: paidHistoryReadModel,
});
app.use('/reputation', reputationRouterInstance);
// Also mounted here because that is where the placeholder handler used to live.
app.use('/api/reputation', reputationRouterInstance);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/sponsorship', requireAuth(sharedAuthService), feeSponsorshipRouter);
app.use('/api-docs', createOpenApiRouter());

const relayerService = new RelayerService({
  rpcUrl: networkManifest?.rpcUrl ?? process.env.SOROBAN_RPC_URL,
  contractId:
    networkManifest?.contractId ||
    process.env.REGISTRY_CONTRACT_ID ||
    'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  networkPassphrase:
    networkManifest?.networkPassphrase ||
    process.env.STELLAR_NETWORK_PASSPHRASE ||
    'Test SDF Network ; September 2015',
  maxBatchSize: Number(process.env.RELAYER_MAX_BATCH_SIZE) || 32,
  batchTtlMs: Number(process.env.RELAYER_BATCH_TTL_MS) || 10_000,
  persistPath: process.env.RELAYER_BATCH_QUEUE_PATH,
  autoStart: process.env.RELAYER_AUTO_START === 'on' || process.env.RELAYER_AUTO_START === '1',
});
const proofsRouter = createProofsRouter(relayerService);
app.use('/proofs', proofsRouter);
app.use('/api/proofs', proofsRouter);
app.use('/api/v1/proofs', proofsRouter);

// ── Correlation-aware support lookup (PACT-027 / #374) ───────────────────────
// Public lookup returns a safe status view only. Diagnostics require the
// operator token and fail closed when it is not configured.
const supportLookupService = new SupportLookupService({
  onEvent: (event) => logger.info('Support reference event', { ...event }),
});
app.use(
  '/api/v1/support',
  createSupportRouter(supportLookupService, {
    token: process.env.SUPPORT_OPERATOR_TOKEN,
  }),
);

// -- Action-specific distributed rate limits (PACT-083) -----------------------
// Protects invitations, uploads, and sponsorship actions from abuse. Each action
// is limited by validated actor identity AND network source. Redis backs the
// counters when available; on Redis/cache failure the limiter degrades to a
// process-local limit and marks responses with X-RateLimit-Degraded: local.
app.use(
  '/api/v1/actions',
  requireAuth(sharedAuthService),
  createProtectedActionsRouter({ store: actionRateLimitStore }),
);

// ── Attestor reputation & discovery engine (Issue #63) ─────────────────────
const attestorRepository = new PostgresAttestorRepository(pool);
const attestorCache = new AttestorCache(redis, attestorRepository, {
  reliabilityTtlSeconds: Number(process.env.ATTESTOR_RELIABILITY_TTL_SECONDS ?? 300),
  discoveryTtlSeconds: Number(process.env.ATTESTOR_DISCOVERY_TTL_SECONDS ?? 10),
});
app.use('/', createAttestorRouter(attestorCache, attestorRepository));

// ── Payment Pacts boundary (PACT-021 / PACT-089 / PACT-079) ────────────────
// Delivery revisions, their evidence links and approvals are durable
// (migration 014). Funded pact snapshots and accepted policies still come from
// the in-memory readers until the payment schema (PACT-069/PACT-031) lands.
const paymentPactService = new PaymentPactService({
  pacts: new InMemoryPactStore(),
  policies: new InMemoryPolicyStore(),
  deliveries: new PostgresDeliveryRevisionStore(pool),
  evidence: new PostgresEvidenceMetadataReader(pool),
});
app.use('/api/v1/pacts', createPaymentsRouter(paymentPactService, { auth: sharedAuthService }));

// Metrics endpoint for Prometheus scraping
app.get('/metrics', async (req: Request, res: Response) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

// Centralized error handler — maps domain/validation/unexpected errors to
// unified API error envelopes with X-Correlation-Id and zero secret leakage.
app.use(errorHandler);

if (process.env.INDEXER_ENABLED !== 'off') {
  // NOTE: Legacy startSnapshotCron() removed — reputation snapshots are now
  // handled natively by TimescaleDB Continuous Aggregate refresh policies
  // (see migration 010_continuous_aggregates.sql).

  // ── Soroban State Archival / TTL Monitor (Issue #58) ──────────────────
  // Proactively bumps the TTL of high-value reputation entries before they
  // reach the Soroban archive threshold, so dormant-address lookups never
  // encounter an archived-entry host rejection.
  if (sharedSorobanClient && sorobanRpcUrl) {
    const rpcServer = new SorobanRpc.Server(sorobanRpcUrl, { allowHttp: true });
    const ttlRpcClient = createTtlRpcClient(rpcServer);
    startTtlMonitorCron(ttlRpcClient, sharedSorobanClient);
  } else {
    console.warn(
      '[TTL Monitor] Skipping TTL monitor cron: SOROBAN_RPC_URL, SOROBAN_CONTRACT_ID, ' +
        'ORACLE_PRIVATE_KEY, or SOROBAN_NETWORK_PASSPHRASE is not set.',
    );
  }
}

let server: ReturnType<typeof app.listen>;
let wsService: WebSocketService | undefined;

async function init() {
  server = app.listen(port, () => {
    logger.info(`Server running on port ${port}`, {
      port,
      metricsPort,
      readyPath: '/ready',
      redis: redisConfigured ? 'required' : 'optional',
    });
    wsService = new WebSocketService(server);
  });
}

init();

export const stop = async () => {
  await relayerService.shutdown();
  wsService?.close();
  server?.close();
};
export default app;
