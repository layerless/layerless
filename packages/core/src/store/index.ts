// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — store
//
// The AgentStore interface + MemoryStore (dev/test only).
// Production adapters (Vercel KV, Upstash, Postgres, Dynamo) live in
// @layerless/stores so the core stays dependency-free.
// ─────────────────────────────────────────────────────────────────────────────

import {
  type AgentCheckpoint,
  type AgentStore,
  type RunId,
  type RunStatus,
  OptimisticLockError,
} from "../types/index.js";

// ── MemoryStore ───────────────────────────────────────────────────────────────

/**
 * In-memory store for local development and unit tests.
 *
 * ⚠️  NOT suitable for production — state is lost on every cold start.
 *     Use @layerless/stores for Vercel KV, Upstash, Postgres, etc.
 */
export class MemoryStore implements AgentStore {
  private readonly _store = new Map<RunId, AgentCheckpoint>();

  async get(runId: RunId): Promise<AgentCheckpoint | null> {
    return this._store.get(runId) ?? null;
  }

  async set(
    runId: RunId,
    checkpoint: AgentCheckpoint,
    expectedVersion: number,
  ): Promise<void> {
    const existing = this._store.get(runId);
    const currentVersion = existing?.meta.version ?? 0;

    // Optimistic lock check — brand-new runs pass expectedVersion: 0
    if (existing !== undefined && currentVersion !== expectedVersion) {
      throw new OptimisticLockError(runId, expectedVersion, currentVersion);
    }

    // Store a deep clone so mutations outside don't corrupt the stored value
    this._store.set(runId, structuredClone(checkpoint));
  }

  async delete(runId: RunId): Promise<void> {
    this._store.delete(runId);
  }

  async list(options?: {
    tenantId?: string;
    status?: RunStatus;
    limit?: number;
    cursor?: string;
  }): Promise<{ checkpoints: AgentCheckpoint[]; nextCursor?: string }> {
    let results = [...this._store.values()];

    if (options?.status) {
      results = results.filter((c) => c.meta.status === options.status);
    }

    // MemoryStore ignores tenantId filtering (no namespacing in memory)
    const limit = options?.limit ?? 50;
    const start = options?.cursor
      ? results.findIndex((c) => c.runId === options.cursor) + 1
      : 0;

    const page = results.slice(start, start + limit);
    const nextCursor: string | undefined =
      start + limit < results.length
        ? String(results[start + limit - 1]?.runId)
        : undefined;

    return { checkpoints: page, ...(nextCursor !== undefined ? { nextCursor } : {}) };
  }

  /** Convenience for tests — how many runs are currently stored. */
  size(): number {
    return this._store.size;
  }

  /** Convenience for tests — clear all stored state. */
  clear(): void {
    this._store.clear();
  }
}

// ── withRetryOnLock ──────────────────────────────────────────────────────────

/**
 * Utility: retry a store.set() if an OptimisticLockError is thrown.
 *
 * Pattern for callers:
 * ```ts
 * await withRetryOnLock(store, runId, async (current) => {
 *   return bumpVersion(current, { status: 'done' })
 * })
 * ```
 *
 * @param store - The store to write to
 * @param runId - Which run to update
 * @param mutate - Pure function: receives current checkpoint, returns new one
 * @param maxRetries - How many times to retry on lock conflict (default: 3)
 */
export async function withRetryOnLock(
  store: AgentStore,
  runId: RunId,
  mutate: (current: AgentCheckpoint) => AgentCheckpoint | Promise<AgentCheckpoint>,
  maxRetries = 3,
): Promise<AgentCheckpoint> {
  let attempt = 0;

  while (attempt <= maxRetries) {
    const current = await store.get(runId);
    if (!current) {
      throw new Error(`withRetryOnLock: run "${runId}" not found`);
    }

    const next = await mutate(current);
    const expectedVersion = current.meta.version;

    try {
      await store.set(runId, next, expectedVersion);
      return next;
    } catch (err) {
      if (err instanceof OptimisticLockError && attempt < maxRetries) {
        // Exponential backoff before retrying: 10ms, 20ms, 40ms
        await sleep(10 * 2 ** attempt);
        attempt++;
        continue;
      }
      throw err;
    }
  }

  // TypeScript: unreachable, but satisfies return type
  throw new Error("withRetryOnLock: max retries exceeded");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
