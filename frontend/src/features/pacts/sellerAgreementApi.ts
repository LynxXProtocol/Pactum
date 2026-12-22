/**
 * Authenticated HTTP transport (against PACT-071 / PACT-078 `/api/pacts` endpoints)
 * and deterministic in-memory fixture transport for tests & offline walkthroughs (#502 / PACT-094).
 */
import {
  SellerAgreementApiError,
  type IssuedShareInvitation,
  type PactTermsDto,
  type SellerAgreementTransport,
  type SellerAuthContext,
  type SellerInvitationSummary,
  type SellerPactRecord,
  type SellerPactVersionRecord,
  type SellerVersionComparison,
} from './sellerAgreementTypes';
import {
  computeClientTermsHash,
  normalizeStellarInput,
  PACT_TERMS_HASH_VERSION,
} from './sellerAgreementValidation';

export interface HttpSellerAgreementTransportOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

function defaultBaseUrl(): string {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  return env?.VITE_API_URL ?? 'http://localhost:3000';
}

function mapHttpError(
  status: number,
  body: { error?: string; code?: string; message?: string } | null,
): SellerAgreementApiError {
  const serverCode = (body?.error ?? body?.code ?? '').toUpperCase();
  const safeFallback = body?.message && typeof body.message === 'string'
    ? body.message
    : 'The request could not be completed.';

  if (serverCode === 'STALE_VERSION') {
    return new SellerAgreementApiError(
      'STALE_VERSION',
      'Draft was updated elsewhere. Refresh to review the latest version before saving.',
      { status, retryable: true },
    );
  }
  if (serverCode === 'PACT_FROZEN') {
    return new SellerAgreementApiError(
      'PACT_FROZEN',
      'This agreement has already been accepted or frozen and can no longer be edited.',
      { status, retryable: false },
    );
  }
  if (serverCode === 'INVITATION_ALREADY_ACCEPTED') {
    return new SellerAgreementApiError(
      'INVITATION_ALREADY_ACCEPTED',
      'This share link was already accepted by a buyer and cannot be revoked.',
      { status, retryable: false },
    );
  }
  if (serverCode === 'PARTIES_CHANGED') {
    return new SellerAgreementApiError(
      'PARTIES_CHANGED',
      'Agreement parties changed after this invitation was issued. Issue a fresh share link.',
      { status, retryable: false },
    );
  }
  if (status === 401 || serverCode === 'UNAUTHORIZED') {
    return new SellerAgreementApiError(
      'AUTH_REQUIRED',
      'Sign in with your seller wallet to authorize this action.',
      { status, retryable: false },
    );
  }
  if (status === 403 || serverCode === 'FORBIDDEN' || serverCode === 'SELLER_ONLY') {
    return new SellerAgreementApiError(
      'FORBIDDEN',
      'Only the seller wallet on this agreement can manage drafts and share links.',
      { status, retryable: false },
    );
  }
  if (status === 404 || serverCode === 'PACT_NOT_FOUND' || serverCode === 'INVITATION_NOT_FOUND') {
    return new SellerAgreementApiError(
      'NOT_FOUND',
      'The requested agreement draft or invitation could not be found.',
      { status, retryable: false },
    );
  }
  if (status === 429) {
    return new SellerAgreementApiError(
      'RATE_LIMITED',
      'Too many requests. Wait a moment and retry.',
      { status, retryable: true },
    );
  }
  if (status === 400 || status === 422) {
    return new SellerAgreementApiError('VALIDATION', safeFallback, { status, retryable: false });
  }
  if (status >= 500) {
    return new SellerAgreementApiError(
      'UNAVAILABLE',
      'Agreement service is temporarily unavailable. Nothing was changed; retry is safe.',
      { status, retryable: true },
    );
  }
  return new SellerAgreementApiError('REQUEST_REJECTED', safeFallback, {
    status,
    retryable: status === 408 || status === 409,
  });
}

async function parseErrorBody(
  response: Response,
): Promise<{ error?: string; code?: string; message?: string } | null> {
  try {
    const json = (await response.json()) as unknown;
    if (json && typeof json === 'object') {
      return json as { error?: string; code?: string; message?: string };
    }
    return null;
  } catch {
    return null;
  }
}

export function createHttpSellerAgreementTransport(
  options: HttpSellerAgreementTransportOptions = {},
): SellerAgreementTransport {
  const baseUrl = (options.baseUrl ?? defaultBaseUrl()).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  async function requestJson<T>(
    path: string,
    auth: SellerAuthContext,
    init: RequestInit = {},
  ): Promise<T> {
    if (!auth.address) {
      throw new SellerAgreementApiError(
        'WALLET_REQUIRED',
        'Connect your seller wallet before sending requests.',
      );
    }
    if (!auth.authToken) {
      throw new SellerAgreementApiError(
        'AUTH_REQUIRED',
        'Authenticate your wallet session before creating or sharing agreements.',
      );
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${auth.authToken}`,
    };
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/api/pacts${path}`, {
        ...init,
        headers,
      });
    } catch {
      throw new SellerAgreementApiError(
        'UNAVAILABLE',
        'Network request failed. Check your connection and retry.',
        { retryable: true },
      );
    }

    if (!response.ok) {
      const errorBody = await parseErrorBody(response);
      throw mapHttpError(response.status, errorBody);
    }

    return (await response.json()) as T;
  }

  return {
    createDraft(input, auth, signal) {
      return requestJson<SellerPactRecord>('', auth, {
        method: 'POST',
        body: JSON.stringify(input),
        signal,
      });
    },
    getPact(pactId, auth, signal) {
      return requestJson<SellerPactRecord>(`/${encodeURIComponent(pactId)}`, auth, {
        method: 'GET',
        signal,
      });
    },
    updateDraft(input, auth, signal) {
      return requestJson<SellerPactRecord>(`/${encodeURIComponent(input.pactId)}`, auth, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: input.expectedVersion,
          terms: input.terms,
        }),
        signal,
      });
    },
    updateResolver(input, auth, signal) {
      return requestJson<SellerPactRecord>(`/${encodeURIComponent(input.pactId)}/roles`, auth, {
        method: 'POST',
        body: JSON.stringify({
          targetRole: 'resolver',
          newAddress: input.newAddress,
        }),
        signal,
      });
    },
    async listVersions(pactId, auth, signal) {
      const result = await requestJson<{ versions: SellerPactVersionRecord[] }>(
        `/${encodeURIComponent(pactId)}/versions`,
        auth,
        { method: 'GET', signal },
      );
      return result.versions;
    },
    compareVersions(input, auth, signal) {
      const params = new URLSearchParams({
        from: String(input.fromVersion),
        to: String(input.toVersion),
      });
      return requestJson<SellerVersionComparison>(
        `/${encodeURIComponent(input.pactId)}/versions/compare?${params.toString()}`,
        auth,
        { method: 'GET', signal },
      );
    },
    createInvitation(input, auth, signal) {
      return requestJson<IssuedShareInvitation>(
        `/${encodeURIComponent(input.pactId)}/invitations`,
        auth,
        {
          method: 'POST',
          body: JSON.stringify({
            expiresInSeconds: input.expiresInSeconds,
            intendedBuyer: input.intendedBuyer,
          }),
          signal,
        },
      );
    },
    async listInvitations(pactId, auth, signal) {
      const result = await requestJson<{ invitations: SellerInvitationSummary[] }>(
        `/${encodeURIComponent(pactId)}/invitations`,
        auth,
        { method: 'GET', signal },
      );
      return result.invitations;
    },
    revokeInvitation(input, auth, signal) {
      return requestJson<SellerInvitationSummary>(
        `/${encodeURIComponent(input.pactId)}/invitations/${encodeURIComponent(input.invitationId)}`,
        auth,
        { method: 'DELETE', signal },
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Deterministic Fixture Transport (for unit tests & offline responsive walkthroughs)
// ---------------------------------------------------------------------------

export interface FixtureSellerTransportOptions {
  readonly now?: () => number;
  readonly delayMs?: number;
  /** Optional queued error codes returned once per operation in order. */
  readonly failNextWith?: SellerAgreementApiError[];
  readonly seedPact?: SellerPactRecord;
  readonly seedInvitations?: SellerInvitationSummary[];
}

export interface FixtureSellerTransportHandle {
  readonly transport: SellerAgreementTransport;
  /** Simulates an external version bump (triggers STALE_VERSION on next save without refresh). */
  simulateExternalDraftBump(updatedTitle?: string): Promise<void>;
  /** Simulates buyer accepting a draft/invitation (triggers PACT_FROZEN & INVITATION_ALREADY_ACCEPTED). */
  simulateBuyerAccepted(buyerAddress: string, invitationId?: string): void;
  /** Enqueues a one-shot API error for deterministic failure & retry testing. */
  enqueueError(error: SellerAgreementApiError): void;
}

export function createFixtureSellerAgreementTransport(
  options: FixtureSellerTransportOptions = {},
): FixtureSellerTransportHandle {
  const now = options.now ?? (() => Date.parse('2026-12-21T12:00:00.000Z'));
  const delayMs = options.delayMs ?? 0;
  const queuedErrors: SellerAgreementApiError[] = [...(options.failNextWith ?? [])];
  const pacts = new Map<string, SellerPactRecord>();
  const versions = new Map<string, SellerPactVersionRecord[]>();
  const invitations = new Map<string, SellerInvitationSummary[]>();
  let seq = 1;

  if (options.seedPact) {
    const seed = structuredClone(options.seedPact);
    pacts.set(seed.id, seed);
    versions.set(seed.id, [
      {
        pactId: seed.id,
        version: seed.currentVersion,
        terms: structuredClone(seed.terms),
        termsHash: seed.termsHash,
        termsHashVersion: seed.termsHashVersion ?? PACT_TERMS_HASH_VERSION,
        parties: { seller: seed.seller, buyer: seed.buyer, resolver: seed.resolver },
        createdBy: seed.seller,
        createdAt: seed.createdAt,
        frozen: seed.status !== 'draft',
      },
    ]);
    invitations.set(seed.id, structuredClone(options.seedInvitations ?? []));
  }

  async function pause(): Promise<void> {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  function consumeQueuedError(): void {
    const next = queuedErrors.shift();
    if (next) throw next;
  }

  function assertAuthorized(pact: SellerPactRecord, auth: SellerAuthContext): void {
    if (!auth.address) {
      throw new SellerAgreementApiError('WALLET_REQUIRED', 'Connect your seller wallet first.');
    }
    if (normalizeStellarInput(auth.address) !== normalizeStellarInput(pact.seller)) {
      throw new SellerAgreementApiError(
        'FORBIDDEN',
        'Only the pact seller can update drafts or share links.',
        { status: 403 },
      );
    }
  }

  const transport: SellerAgreementTransport = {
    async createDraft(input, auth) {
      await pause();
      consumeQueuedError();
      if (!auth.address) {
        throw new SellerAgreementApiError('WALLET_REQUIRED', 'Connect your seller wallet first.');
      }
      const seller = normalizeStellarInput(auth.address);
      const resolver = input.resolver ? normalizeStellarInput(input.resolver) : null;
      if (resolver && resolver === seller) {
        throw new SellerAgreementApiError('VALIDATION', 'Seller cannot be the resolver.', {
          status: 400,
        });
      }
      const id = `pact-fixture-${seq++}`;
      const ts = new Date(now()).toISOString();
      const termsHash = await computeClientTermsHash(input.terms);
      const pact: SellerPactRecord = {
        id,
        seller,
        buyer: null,
        resolver,
        status: 'draft',
        currentVersion: 1,
        acceptedVersion: null,
        termsHash,
        termsHashVersion: PACT_TERMS_HASH_VERSION,
        terms: structuredClone(input.terms),
        createdAt: ts,
        updatedAt: ts,
        acceptedAt: null,
      };
      pacts.set(id, pact);
      versions.set(id, [
        {
          pactId: id,
          version: 1,
          terms: structuredClone(input.terms),
          termsHash,
          termsHashVersion: PACT_TERMS_HASH_VERSION,
          parties: { seller, buyer: null, resolver },
          createdBy: seller,
          createdAt: ts,
          frozen: false,
        },
      ]);
      invitations.set(id, []);
      return structuredClone(pact);
    },

    async getPact(pactId, auth) {
      await pause();
      consumeQueuedError();
      const pact = pacts.get(pactId);
      if (!pact) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Pact not found.', { status: 404 });
      }
      assertAuthorized(pact, auth);
      return structuredClone(pact);
    },

    async updateDraft(input, auth) {
      await pause();
      consumeQueuedError();
      const pact = pacts.get(input.pactId);
      if (!pact) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Pact not found.', { status: 404 });
      }
      assertAuthorized(pact, auth);
      if (pact.status !== 'draft') {
        throw new SellerAgreementApiError(
          'PACT_FROZEN',
          'Accepted or frozen pacts cannot be edited.',
          { status: 409 },
        );
      }
      if (pact.currentVersion !== input.expectedVersion) {
        throw new SellerAgreementApiError(
          'STALE_VERSION',
          `Expected version ${input.expectedVersion}, but current version is ${pact.currentVersion}. Refresh first.`,
          { status: 409, retryable: true },
        );
      }
      const nextVersion = pact.currentVersion + 1;
      const ts = new Date(now()).toISOString();
      const termsHash = await computeClientTermsHash(input.terms);
      const updated: SellerPactRecord = {
        ...pact,
        currentVersion: nextVersion,
        termsHash,
        termsHashVersion: PACT_TERMS_HASH_VERSION,
        terms: structuredClone(input.terms),
        updatedAt: ts,
      };
      pacts.set(pact.id, updated);
      versions.get(pact.id)!.push({
        pactId: pact.id,
        version: nextVersion,
        terms: structuredClone(input.terms),
        termsHash,
        termsHashVersion: PACT_TERMS_HASH_VERSION,
        parties: { seller: updated.seller, buyer: updated.buyer, resolver: updated.resolver },
        createdBy: updated.seller,
        createdAt: ts,
        frozen: false,
      });
      return structuredClone(updated);
    },

    async updateResolver(input, auth) {
      await pause();
      consumeQueuedError();
      const pact = pacts.get(input.pactId);
      if (!pact) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Pact not found.', { status: 404 });
      }
      assertAuthorized(pact, auth);
      if (pact.status !== 'draft') {
        throw new SellerAgreementApiError(
          'PACT_FROZEN',
          'Accepted or frozen pact parties cannot be changed.',
          { status: 409 },
        );
      }
      const resolver = normalizeStellarInput(input.newAddress);
      if (resolver === pact.seller || (pact.buyer && resolver === pact.buyer)) {
        throw new SellerAgreementApiError(
          'VALIDATION',
          'Resolver must be distinct from seller and buyer.',
          { status: 400 },
        );
      }
      const updated: SellerPactRecord = {
        ...pact,
        resolver,
        updatedAt: new Date(now()).toISOString(),
      };
      pacts.set(pact.id, updated);
      return structuredClone(updated);
    },

    async listVersions(pactId, auth) {
      await pause();
      consumeQueuedError();
      const pact = pacts.get(pactId);
      if (!pact) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Pact not found.', { status: 404 });
      }
      assertAuthorized(pact, auth);
      return structuredClone(versions.get(pactId) ?? []);
    },

    async compareVersions(input, auth) {
      await pause();
      consumeQueuedError();
      const pact = pacts.get(input.pactId);
      if (!pact) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Pact not found.', { status: 404 });
      }
      assertAuthorized(pact, auth);
      const list = versions.get(input.pactId) ?? [];
      const from = list.find((entry) => entry.version === input.fromVersion);
      const to = list.find((entry) => entry.version === input.toVersion);
      if (!from || !to) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Version not found.', { status: 404 });
      }
      return {
        pactId: pact.id,
        fromVersion: from.version,
        toVersion: to.version,
        identical: from.termsHash === to.termsHash,
        termsHashEqual: from.termsHash === to.termsHash,
        storedTermsHashEqual: from.termsHash === to.termsHash,
        materialChange:
          from.terms.amountMinor !== to.terms.amountMinor ||
          from.terms.currency !== to.terms.currency ||
          from.terms.dueAt !== to.terms.dueAt,
        changes: [],
      };
    },

    async createInvitation(input, auth) {
      await pause();
      consumeQueuedError();
      const pact = pacts.get(input.pactId);
      if (!pact) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Pact not found.', { status: 404 });
      }
      assertAuthorized(pact, auth);
      if (pact.status !== 'draft') {
        throw new SellerAgreementApiError(
          'PACT_FROZEN',
          'Cannot create invitations for an already accepted or frozen pact.',
          { status: 409 },
        );
      }
      const intendedBuyer = input.intendedBuyer ? normalizeStellarInput(input.intendedBuyer) : null;
      if (intendedBuyer && intendedBuyer === pact.seller) {
        throw new SellerAgreementApiError(
          'VALIDATION',
          'Seller cannot invite themselves as buyer.',
          { status: 400 },
        );
      }

      const invId = `inv-fixture-${seq++}`;
      const tsMs = now();
      const rawToken = `pkt_fixt_${invId}_${'a'.repeat(32)}`;
      const summary: SellerInvitationSummary = {
        id: invId,
        pactId: pact.id,
        version: pact.currentVersion,
        termsHash: pact.termsHash,
        termsHashVersion: pact.termsHashVersion ?? PACT_TERMS_HASH_VERSION,
        parties: { seller: pact.seller, buyer: pact.buyer, resolver: pact.resolver },
        tokenPrefix: rawToken.slice(0, 8),
        createdBy: pact.seller,
        intendedBuyer,
        expiresAt: new Date(tsMs + input.expiresInSeconds * 1000).toISOString(),
        revokedAt: null,
        acceptedAt: null,
        acceptedBy: null,
        createdAt: new Date(tsMs).toISOString(),
      };
      const existing = invitations.get(pact.id) ?? [];
      invitations.set(pact.id, [summary, ...existing]);
      return {
        invitation: structuredClone(summary),
        token: rawToken,
      };
    },

    async listInvitations(pactId, auth) {
      await pause();
      consumeQueuedError();
      const pact = pacts.get(pactId);
      if (!pact) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Pact not found.', { status: 404 });
      }
      assertAuthorized(pact, auth);
      return structuredClone(invitations.get(pactId) ?? []);
    },

    async revokeInvitation(input, auth) {
      await pause();
      consumeQueuedError();
      const pact = pacts.get(input.pactId);
      if (!pact) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Pact not found.', { status: 404 });
      }
      assertAuthorized(pact, auth);
      const list = invitations.get(input.pactId) ?? [];
      const idx = list.findIndex((item) => item.id === input.invitationId);
      if (idx === -1) {
        throw new SellerAgreementApiError('NOT_FOUND', 'Invitation not found.', { status: 404 });
      }
      const target = list[idx];
      if (target.acceptedAt) {
        throw new SellerAgreementApiError(
          'INVITATION_ALREADY_ACCEPTED',
          'Accepted invitations cannot be revoked.',
          { status: 409 },
        );
      }
      const revoked: SellerInvitationSummary = {
        ...target,
        revokedAt: target.revokedAt ?? new Date(now()).toISOString(),
      };
      list[idx] = revoked;
      invitations.set(input.pactId, list);
      return structuredClone(revoked);
    },
  };

  return {
    transport,
    async simulateExternalDraftBump(updatedTitle?: string) {
      for (const [pactId, pact] of pacts.entries()) {
        if (pact.status !== 'draft') continue;
        const nextVersion = pact.currentVersion + 1;
        const ts = new Date(now() + 1000).toISOString();
        const terms: PactTermsDto = {
          ...pact.terms,
          title: updatedTitle ?? `${pact.terms.title} (synced v${nextVersion})`,
        };
        const termsHash = await computeClientTermsHash(terms);
        const updated: SellerPactRecord = {
          ...pact,
          currentVersion: nextVersion,
          terms,
          termsHash,
          updatedAt: ts,
        };
        pacts.set(pactId, updated);
        versions.get(pactId)?.push({
          pactId,
          version: nextVersion,
          terms,
          termsHash,
          termsHashVersion: PACT_TERMS_HASH_VERSION,
          parties: { seller: updated.seller, buyer: updated.buyer, resolver: updated.resolver },
          createdBy: updated.seller,
          createdAt: ts,
          frozen: false,
        });
      }
    },
    simulateBuyerAccepted(buyerAddress: string, invitationId?: string) {
      const normalizedBuyer = normalizeStellarInput(buyerAddress);
      const ts = new Date(now() + 2000).toISOString();
      for (const [pactId, pact] of pacts.entries()) {
        const updated: SellerPactRecord = {
          ...pact,
          buyer: normalizedBuyer,
          status: 'accepted',
          acceptedVersion: pact.currentVersion,
          acceptedAt: ts,
          updatedAt: ts,
        };
        pacts.set(pactId, updated);
        const list = invitations.get(pactId) ?? [];
        invitations.set(
          pactId,
          list.map((inv) =>
            !invitationId || inv.id === invitationId
              ? { ...inv, acceptedAt: ts, acceptedBy: normalizedBuyer }
              : inv,
          ),
        );
      }
    },
    enqueueError(error: SellerAgreementApiError) {
      queuedErrors.push(error);
    },
  };
}
