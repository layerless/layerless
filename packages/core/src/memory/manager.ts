// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — MemoryManager
//
// The high-level API that nodes use to read/write memories.
// Injected into NodeContext so any node can access it.
//
// @example in a node:
//   execute: async (state, ctx) => {
//     // Remember what the user prefers
//     await ctx.memory.remember("user_preference", "prefers bullet points", {
//       scope:   "user",
//       scopeId: ctx.metadata.userId as string,
//     })
//
//     // Recall past context
//     const past = await ctx.memory.recall("user_preference", {
//       scope:   "user",
//       scopeId: ctx.metadata.userId as string,
//     })
//
//     // Search memories
//     const relevant = await ctx.memory.search("preference", { scope: "user" })
//   }
// ─────────────────────────────────────────────────────────────────────────────

import type { AgentMemoryStore, MemoryEntry, MemoryScope } from "./store.js";

export interface RememberOptions {
  scope:     MemoryScope;
  scopeId?:  string;
  /** How long to keep this memory (ms). Omit for permanent. */
  ttlMs?:    number;
}

export interface RecallOptions {
  scope:    MemoryScope;
  scopeId?: string;
}

// ── MemoryManager ─────────────────────────────────────────────────────────────

export class MemoryManager {
  constructor(
    private readonly store:   AgentMemoryStore,
    private readonly agentId: string,
  ) {}

  // ── Write ─────────────────────────────────────────────────────────────────

  /**
   * Store a memory.
   *
   * @example
   * await ctx.memory.remember("user_name", "Ganesh", {
   *   scope:   "user",
   *   scopeId: userId,
   * })
   */
  async remember(
    key:     string,
    value:   unknown,
    options: RememberOptions,
  ): Promise<void> {
    await this.store.set({
      key,
      value,
      scope:   options.scope,
      ...(options.scopeId !== undefined && { scopeId: options.scopeId }),
      ...(options.ttlMs   !== undefined && { ttlMs:   options.ttlMs   }),
    });
  }

  /**
   * Append to a list memory (e.g. conversation history, fact list).
   * Creates the list if it doesn't exist.
   */
  async append(
    key:     string,
    item:    unknown,
    options: RememberOptions & { maxItems?: number },
  ): Promise<void> {
    const existing = await this.recall(key, options);
    const list     = Array.isArray(existing) ? existing : [];
    const updated  = [...list, item];

    // Trim to maxItems if specified
    const trimmed  = options.maxItems
      ? updated.slice(-options.maxItems)
      : updated;

    await this.remember(key, trimmed, options);
  }

  /**
   * Forget a memory.
   */
  async forget(key: string, options: RecallOptions): Promise<void> {
    await this.store.delete(key, options.scope, options.scopeId);
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  /**
   * Retrieve a memory value. Returns null if not found.
   *
   * @example
   * const name = await ctx.memory.recall("user_name", {
   *   scope: "user", scopeId: userId,
   * })
   */
  async recall(
    key:     string,
    options: RecallOptions,
  ): Promise<unknown | null> {
    const entry = await this.store.get(key, options.scope, options.scopeId);
    return entry?.value ?? null;
  }

  /**
   * Retrieve multiple memories at once.
   */
  async recallAll(
    keys:    string[],
    options: RecallOptions,
  ): Promise<Record<string, unknown>> {
    const results = await Promise.all(
      keys.map(async (k) => [k, await this.recall(k, options)] as const),
    );
    return Object.fromEntries(results);
  }

  /**
   * List all memories in a scope.
   */
  async list(
    options: RecallOptions & { limit?: number },
  ): Promise<MemoryEntry[]> {
    return await this.store.list(options.scope, options.scopeId, options.limit);
  }

  /**
   * Search memories by text.
   *
   * @example
   * const relevant = await ctx.memory.search("quantum", {
   *   scope: "agent",
   * })
   */
  async search(
    query:   string,
    options: RecallOptions & { limit?: number },
  ): Promise<MemoryEntry[]> {
    return await this.store.search(query, options.scope, options.scopeId, options.limit);
  }

  // ── Convenience: conversation history ────────────────────────────────────

  /**
   * Load the conversation history for a user/thread.
   * Returns an empty array if no history exists.
   */
  async loadHistory(options: RecallOptions & { maxMessages?: number }): Promise<Array<{ role: string; content: string }>> {
    const history = await this.recall("__conversation_history__", options);
    if (!Array.isArray(history)) return [];
    const messages = history as Array<{ role: string; content: string }>;
    return options.maxMessages
      ? messages.slice(-options.maxMessages)
      : messages;
  }

  /**
   * Save a message to conversation history.
   * Automatically trims to maxMessages (default: 100).
   */
  async saveMessage(
    message: { role: string; content: string },
    options: RememberOptions & { maxMessages?: number },
  ): Promise<void> {
    await this.append("__conversation_history__", message, {
      ...options,
      maxItems: options.maxMessages ?? 100,
    });
  }

  /**
   * Clear conversation history for a user/thread.
   */
  async clearHistory(options: RecallOptions): Promise<void> {
    await this.forget("__conversation_history__", options);
  }

  // ── Agent-scoped convenience ───────────────────────────────────────────────

  /** Remember something globally for this agent (all users see it). */
  async agentRemember(key: string, value: unknown, ttlMs?: number): Promise<void> {
    await this.remember(key, value, {
      scope: "agent",
      ...(ttlMs !== undefined && { ttlMs }),
    });
  }

  /** Recall a global agent memory. */
  async agentRecall(key: string): Promise<unknown | null> {
    return await this.recall(key, { scope: "agent" });
  }

  /** The agent ID this manager is scoped to. */
  get id(): string { return this.agentId; }
}
