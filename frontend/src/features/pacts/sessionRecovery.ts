/**
 * PACT-106 / #448 — session expiry, account-change recovery and safe drafts.
 *
 * The browser uses the session token for expiry/account membership UX only;
 * the server remains the authority that verifies the token signature and
 * checks role eligibility. Protected actions still require a fresh role check.
 *
 * Safe drafts contain only public workflow metadata. Agreement terms, private
 * evidence, signatures, tokens, seeds and keys are never accepted or stored.
 */

export const SAFE_DRAFT_PREFIX = 'pactum.pact-draft.v1';
export const SAFE_DRAFT_VERSION = 'pact-session-draft.v1';
export const PRIVATE_SESSION_PREFIX = 'pactum.private.';
export const AUTH_SESSION_KEY = 'pactum_auth_session';

const ACCOUNT_PATTERN = /^[GC][A-Z2-7]{55}$/;
const PACT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const AMOUNT_PATTERN = /^\d{1,30}(\.\d{1,7})?$/;
const ASSET_PATTERN = /^[A-Z0-9]{1,12}(:G[A-Z2-7]{55})?$/;

export type SessionRole = 'buyer' | 'seller' | 'resolver';
export type SafeDraftStep = 'counterparty' | 'terms' | 'schedule' | 'review';

export type SessionState =
  | 'active'
  | 'wallet_disconnected'
  | 'session_missing'
  | 'session_expired'
  | 'session_invalid'
  | 'account_changed';

export interface SessionTokenClaims {
  readonly primaryAddress: string;
  readonly linkedAddresses: readonly string[];
  readonly sessionId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface ActiveSession {
  readonly state: 'active';
  readonly address: string;
  readonly primaryAddress: string;
  readonly linkedAddresses: readonly string[];
  readonly expiresAt: number;
}

export interface InactiveSession {
  readonly state: Exclude<SessionState, 'active'>;
  readonly address: string | null;
  readonly message: string;
  readonly expiresAt?: number;
}

export type SessionEvaluation = ActiveSession | InactiveSession;

export type SessionRecoveryErrorCode =
  | 'INVALID_DRAFT'
  | 'UNSAFE_DRAFT'
  | 'STORAGE_UNAVAILABLE';

export class SessionRecoveryError extends Error {
  readonly code: SessionRecoveryErrorCode;

  constructor(code: SessionRecoveryErrorCode, message: string) {
    super(message);
    this.name = 'SessionRecoveryError';
    this.code = code;
  }
}

function normalizeAccount(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return ACCOUNT_PATTERN.test(normalized) ? normalized : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function decodeBase64UrlJson(part: string): unknown {
  try {
    const normalized = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return null;
  }
}

/**
 * Reads public claims from a Pactum session token. It deliberately does not
 * verify the HMAC signature: the API does that on every protected request.
 */
export function decodeSessionToken(token: string | null | undefined): SessionTokenClaims | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null;
  const payload = decodeBase64UrlJson(parts[1]!);
  if (!isRecord(payload)) return null;

  const primaryAddress = normalizeAccount(payload.primaryAddress);
  if (!primaryAddress) return null;
  if (!Array.isArray(payload.linkedAddresses)) return null;
  const linkedAddresses: string[] = [];
  for (const raw of payload.linkedAddresses) {
    const normalized = normalizeAccount(raw);
    if (!normalized) return null;
    if (normalized !== primaryAddress && !linkedAddresses.includes(normalized)) {
      linkedAddresses.push(normalized);
    }
  }
  if (typeof payload.sessionId !== 'string' || payload.sessionId.length === 0) return null;
  if (
    typeof payload.issuedAt !== 'number' ||
    !Number.isSafeInteger(payload.issuedAt) ||
    payload.issuedAt <= 0
  ) {
    return null;
  }
  if (
    typeof payload.expiresAt !== 'number' ||
    !Number.isSafeInteger(payload.expiresAt) ||
    payload.expiresAt <= 0
  ) {
    return null;
  }

  return {
    primaryAddress,
    linkedAddresses,
    sessionId: payload.sessionId,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
  };
}

export function evaluateSession(input: {
  address: string | null;
  token: string | null;
  nowSeconds?: number;
}): SessionEvaluation {
  const address = normalizeAccount(input.address);
  if (!address) {
    return {
      state: 'wallet_disconnected',
      address: null,
      message: 'Connect a wallet to recover your session and drafts.',
    };
  }
  if (!input.token) {
    return {
      state: 'session_missing',
      address,
      message: 'Sign in again before you run a protected payment action.',
    };
  }
  const claims = decodeSessionToken(input.token);
  if (!claims) {
    return {
      state: 'session_invalid',
      address,
      message: 'The saved session is not valid. Sign in again before you continue.',
    };
  }
  const accountMatches =
    claims.primaryAddress === address || claims.linkedAddresses.includes(address);
  if (!accountMatches) {
    return {
      state: 'account_changed',
      address,
      message:
        'The wallet account changed. Drafts from the previous account stay hidden. Sign in again for this account.',
    };
  }
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (claims.expiresAt <= nowSeconds) {
    return {
      state: 'session_expired',
      address,
      expiresAt: claims.expiresAt,
      message: 'Your session expired. Sign in again before you run a protected payment action.',
    };
  }
  return {
    state: 'active',
    address,
    primaryAddress: claims.primaryAddress,
    linkedAddresses: claims.linkedAddresses,
    expiresAt: claims.expiresAt,
  };
}

export interface SafePactDraftInput {
  readonly ownerAddress: string;
  readonly pactId: string;
  readonly role: SessionRole;
  readonly step: SafeDraftStep;
  readonly counterparty: string | null;
  readonly amount: string | null;
  readonly asset: string | null;
  readonly dueAt: string | null;
}

export interface SafePactDraft extends SafePactDraftInput {
  readonly version: typeof SAFE_DRAFT_VERSION;
  readonly updatedAt: string;
}

const SAFE_DRAFT_INPUT_KEYS: ReadonlySet<string> = new Set([
  'ownerAddress',
  'pactId',
  'role',
  'step',
  'counterparty',
  'amount',
  'asset',
  'dueAt',
]);

const SAFE_DRAFT_KEYS: ReadonlySet<string> = new Set([
  ...SAFE_DRAFT_INPUT_KEYS,
  'version',
  'updatedAt',
]);

const ROLES: readonly SessionRole[] = ['buyer', 'seller', 'resolver'];
const STEPS: readonly SafeDraftStep[] = ['counterparty', 'terms', 'schedule', 'review'];

function draftKey(ownerAddress: string, pactId: string): string {
  return `${SAFE_DRAFT_PREFIX}:${encodeURIComponent(ownerAddress)}:${encodeURIComponent(pactId)}`;
}

function validateDraftFields(input: Record<string, unknown>): SafePactDraftInput {
  const ownerAddress = normalizeAccount(input.ownerAddress);
  if (!ownerAddress) {
    throw new SessionRecoveryError('INVALID_DRAFT', 'A valid connected account is required.');
  }
  if (typeof input.pactId !== 'string' || !PACT_ID_PATTERN.test(input.pactId)) {
    throw new SessionRecoveryError('INVALID_DRAFT', 'Pact ID is invalid.');
  }
  if (!ROLES.includes(input.role as SessionRole)) {
    throw new SessionRecoveryError('INVALID_DRAFT', 'Draft role is invalid.');
  }
  if (!STEPS.includes(input.step as SafeDraftStep)) {
    throw new SessionRecoveryError('INVALID_DRAFT', 'Draft step is invalid.');
  }

  let counterparty: string | null = null;
  if (input.counterparty !== null) {
    counterparty = normalizeAccount(input.counterparty);
    if (!counterparty) {
      throw new SessionRecoveryError('INVALID_DRAFT', 'Counterparty must be a Stellar address.');
    }
  }

  let amount: string | null = null;
  if (input.amount !== null) {
    if (typeof input.amount !== 'string' || !AMOUNT_PATTERN.test(input.amount.trim())) {
      throw new SessionRecoveryError('INVALID_DRAFT', 'Draft amount is invalid.');
    }
    amount = input.amount.trim();
  }

  let asset: string | null = null;
  if (input.asset !== null) {
    if (typeof input.asset !== 'string' || !ASSET_PATTERN.test(input.asset.trim().toUpperCase())) {
      throw new SessionRecoveryError('INVALID_DRAFT', 'Draft asset is invalid.');
    }
    asset = input.asset.trim().toUpperCase();
  }

  let dueAt: string | null = null;
  if (input.dueAt !== null) {
    if (
      typeof input.dueAt !== 'string' ||
      input.dueAt.length === 0 ||
      input.dueAt.length > 40 ||
      Number.isNaN(Date.parse(input.dueAt))
    ) {
      throw new SessionRecoveryError('INVALID_DRAFT', 'Draft due date is invalid.');
    }
    dueAt = new Date(input.dueAt).toISOString();
  }

  return {
    ownerAddress,
    pactId: input.pactId,
    role: input.role as SessionRole,
    step: input.step as SafeDraftStep,
    counterparty,
    amount,
    asset,
    dueAt,
  };
}

/**
 * Saves only allow-listed public draft fields. Extra fields (for example
 * `terms`, `evidence`, `signature`, `token`, `seed`) are rejected before any
 * storage write so private agreement data cannot enter local storage.
 */
export function saveSafeDraft(
  storage: Storage,
  input: SafePactDraftInput,
  nowMs: number = Date.now(),
): SafePactDraft {
  if (!isRecord(input)) {
    throw new SessionRecoveryError('INVALID_DRAFT', 'Draft data is required.');
  }
  const keys = Object.keys(input);
  const unsafe = keys.filter((key) => !SAFE_DRAFT_INPUT_KEYS.has(key));
  if (unsafe.length > 0) {
    throw new SessionRecoveryError(
      'UNSAFE_DRAFT',
      'Only safe public draft fields can be saved locally.',
    );
  }
  const validated = validateDraftFields(input);
  const draft: SafePactDraft = {
    version: SAFE_DRAFT_VERSION,
    ...validated,
    updatedAt: new Date(nowMs).toISOString(),
  };
  try {
    storage.setItem(draftKey(draft.ownerAddress, draft.pactId), JSON.stringify(draft));
  } catch {
    throw new SessionRecoveryError('STORAGE_UNAVAILABLE', 'Could not save the safe draft locally.');
  }
  return draft;
}

function parseStoredDraft(raw: string): SafePactDraft | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;
    if (parsed.version !== SAFE_DRAFT_VERSION) return null;
    const keys = Object.keys(parsed);
    if (keys.length !== SAFE_DRAFT_KEYS.size || keys.some((key) => !SAFE_DRAFT_KEYS.has(key))) {
      return null;
    }
    const fields = validateDraftFields(parsed);
    if (typeof parsed.updatedAt !== 'string' || Number.isNaN(Date.parse(parsed.updatedAt))) {
      return null;
    }
    return {
      version: SAFE_DRAFT_VERSION,
      ...fields,
      updatedAt: new Date(parsed.updatedAt).toISOString(),
    };
  } catch {
    return null;
  }
}

export function loadSafeDraft(
  storage: Storage,
  ownerAddress: string,
  pactId: string,
): SafePactDraft | null {
  const owner = normalizeAccount(ownerAddress);
  if (!owner || !PACT_ID_PATTERN.test(pactId)) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(draftKey(owner, pactId));
  } catch {
    throw new SessionRecoveryError('STORAGE_UNAVAILABLE', 'Could not read local drafts.');
  }
  if (!raw) return null;
  const draft = parseStoredDraft(raw);
  if (!draft || draft.ownerAddress !== owner || draft.pactId !== pactId) return null;
  return draft;
}

/**
 * Lists only drafts owned by `ownerAddress`. Drafts belonging to another
 * account remain in storage for that owner but are never returned or shown.
 */
export function listSafeDrafts(storage: Storage, ownerAddress: string): SafePactDraft[] {
  const owner = normalizeAccount(ownerAddress);
  if (!owner) return [];
  const prefix = `${SAFE_DRAFT_PREFIX}:${encodeURIComponent(owner)}:`;
  let keys: string[];
  try {
    keys = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && key.startsWith(prefix)) keys.push(key);
    }
  } catch {
    throw new SessionRecoveryError('STORAGE_UNAVAILABLE', 'Could not read local drafts.');
  }

  const drafts: SafePactDraft[] = [];
  for (const key of keys) {
    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch {
      throw new SessionRecoveryError('STORAGE_UNAVAILABLE', 'Could not read local drafts.');
    }
    if (!raw) continue;
    const draft = parseStoredDraft(raw);
    if (draft && draft.ownerAddress === owner) drafts.push(draft);
  }
  return drafts.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function deleteSafeDraft(storage: Storage, ownerAddress: string, pactId: string): void {
  const owner = normalizeAccount(ownerAddress);
  if (!owner || !PACT_ID_PATTERN.test(pactId)) return;
  try {
    storage.removeItem(draftKey(owner, pactId));
  } catch {
    throw new SessionRecoveryError('STORAGE_UNAVAILABLE', 'Could not delete the local draft.');
  }
}

function clearPrivateKeys(store: Storage | undefined): string[] {
  if (!store) return [];
  const removed: string[] = [];
  try {
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key && (key.startsWith(PRIVATE_SESSION_PREFIX) || key === AUTH_SESSION_KEY)) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      store.removeItem(key);
      removed.push(key);
    }
  } catch {
    // Best effort: never throw during logout.
  }
  return removed;
}

/**
 * Clears private session material on logout. Safe owner-bound drafts stay in
 * local storage so the same account can resume work after reauthentication;
 * other accounts cannot read them.
 */
export function clearPrivateDataOnLogout(
  storage?: Storage,
  sessionStorage?: Storage,
): { removedKeys: string[] } {
  return {
    removedKeys: [...clearPrivateKeys(storage), ...clearPrivateKeys(sessionStorage)],
  };
}

export type RoleEligibilityReason = string;

export interface RoleEligibility {
  readonly allowed: boolean;
  readonly role: SessionRole | null;
  readonly reason?: RoleEligibilityReason;
}

export interface ReauthenticationResult {
  readonly token: string;
  readonly linkedAddresses?: readonly string[];
}

export type Reauthenticate = () => Promise<ReauthenticationResult | null>;

export type RoleEligibilityChecker = (input: {
  readonly account: string;
  readonly token: string;
  readonly pactId: string;
}) => Promise<RoleEligibility>;

export interface ProtectedActionInput {
  readonly action: string;
  readonly account: string | null;
  readonly token: string | null;
  readonly pactId: string;
  readonly requiredRole?: SessionRole;
  readonly nowSeconds?: number;
  /** Only set true for an explicit user-triggered protected action. */
  readonly allowReauthenticate?: boolean;
  readonly reauthenticate?: Reauthenticate;
  readonly checkRoleEligibility?: RoleEligibilityChecker;
}

export type ProtectedActionDecision =
  | {
      readonly allowed: true;
      readonly token: string;
      readonly role: SessionRole;
      readonly primaryAddress: string;
      readonly reauthenticated: boolean;
    }
  | {
      readonly allowed: false;
      readonly reason: SessionState | 'reauth_failed' | 'role_check_failed' | 'role_denied' | 'role_changed' | 'invalid_action';
      readonly message: string;
      readonly reauthenticated: boolean;
    };

function deny(
  reason: Extract<ProtectedActionDecision, { allowed: false }>['reason'],
  message: string,
  reauthenticated = false,
): ProtectedActionDecision {
  return { allowed: false, reason, message, reauthenticated };
}

/**
 * Reauthenticates when allowed, rechecks role eligibility after getting a fresh
 * token, and fails closed when the role changed or the check is unavailable.
 */
export async function authorizeProtectedAction(
  input: ProtectedActionInput,
): Promise<ProtectedActionDecision> {
  if (typeof input.action !== 'string' || input.action.trim().length === 0) {
    return deny('invalid_action', 'A protected action name is required.');
  }
  if (typeof input.pactId !== 'string' || !PACT_ID_PATTERN.test(input.pactId)) {
    return deny('invalid_action', 'A valid pact ID is required for a protected action.');
  }

  let token = input.token;
  let reauthenticated = false;
  let evaluation = evaluateSession({
    address: input.account,
    token,
    nowSeconds: input.nowSeconds,
  });

  if (evaluation.state !== 'active') {
    if (!input.allowReauthenticate || !input.reauthenticate) {
      return deny(evaluation.state, evaluation.message);
    }
    let renewed: ReauthenticationResult | null;
    try {
      renewed = await input.reauthenticate();
    } catch {
      return deny(
        'reauth_failed',
        'Sign-in did not complete. No protected action was run.',
      );
    }
    if (!renewed || typeof renewed.token !== 'string' || renewed.token.length === 0) {
      return deny('reauth_failed', 'Sign-in did not complete. No protected action was run.');
    }
    token = renewed.token;
    reauthenticated = true;
    evaluation = evaluateSession({
      address: input.account,
      token,
      nowSeconds: input.nowSeconds,
    });
    if (evaluation.state !== 'active') {
      return deny(evaluation.state, evaluation.message, true);
    }
  }

  const activeSession = evaluation;
  if (typeof token !== 'string' || token.length === 0) {
    return deny(
      'session_invalid',
      'The session token is unavailable. No protected action was run.',
      reauthenticated,
    );
  }
  const activeToken = token;

  if (!input.checkRoleEligibility) {
    return deny(
      'role_check_failed',
      'Role eligibility could not be checked. No protected action was run.',
      reauthenticated,
    );
  }

  let eligibility: RoleEligibility;
  try {
    eligibility = await input.checkRoleEligibility({
      account: activeSession.address,
      token: activeToken,
      pactId: input.pactId,
    });
  } catch {
    return deny(
      'role_check_failed',
      'Role eligibility could not be checked. No protected action was run.',
      reauthenticated,
    );
  }

  if (
    !isRecord(eligibility) ||
    typeof eligibility.allowed !== 'boolean' ||
    (eligibility.role !== null && !ROLES.includes(eligibility.role as SessionRole))
  ) {
    return deny(
      'role_check_failed',
      'Role eligibility returned an invalid response. No protected action was run.',
      reauthenticated,
    );
  }
  if (!eligibility.allowed || !eligibility.role) {
    return deny(
      'role_denied',
      'This account is not eligible for that role on this pact. No protected action was run.',
      reauthenticated,
    );
  }
  if (input.requiredRole && eligibility.role !== input.requiredRole) {
    return deny(
      'role_changed',
      'Your role on this pact changed. Review the updated role before you continue.',
      reauthenticated,
    );
  }

  return {
    allowed: true,
    token: activeToken,
    role: eligibility.role,
    primaryAddress: activeSession.primaryAddress,
    reauthenticated,
  };
}

/**
 * Runs an action only after the reauthentication and role gate succeeds.
 */
export async function runProtectedAction<T>(
  gate: ProtectedActionInput,
  action: (decision: Extract<ProtectedActionDecision, { allowed: true }>) => Promise<T> | T,
): Promise<
  | { decision: Extract<ProtectedActionDecision, { allowed: true }>; result: T }
  | { decision: Extract<ProtectedActionDecision, { allowed: false }>; result: null }
> {
  const decision = await authorizeProtectedAction(gate);
  if (!decision.allowed) return { decision, result: null };
  return { decision, result: await action(decision) };
}
