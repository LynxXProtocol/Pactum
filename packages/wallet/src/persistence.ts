/**
 * Persistence seam for `AccountAuthority`.
 *
 * The store never persists secrets: credentials carry only public keys and the
 * audit log carries only public identifiers. Implementations may therefore back
 * this with localStorage, IndexedDB, or a server without a key-management story.
 */
import type { AccountAuthority } from './types';

export interface AuthorityPersistence {
  load(account: string): Promise<AccountAuthority | null>;
  save(account: string, authority: AccountAuthority): Promise<void>;
  remove(account: string): Promise<void>;
}

/** Deterministic in-memory store; the default, and what tests should use. */
export class InMemoryAuthorityPersistence implements AuthorityPersistence {
  private readonly records = new Map<string, AccountAuthority>();

  async load(account: string): Promise<AccountAuthority | null> {
    const found = this.records.get(account);
    return found ? (structuredClone(found) as AccountAuthority) : null;
  }

  async save(account: string, authority: AccountAuthority): Promise<void> {
    this.records.set(account, structuredClone(authority) as AccountAuthority);
  }

  async remove(account: string): Promise<void> {
    this.records.delete(account);
  }
}

export interface LocalStorageAuthorityPersistenceOptions {
  /** Namespace prefix so multiple environments can coexist. */
  prefix?: string;
  /** Injectable for tests/SSR; defaults to `globalThis.localStorage`. */
  storage?: Storage;
}

/**
 * Browser-backed persistence. Fails loudly rather than silently dropping state,
 * because a lost authority record would strand the user.
 */
export class LocalStorageAuthorityPersistence implements AuthorityPersistence {
  private readonly prefix: string;
  private readonly storage: Storage | undefined;

  constructor(options: LocalStorageAuthorityPersistenceOptions = {}) {
    this.prefix = options.prefix ?? 'pactum.authority.v1';
    this.storage =
      options.storage ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as { localStorage?: Storage }).localStorage
        : undefined);
  }

  private key(account: string): string {
    return `${this.prefix}:${account}`;
  }

  private requireStorage(): Storage {
    if (!this.storage) {
      throw new Error('No localStorage available; inject `storage` explicitly.');
    }
    return this.storage;
  }

  async load(account: string): Promise<AccountAuthority | null> {
    const raw = this.requireStorage().getItem(this.key(account));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as AccountAuthority;
    } catch {
      return null;
    }
  }

  async save(account: string, authority: AccountAuthority): Promise<void> {
    this.requireStorage().setItem(this.key(account), JSON.stringify(authority));
  }

  async remove(account: string): Promise<void> {
    this.requireStorage().removeItem(this.key(account));
  }
}
