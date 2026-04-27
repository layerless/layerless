// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — MemoryStore (agent memory)
//
// NOT the same as AgentStore (checkpoint persistence).
//
// AgentStore  = saves run state so cold starts don't kill the agent
// AgentMemory = saves what the agent learned across multiple runs
//
// Memory scopes:
//   "agent"   — shared across ALL users for this agent (global knowledge)
//   "user"    — per user, across all runs (user preferences, history)
//   "session" — per run only (cleared after run completes)
//   "thread"  — per conversation thread (multi-turn chat memory)
//
// Storage backends:
//   MemoryMemoryStore  — in-process Map (dev/test only)
//   KVMemoryStore      — Vercel KV / Upstash (production)
//   PostgresMemoryStore — Neon / Supabase (production, searchable)
// ─────────────────────────────────────────────────────────────────────────────

export type MemoryScope = "agent" | "user" | "session" | "thread";

export interface MemoryEntry {
  /** Unique key within scope. */
  key:       string;
  /** The stored value — must be JSON-serialisable. */
  value:     unknown;
  /** Scope determines who can see this memory. */
  scope:     MemoryScope;
  /** Optional sub-ID (userId, threadId) within the scope. */
  scopeId?:  string;
  /** Unix timestamp (ms) when this memory was created. */
  createdAt: number;
  /** Unix timestamp (ms) when this memory was last updated. */
  updatedAt: number;
  /** Optional TTL — memory auto-expires after this many ms. */
  ttlMs?:    number;
}

// ── AgentMemoryStore interface ────────────────────────────────────────────────

export interface AgentMemoryStore {
  /** Store or update a memory entry. */
  set(entry: Omit<MemoryEntry, "createdAt" | "updatedAt">): Promise<void>;

  /** Retrieve a memory by key + scope. Returns null if not found or expired. */
  get(key: string, scope: MemoryScope, scopeId?: string): Promise<MemoryEntry | null>;

  /** Delete a memory entry. */
  delete(key: string, scope: MemoryScope, scopeId?: string): Promise<void>;

  /**
   * List memories by scope.
   * Returns entries sorted by updatedAt descending (most recent first).
   */
  list(scope: MemoryScope, scopeId?: string, limit?: number): Promise<MemoryEntry[]>;

  /**
   * Search memories by text similarity (basic substring for now).
   * Full semantic search is a v1.1 feature.
   */
  search(query: string, scope: MemoryScope, scopeId?: string, limit?: number): Promise<MemoryEntry[]>;
}

// ── MemoryMemoryStore (in-process, dev/test only) ─────────────────────────────

export class MemoryMemoryStore implements AgentMemoryStore {
  private readonly _store = new Map<string, MemoryEntry>();

  private _key(key: string, scope: MemoryScope, scopeId?: string): string {
    return `${scope}:${scopeId ?? "__global__"}:${key}`;
  }

  async set(entry: Omit<MemoryEntry, "createdAt" | "updatedAt">): Promise<void> {
    const k       = this._key(entry.key, entry.scope, entry.scopeId);
    const existing = this._store.get(k);
    const now      = Date.now();
    this._store.set(k, {
      ...entry,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  }

  async get(key: string, scope: MemoryScope, scopeId?: string): Promise<MemoryEntry | null> {
    const entry = this._store.get(this._key(key, scope, scopeId));
    if (!entry) return null;
    if (entry.ttlMs && Date.now() - entry.createdAt > entry.ttlMs) {
      this._store.delete(this._key(key, scope, scopeId));
      return null;
    }
    return entry;
  }

  async delete(key: string, scope: MemoryScope, scopeId?: string): Promise<void> {
    this._store.delete(this._key(key, scope, scopeId));
  }

  async list(scope: MemoryScope, scopeId?: string, limit = 50): Promise<MemoryEntry[]> {
    const prefix = `${scope}:${scopeId ?? "__global__"}:`;
    const now    = Date.now();
    return [...this._store.entries()]
      .filter(([k, v]) => k.startsWith(prefix) && !(v.ttlMs && now - v.createdAt > v.ttlMs))
      .map(([, v]) => v)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  async search(query: string, scope: MemoryScope, scopeId?: string, limit = 10): Promise<MemoryEntry[]> {
    const all    = await this.list(scope, scopeId, 1000);
    const lower  = query.toLowerCase();
    return all
      .filter((e) => JSON.stringify(e.value).toLowerCase().includes(lower))
      .slice(0, limit);
  }

  /** Test helper — clear all memories. */
  clear(): void { this._store.clear(); }
  size():  number { return this._store.size; }
}

// ── KVMemoryStore (Vercel KV / Upstash) ──────────────────────────────────────

interface KVClient {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts?: { ex?: number }): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  keys(pattern: string): Promise<string[]>;
}

export interface KVMemoryStoreOptions {
  kv:          KVClient;
  namespace?:  string;  // default: "layerless-memory"
}

export class KVMemoryStore implements AgentMemoryStore {
  private readonly kv: KVClient;
  private readonly ns: string;

  constructor({ kv, namespace = "layerless-memory" }: KVMemoryStoreOptions) {
    this.kv = kv;
    this.ns = namespace;
  }

  private _key(key: string, scope: MemoryScope, scopeId?: string): string {
    return `${this.ns}:${scope}:${scopeId ?? "__global__"}:${key}`;
  }

  async set(entry: Omit<MemoryEntry, "createdAt" | "updatedAt">): Promise<void> {
    const k        = this._key(entry.key, entry.scope, entry.scopeId);
    const existing = await this.kv.get<MemoryEntry>(k);
    const now      = Date.now();
    const full: MemoryEntry = {
      ...entry,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const opts = entry.ttlMs ? { ex: Math.ceil(entry.ttlMs / 1000) } : undefined;
    await this.kv.set(k, full, opts);
  }

  async get(key: string, scope: MemoryScope, scopeId?: string): Promise<MemoryEntry | null> {
    return await this.kv.get<MemoryEntry>(this._key(key, scope, scopeId));
  }

  async delete(key: string, scope: MemoryScope, scopeId?: string): Promise<void> {
    await this.kv.del(this._key(key, scope, scopeId));
  }

  async list(scope: MemoryScope, scopeId?: string, limit = 50): Promise<MemoryEntry[]> {
    const pattern = `${this.ns}:${scope}:${scopeId ?? "__global__"}:*`;
    const keys    = await this.kv.keys(pattern);
    const entries = await Promise.all(keys.map((k) => this.kv.get<MemoryEntry>(k)));
    return entries
      .filter((e): e is MemoryEntry => e !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  async search(query: string, scope: MemoryScope, scopeId?: string, limit = 10): Promise<MemoryEntry[]> {
    const all   = await this.list(scope, scopeId, 500);
    const lower = query.toLowerCase();
    return all
      .filter((e) => JSON.stringify(e.value).toLowerCase().includes(lower))
      .slice(0, limit);
  }
}
