// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — VercelKVStore
//
// Production store adapter for Vercel KV (Upstash Redis under the hood).
// Zero extra dependencies beyond @vercel/kv which the consumer already has.
//
// Key layout:
//   layerless:{namespace}:run:{runId}          → AgentCheckpoint (JSON)
//   layerless:{namespace}:idx:tenant:{tenantId} → Set of runIds
//   layerless:{namespace}:idx:status:{status}   → Set of runIds
// ─────────────────────────────────────────────────────────────────────────────

import {
  type AgentCheckpoint,
  type AgentStore,
  type RunId,
  type RunStatus,
  OptimisticLockError,
} from "../types/index.js";

// ── Minimal KV interface ──────────────────────────────────────────────────────
// We type only what we need from @vercel/kv so this file has no hard dep.
// Consumers pass their `kv` instance; it just needs to match this shape.

interface KVClient {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, options?: { ex?: number }): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;
  sadd(key: string, ...members: string[]): Promise<number>;
  srem(key: string, ...members: string[]): Promise<number>;
}

// ── VercelKVStoreOptions ──────────────────────────────────────────────────────

export interface VercelKVStoreOptions {
  /** Your @vercel/kv client instance. */
  kv: KVClient;

  /**
   * Namespace prefix — lets you run multiple graphs in one KV instance
   * without key collisions.
   * @default "default"
   */
  namespace?: string;

  /**
   * TTL in seconds for stored checkpoints.
   * Use this to auto-expire completed runs.
   * @default undefined (no expiry)
   */
  ttlSeconds?: number;
}

// ── VercelKVStore ─────────────────────────────────────────────────────────────

/**
 * Production store backed by Vercel KV (Upstash Redis).
 *
 * @example
 * import { kv } from '@vercel/kv'
 * import { VercelKVStore } from '@layerless/core'
 *
 * const store = new VercelKVStore({ kv })
 *
 * // With namespace + 7-day TTL on completed runs
 * const store = new VercelKVStore({
 *   kv,
 *   namespace: 'research-agent',
 *   ttlSeconds: 60 * 60 * 24 * 7,
 * })
 */
export class VercelKVStore implements AgentStore {
  private readonly kv: KVClient;
  private readonly ns: string;
  private readonly ttl: number | undefined;

  constructor({ kv, namespace = "default", ttlSeconds }: VercelKVStoreOptions) {
    this.kv = kv;
    this.ns = namespace;
    this.ttl = ttlSeconds;
  }

  // ── Key helpers ─────────────────────────────────────────────────────────

  private runKey(runId: RunId): string {
    return `layerless:${this.ns}:run:${runId}`;
  }

  private statusIndexKey(status: RunStatus): string {
    return `layerless:${this.ns}:idx:status:${status}`;
  }

  private tenantIndexKey(tenantId: string): string {
    return `layerless:${this.ns}:idx:tenant:${tenantId}`;
  }

  // ── get ─────────────────────────────────────────────────────────────────

  async get(runId: RunId): Promise<AgentCheckpoint | null> {
    const raw = await this.kv.get<AgentCheckpoint>(this.runKey(runId));
    return raw ?? null;
  }

  // ── set ─────────────────────────────────────────────────────────────────

  async set(
    runId: RunId,
    checkpoint: AgentCheckpoint,
    expectedVersion: number,
  ): Promise<void> {
    // --- Optimistic lock check ---
    // We read the current checkpoint first and compare versions.
    // This is a "read-check-write" pattern. It's not atomic in Redis without
    // a Lua script, but for most agent workloads (where ticks are sequential
    // per run) this is sufficient. For strict atomicity, subclass and use a
    // Lua EVAL — see CONTRIBUTING.md for the script.
    const current = await this.get(runId);

    if (current !== null) {
      if (current.meta.version !== expectedVersion) {
        throw new OptimisticLockError(
          runId,
          expectedVersion,
          current.meta.version,
        );
      }
    } else if (expectedVersion !== 0) {
      // Caller claims there's an existing version, but nothing stored
      throw new OptimisticLockError(runId, expectedVersion, 0);
    }

    // --- Write checkpoint ---
    const setOptions = this.ttl ? { ex: this.ttl } : undefined;
    await this.kv.set(this.runKey(runId), checkpoint, setOptions);

    // --- Maintain status index ---
    // Remove from old status index (if any)
    if (current?.meta.status && current.meta.status !== checkpoint.meta.status) {
      await this.kv.srem(
        this.statusIndexKey(current.meta.status),
        runId,
      );
    }
    await this.kv.sadd(this.statusIndexKey(checkpoint.meta.status), runId);

    // --- Maintain tenant index (if tenantId present in metadata) ---
    const tenantId = checkpoint.metadata["tenantId"];
    if (typeof tenantId === "string") {
      await this.kv.sadd(this.tenantIndexKey(tenantId), runId);
    }
  }

  // ── delete ──────────────────────────────────────────────────────────────

  async delete(runId: RunId): Promise<void> {
    const current = await this.get(runId);
    if (!current) return;

    await this.kv.del(this.runKey(runId));

    // Clean up indexes
    await this.kv.srem(this.statusIndexKey(current.meta.status), runId);

    const tenantId = current.metadata["tenantId"];
    if (typeof tenantId === "string") {
      await this.kv.srem(this.tenantIndexKey(tenantId), runId);
    }
  }

  // ── list ────────────────────────────────────────────────────────────────

  async list(options?: {
    tenantId?: string;
    status?: RunStatus;
    limit?: number;
    cursor?: string;
  }): Promise<{ checkpoints: AgentCheckpoint[]; nextCursor?: string }> {
    const limit = options?.limit ?? 20;

    // Determine which index to query
    let runIds: string[];

    if (options?.tenantId) {
      runIds = await this.kv.smembers(
        this.tenantIndexKey(options.tenantId),
      );
    } else if (options?.status) {
      runIds = await this.kv.smembers(this.statusIndexKey(options.status));
    } else {
      // No index to filter by — this is an expensive scan.
      // In production, always pass tenantId or status.
      // For the dev server, this is fine.
      const allStatuses: RunStatus[] = [
        "idle", "running", "yielded", "interrupted", "done", "error",
      ];
      const sets = await Promise.all(
        allStatuses.map((s) => this.kv.smembers(this.statusIndexKey(s))),
      );
      runIds = [...new Set(sets.flat())];
    }

    // Cursor-based pagination
    const start = options?.cursor
      ? runIds.indexOf(options.cursor) + 1
      : 0;
    const page = runIds.slice(start, start + limit);
    const nextCursor =
      start + limit < runIds.length ? runIds[start + limit - 1] : undefined;

    // Batch-fetch all checkpoints on this page
    const checkpoints = (
      await Promise.all(page.map((id) => this.get(id as RunId)))
    ).filter((c): c is AgentCheckpoint => c !== null);

    return { checkpoints, ...(nextCursor !== undefined ? { nextCursor } : {}) };
  }
}
