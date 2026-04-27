type RunId = string & {
    readonly __brand: "RunId";
};
declare function makeRunId(id?: string): RunId;
type RunStatus = "idle" | "running" | "yielded" | "interrupted" | "done" | "error";
type Reducer<T> = (prev: T, next: T) => T;
type AnyValueField = {
    type: "value";
    default: any;
    reducer?: (prev: any, next: any) => any;
};
type InternalField = {
    type: "internal";
};
type AnyField = AnyValueField | InternalField;
type StateSchemaDef = Record<string, AnyField>;
/** Strongly-typed field — what consumers actually write. */
type ValueField<T> = {
    type: "value";
    default: T;
    reducer?: Reducer<T>;
};
/** Extract the user-facing state shape from a StateSchemaDef. */
type UserState<D extends StateSchemaDef> = {
    [K in keyof D as D[K] extends InternalField ? never : K]: D[K] extends AnyValueField ? D[K]["default"] : never;
};
/** Infer the TypeScript type from a StateSchema token. */
type InferState<S> = S extends StateSchema<infer D> ? UserState<D> : never;
interface AgentCheckpoint<S extends Record<string, unknown> = Record<string, unknown>> {
    runId: RunId;
    state: S;
    meta: {
        version: number;
        stepCount: number;
        tickCount: number;
        status: RunStatus;
        createdAt: number;
        updatedAt: number;
        errorMessage?: string;
    };
    metadata: Record<string, unknown>;
}
declare function bumpVersion<S extends Record<string, unknown>>(checkpoint: AgentCheckpoint<S>, patch?: Partial<AgentCheckpoint<S>["meta"]>): AgentCheckpoint<S>;
interface AgentStore {
    get(runId: RunId): Promise<AgentCheckpoint | null>;
    set(runId: RunId, checkpoint: AgentCheckpoint, expectedVersion: number): Promise<void>;
    delete(runId: RunId): Promise<void>;
    list(options?: {
        tenantId?: string;
        status?: RunStatus;
        limit?: number;
        cursor?: string;
    }): Promise<{
        checkpoints: AgentCheckpoint[];
        nextCursor?: string;
    }>;
}
declare class OptimisticLockError extends Error {
    readonly runId: RunId;
    readonly expectedVersion: number;
    readonly actualVersion: number;
    constructor(runId: RunId, expectedVersion: number, actualVersion: number);
}
declare class RunNotFoundError extends Error {
    readonly runId: RunId;
    constructor(runId: RunId);
}
declare class MissingConfigError extends Error {
    constructor(field: string);
}
declare class StateSchema<D extends StateSchemaDef> {
    /** @internal — never access outside of @layerless/core */
    readonly __def: D;
    constructor(def: D);
}

/** Appends incoming items — never overwrites history. Safe across cold starts. */
declare const messagesReducer: Reducer<unknown[]>;
/** Deduplicates by JSON identity — safe for primitives and plain objects. */
declare const dedupeReducer: Reducer<unknown[]>;
/** Last-write-wins — the default when no reducer is provided. */
declare const replaceReducer: Reducer<unknown>;
/** Shallow object merge (like Object.assign). */
declare const mergeReducer: Reducer<Record<string, unknown>>;
declare function defineState<D extends StateSchemaDef>(def: D): StateSchema<D>;
declare class StateManager<D extends StateSchemaDef> {
    private readonly schema;
    private _checkpoint;
    private _dirty;
    constructor(schema: StateSchema<D>, checkpoint: AgentCheckpoint<UserState<D>>);
    get runId(): RunId;
    get status(): RunStatus;
    get tickCount(): number;
    get stepCount(): number;
    get current(): Readonly<UserState<D>>;
    get<K extends keyof UserState<D>>(key: K): UserState<D>[K];
    set(partial: Partial<UserState<D>>): void;
    /** Returns the checkpoint if dirty, then clears the dirty flag. */
    __takeCheckpoint(): AgentCheckpoint<UserState<D>> | null;
    __snapshot(): AgentCheckpoint<UserState<D>>;
    __updateMeta(patch: Partial<AgentCheckpoint["meta"]>): void;
}
declare function createInitialCheckpoint<D extends StateSchemaDef>(schema: StateSchema<D>, options?: {
    runId?: RunId;
    metadata?: Record<string, unknown>;
    initialState?: Partial<UserState<D>>;
}): AgentCheckpoint<UserState<D>>;

/**
 * In-memory store for local development and unit tests.
 *
 * ⚠️  NOT suitable for production — state is lost on every cold start.
 *     Use @layerless/stores for Vercel KV, Upstash, Postgres, etc.
 */
declare class MemoryStore implements AgentStore {
    private readonly _store;
    get(runId: RunId): Promise<AgentCheckpoint | null>;
    set(runId: RunId, checkpoint: AgentCheckpoint, expectedVersion: number): Promise<void>;
    delete(runId: RunId): Promise<void>;
    list(options?: {
        tenantId?: string;
        status?: RunStatus;
        limit?: number;
        cursor?: string;
    }): Promise<{
        checkpoints: AgentCheckpoint[];
        nextCursor?: string;
    }>;
    /** Convenience for tests — how many runs are currently stored. */
    size(): number;
    /** Convenience for tests — clear all stored state. */
    clear(): void;
}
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
declare function withRetryOnLock(store: AgentStore, runId: RunId, mutate: (current: AgentCheckpoint) => AgentCheckpoint | Promise<AgentCheckpoint>, maxRetries?: number): Promise<AgentCheckpoint>;

interface KVClient$1 {
    get<T>(key: string): Promise<T | null>;
    set(key: string, value: unknown, options?: {
        ex?: number;
    }): Promise<unknown>;
    del(...keys: string[]): Promise<number>;
    smembers(key: string): Promise<string[]>;
    sadd(key: string, ...members: string[]): Promise<number>;
    srem(key: string, ...members: string[]): Promise<number>;
}
interface VercelKVStoreOptions {
    /** Your @vercel/kv client instance. */
    kv: KVClient$1;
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
declare class VercelKVStore implements AgentStore {
    private readonly kv;
    private readonly ns;
    private readonly ttl;
    constructor({ kv, namespace, ttlSeconds }: VercelKVStoreOptions);
    private runKey;
    private statusIndexKey;
    private tenantIndexKey;
    get(runId: RunId): Promise<AgentCheckpoint | null>;
    set(runId: RunId, checkpoint: AgentCheckpoint, expectedVersion: number): Promise<void>;
    delete(runId: RunId): Promise<void>;
    list(options?: {
        tenantId?: string;
        status?: RunStatus;
        limit?: number;
        cursor?: string;
    }): Promise<{
        checkpoints: AgentCheckpoint[];
        nextCursor?: string;
    }>;
}

type MemoryScope = "agent" | "user" | "session" | "thread";
interface MemoryEntry {
    /** Unique key within scope. */
    key: string;
    /** The stored value — must be JSON-serialisable. */
    value: unknown;
    /** Scope determines who can see this memory. */
    scope: MemoryScope;
    /** Optional sub-ID (userId, threadId) within the scope. */
    scopeId?: string;
    /** Unix timestamp (ms) when this memory was created. */
    createdAt: number;
    /** Unix timestamp (ms) when this memory was last updated. */
    updatedAt: number;
    /** Optional TTL — memory auto-expires after this many ms. */
    ttlMs?: number;
}
interface AgentMemoryStore {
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
declare class MemoryMemoryStore implements AgentMemoryStore {
    private readonly _store;
    private _key;
    set(entry: Omit<MemoryEntry, "createdAt" | "updatedAt">): Promise<void>;
    get(key: string, scope: MemoryScope, scopeId?: string): Promise<MemoryEntry | null>;
    delete(key: string, scope: MemoryScope, scopeId?: string): Promise<void>;
    list(scope: MemoryScope, scopeId?: string, limit?: number): Promise<MemoryEntry[]>;
    search(query: string, scope: MemoryScope, scopeId?: string, limit?: number): Promise<MemoryEntry[]>;
    /** Test helper — clear all memories. */
    clear(): void;
    size(): number;
}
interface KVClient {
    get<T>(key: string): Promise<T | null>;
    set(key: string, value: unknown, opts?: {
        ex?: number;
    }): Promise<unknown>;
    del(...keys: string[]): Promise<number>;
    keys(pattern: string): Promise<string[]>;
}
interface KVMemoryStoreOptions {
    kv: KVClient;
    namespace?: string;
}
declare class KVMemoryStore implements AgentMemoryStore {
    private readonly kv;
    private readonly ns;
    constructor({ kv, namespace }: KVMemoryStoreOptions);
    private _key;
    set(entry: Omit<MemoryEntry, "createdAt" | "updatedAt">): Promise<void>;
    get(key: string, scope: MemoryScope, scopeId?: string): Promise<MemoryEntry | null>;
    delete(key: string, scope: MemoryScope, scopeId?: string): Promise<void>;
    list(scope: MemoryScope, scopeId?: string, limit?: number): Promise<MemoryEntry[]>;
    search(query: string, scope: MemoryScope, scopeId?: string, limit?: number): Promise<MemoryEntry[]>;
}

interface RememberOptions {
    scope: MemoryScope;
    scopeId?: string;
    /** How long to keep this memory (ms). Omit for permanent. */
    ttlMs?: number;
}
interface RecallOptions {
    scope: MemoryScope;
    scopeId?: string;
}
declare class MemoryManager {
    private readonly store;
    private readonly agentId;
    constructor(store: AgentMemoryStore, agentId: string);
    /**
     * Store a memory.
     *
     * @example
     * await ctx.memory.remember("user_name", "Ganesh", {
     *   scope:   "user",
     *   scopeId: userId,
     * })
     */
    remember(key: string, value: unknown, options: RememberOptions): Promise<void>;
    /**
     * Append to a list memory (e.g. conversation history, fact list).
     * Creates the list if it doesn't exist.
     */
    append(key: string, item: unknown, options: RememberOptions & {
        maxItems?: number;
    }): Promise<void>;
    /**
     * Forget a memory.
     */
    forget(key: string, options: RecallOptions): Promise<void>;
    /**
     * Retrieve a memory value. Returns null if not found.
     *
     * @example
     * const name = await ctx.memory.recall("user_name", {
     *   scope: "user", scopeId: userId,
     * })
     */
    recall(key: string, options: RecallOptions): Promise<unknown | null>;
    /**
     * Retrieve multiple memories at once.
     */
    recallAll(keys: string[], options: RecallOptions): Promise<Record<string, unknown>>;
    /**
     * List all memories in a scope.
     */
    list(options: RecallOptions & {
        limit?: number;
    }): Promise<MemoryEntry[]>;
    /**
     * Search memories by text.
     *
     * @example
     * const relevant = await ctx.memory.search("quantum", {
     *   scope: "agent",
     * })
     */
    search(query: string, options: RecallOptions & {
        limit?: number;
    }): Promise<MemoryEntry[]>;
    /**
     * Load the conversation history for a user/thread.
     * Returns an empty array if no history exists.
     */
    loadHistory(options: RecallOptions & {
        maxMessages?: number;
    }): Promise<Array<{
        role: string;
        content: string;
    }>>;
    /**
     * Save a message to conversation history.
     * Automatically trims to maxMessages (default: 100).
     */
    saveMessage(message: {
        role: string;
        content: string;
    }, options: RememberOptions & {
        maxMessages?: number;
    }): Promise<void>;
    /**
     * Clear conversation history for a user/thread.
     */
    clearHistory(options: RecallOptions): Promise<void>;
    /** Remember something globally for this agent (all users see it). */
    agentRemember(key: string, value: unknown, ttlMs?: number): Promise<void>;
    /** Recall a global agent memory. */
    agentRecall(key: string): Promise<unknown | null>;
    /** The agent ID this manager is scoped to. */
    get id(): string;
}

interface LlmMessage {
    role: "user" | "assistant";
    content: string | LlmContentBlock[];
}
type LlmContentBlock = {
    type: "text";
    text: string;
} | {
    type: "tool_use";
    id: string;
    name: string;
    input: unknown;
} | {
    type: "tool_result";
    tool_use_id: string;
    content: string;
};
interface LlmCallOptions {
    model: string;
    system: string;
    messages: LlmMessage[];
    tools?: ToolDef[];
    maxTokens?: number;
    /** Called for each streamed text delta */
    onToken?: (delta: string) => void;
    /** AbortSignal — fires when tick budget is about to expire */
    signal?: AbortSignal;
}
interface LlmResponse {
    text: string | null;
    stopReason: "end_turn" | "tool_use" | "max_tokens" | "stop_sequence";
    toolCalls: Array<{
        id: string;
        name: string;
        input: unknown;
    }>;
    usage: {
        inputTokens: number;
        outputTokens: number;
    };
}
interface LlmClient {
    call(options: LlmCallOptions): Promise<LlmResponse>;
}
interface AnthropicClientOptions {
    apiKey?: string;
    baseURL?: string;
    maxRetries?: number;
}
/**
 * Anthropic client for claude-* models.
 * Uses the raw fetch API — no SDK dependency, works in Edge + serverless.
 *
 * @example
 * const llm = new AnthropicClient()  // reads ANTHROPIC_API_KEY from env
 *
 * const graph = defineGraph({ ..., llm })
 */
declare class AnthropicClient implements LlmClient {
    private readonly apiKey;
    private readonly baseURL;
    private readonly maxRetries;
    constructor(opts?: AnthropicClientOptions);
    call(options: LlmCallOptions): Promise<LlmResponse>;
    private _streamCall;
    private _blockingCall;
    private _fetch;
}

interface ContextConfig {
    /**
     * Max tokens in the message history before compression kicks in.
     * A rough estimate: 1 token ≈ 4 chars of text.
     * @default 60_000
     */
    maxHistoryTokens?: number;
    /**
     * Compression strategy.
     * @default 'sliding-window'
     */
    strategy?: "sliding-window" | "summarise" | "truncate";
    /**
     * Number of recent messages to keep when using sliding-window.
     * @default 20
     */
    windowSize?: number;
    /**
     * Always keep the first N messages (e.g. to preserve system context).
     * @default 1
     */
    keepFirst?: number;
}
/**
 * Rough token count from message content.
 * ~4 chars = 1 token — good enough for budget decisions.
 */
declare function estimateTokens(messages: LlmMessage[]): number;
declare class ContextManager {
    private readonly _config;
    constructor(config?: ContextConfig);
    /**
     * Check if the message history needs compression.
     */
    needsCompression(messages: LlmMessage[]): boolean;
    /**
     * Compress the message history using the configured strategy.
     * Returns the compressed messages + a summary of what was removed.
     */
    compress(messages: LlmMessage[], llm?: LlmClient, model?: string): Promise<{
        messages: LlmMessage[];
        summary: string;
        removedCount: number;
    }>;
    private _slidingWindow;
    private _truncate;
    private _summarise;
}

interface TenantPlan {
    /** Max cost per single agent run in USD. */
    maxCostPerRun?: number;
    /** Max tokens per single agent run. */
    maxTokensPerRun?: number;
    /** Max concurrent runs for this tenant. */
    maxConcurrentRuns?: number;
    /** What happens when budget is exceeded. */
    onBudgetExceeded?: "yield" | "abort";
}
interface TenantConfig {
    /**
     * Extract the tenant ID from the node context.
     * This is used to namespace all state and apply per-tenant limits.
     *
     * @example
     * isolationKey: (ctx) => ctx.metadata.tenantId as string
     */
    isolationKey: (ctx: NodeContext) => string;
    /**
     * Maximum concurrent runs per tenant.
     * Prevents one tenant from monopolizing your infrastructure.
     * @default 20
     */
    maxConcurrentRuns?: number;
    /**
     * Maximum cost per tenant per day in USD.
     * Applies across all runs for this tenant.
     * @default unlimited
     */
    maxCostPerDay?: number;
    /**
     * Named pricing plans — different limits per customer tier.
     * @example
     * plans: {
     *   free:       { maxCostPerRun: 0.05 },
     *   pro:        { maxCostPerRun: 0.50 },
     *   enterprise: { maxCostPerRun: 5.00 },
     * }
     */
    plans?: Record<string, TenantPlan>;
    /**
     * Extract the plan name for a given run.
     * Called before each run to determine which limits apply.
     *
     * @example
     * getPlan: (ctx) => ctx.metadata.plan as string ?? "free"
     */
    getPlan?: (ctx: NodeContext) => string;
}
/**
 * Manages tenant isolation, rate limiting, and per-tenant budgets.
 * Created once per graph, shared across all runs.
 */
declare class TenantManager {
    private readonly config;
    private readonly _activeCounts;
    private readonly _dailyCosts;
    constructor(config: TenantConfig);
    /**
     * Get the tenant ID for a run.
     */
    getTenantId(ctx: NodeContext): string;
    /**
     * Get the budget config for a specific tenant/plan.
     * Merges global budget with plan-specific overrides.
     */
    getBudgetForTenant(ctx: NodeContext, globalBudget: BudgetConfig): BudgetConfig;
    /**
     * Check if a tenant can start a new run.
     * Returns an error message if blocked, null if allowed.
     */
    checkConcurrency(tenantId: string): string | null;
    /**
     * Check daily cost limit for a tenant.
     */
    checkDailyCost(tenantId: string, estimatedCost: number): string | null;
    /** Track an active run starting. */
    incrementActive(tenantId: string): void;
    /** Track a run completing. */
    decrementActive(tenantId: string): void;
    /** Record cost for daily tracking. */
    recordCost(tenantId: string, cost: number): void;
    /** Get current stats for a tenant (useful for dashboards). */
    getStats(tenantId: string): TenantStats;
}
interface TenantStats {
    tenantId: string;
    activeRuns: number;
    todayCostUsd: number;
    limits: {
        maxConcurrentRuns: number;
        maxCostPerDay?: number;
    };
}

/**
 * Wraps any AgentStore to namespace all keys by tenantId.
 * Prevents cross-tenant data access at the storage layer.
 *
 * @example
 * const store = new TenantAwareStore(new VercelKVStore({ kv }), "acme-corp");
 * // All keys are prefixed: "acme-corp:run_123abc"
 */
declare class TenantAwareStore implements AgentStore {
    private readonly inner;
    private readonly tenantId;
    constructor(inner: AgentStore, tenantId: string);
    private _ns;
    get(runId: RunId): Promise<AgentCheckpoint | null>;
    set(runId: RunId, checkpoint: AgentCheckpoint, expectedVersion: number): Promise<void>;
    delete(runId: RunId): Promise<void>;
    list(options?: {
        tenantId?: string;
        status?: RunStatus;
        limit?: number;
    }): Promise<{
        checkpoints: AgentCheckpoint[];
    }>;
}

interface RunRecord {
    runId: string;
    graphId: string;
    status: "done" | "yielded" | "error" | "interrupted";
    startedAt: number;
    durationMs: number;
    totalSteps: number;
    totalTicks: number;
    totalTokens: number;
    estimatedCostUsd: number;
    tenantId?: string;
    metadata?: Record<string, unknown>;
    error?: string;
}
interface NodeRecord {
    runId: string;
    graphId: string;
    nodeId: string;
    nodeType: string;
    durationMs: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    contractViolations: number;
    recordedAt: number;
}
interface AnalyticsStore {
    recordRun(run: RunRecord): Promise<void>;
    recordNode(node: NodeRecord): Promise<void>;
    /** Query run-level stats */
    queryRuns(opts: QueryOptions): Promise<RunRecord[]>;
    /** Query node-level stats */
    queryNodes(opts: QueryOptions & {
        nodeId?: string;
    }): Promise<NodeRecord[]>;
}
interface QueryOptions {
    graphId?: string;
    from?: string | number;
    to?: string | number;
    tenantId?: string;
    limit?: number;
}
declare class MemoryAnalyticsStore implements AnalyticsStore {
    private _runs;
    private _nodes;
    recordRun(run: RunRecord): Promise<void>;
    recordNode(node: NodeRecord): Promise<void>;
    queryRuns(opts: QueryOptions): Promise<RunRecord[]>;
    queryNodes(opts: QueryOptions & {
        nodeId?: string;
    }): Promise<NodeRecord[]>;
    private _filter;
    /** Dev helper */
    clear(): void;
    get runCount(): number;
    get nodeCount(): number;
}
interface SupabaseClient {
    from(table: string): {
        insert(data: unknown): Promise<{
            error: unknown;
        }>;
        select(cols?: string): {
            eq(col: string, val: unknown): {
                gte(col: string, val: unknown): {
                    lte(col: string, val: unknown): {
                        limit(n: number): Promise<{
                            data: unknown[];
                            error: unknown;
                        }>;
                    };
                    limit(n: number): Promise<{
                        data: unknown[];
                        error: unknown;
                    }>;
                };
                limit(n: number): Promise<{
                    data: unknown[];
                    error: unknown;
                }>;
            };
            gte(col: string, val: unknown): {
                lte(col: string, val: unknown): {
                    limit(n: number): Promise<{
                        data: unknown[];
                        error: unknown;
                    }>;
                };
                limit(n: number): Promise<{
                    data: unknown[];
                    error: unknown;
                }>;
            };
            limit(n: number): Promise<{
                data: unknown[];
                error: unknown;
            }>;
            order(col: string, opts?: {
                ascending?: boolean;
            }): {
                limit(n: number): Promise<{
                    data: unknown[];
                    error: unknown;
                }>;
            };
        };
    };
}
interface SupabaseAnalyticsOptions {
    supabase: SupabaseClient;
    runsTable?: string;
    nodesTable?: string;
    /** If true, auto-creates tables if they don't exist via SQL RPC */
    autoCreate?: boolean;
}
/**
 * Production analytics store backed by Supabase.
 *
 * Required SQL (run once in Supabase SQL editor):
 *
 * create table if not exists layerless_runs (
 *   run_id           text primary key,
 *   graph_id         text,
 *   status           text,
 *   started_at       bigint,
 *   duration_ms      int,
 *   total_steps      int,
 *   total_ticks      int,
 *   total_tokens     int,
 *   estimated_cost   numeric,
 *   tenant_id        text,
 *   error            text,
 *   metadata         jsonb
 * );
 *
 * create table if not exists layerless_nodes (
 *   id                  bigserial primary key,
 *   run_id              text,
 *   graph_id            text,
 *   node_id             text,
 *   node_type           text,
 *   duration_ms         int,
 *   input_tokens        int,
 *   output_tokens       int,
 *   estimated_cost      numeric,
 *   contract_violations int default 0,
 *   recorded_at         bigint
 * );
 */
declare class SupabaseAnalyticsStore implements AnalyticsStore {
    private readonly sb;
    private readonly runs;
    private readonly nodes;
    constructor({ supabase, runsTable, nodesTable }: SupabaseAnalyticsOptions);
    recordRun(run: RunRecord): Promise<void>;
    recordNode(node: NodeRecord): Promise<void>;
    queryRuns(opts: QueryOptions): Promise<RunRecord[]>;
    queryNodes(opts: QueryOptions & {
        nodeId?: string;
    }): Promise<NodeRecord[]>;
}
declare class AnalyticsManager {
    private readonly store;
    private readonly graphId;
    constructor(store: AnalyticsStore, graphId: string);
    recordRun(run: Omit<RunRecord, "graphId">): Promise<void>;
    recordNode(node: Omit<NodeRecord, "graphId">): Promise<void>;
    /**
     * High-level summary of agent performance.
     * The single number that tells you if your agent is healthy.
     *
     * @example
     * const stats = await analytics.summary({ from: "2026-04-01" })
     * // {
     * //   totalRuns: 1240,
     * //   successRate: 0.97,
     * //   avgDurationMs: 1850,
     * //   p95DurationMs: 4200,
     * //   avgCostUsd: 0.00031,
     * //   totalCostUsd: 0.38,
     * //   avgTokens: 620,
     * //   errorCount: 37,
     * // }
     */
    summary(opts?: QueryOptions): Promise<AnalyticsSummary>;
    /**
     * Per-node breakdown — which nodes are slow? expensive? failing?
     *
     * @example
     * const nodes = await analytics.byNode({ from: "2026-04-01" })
     * // {
     * //   chat:           { runs: 892, avgDurationMs: 1200, avgCostUsd: 0.00028 },
     * //   generate_quote: { runs: 348, avgDurationMs: 45,   avgCostUsd: 0.00001 },
     * // }
     */
    byNode(opts?: QueryOptions): Promise<Record<string, NodeStats>>;
    /**
     * Cost breakdown — how much did each day/node cost?
     */
    costBreakdown(opts?: QueryOptions): Promise<CostBreakdown>;
    /**
     * Recent errors — for debugging production failures.
     * "What went wrong in the last hour?"
     */
    errors(opts?: QueryOptions & {
        limit?: number;
    }): Promise<RunRecord[]>;
}
interface AnalyticsSummary {
    totalRuns: number;
    successRate: number;
    avgDurationMs: number;
    p95DurationMs: number;
    avgCostUsd: number;
    totalCostUsd: number;
    avgTokens: number;
    errorCount: number;
}
interface NodeStats {
    runs: number;
    avgDurationMs: number;
    p95DurationMs: number;
    avgCostUsd: number;
    totalCostUsd: number;
    avgTokens: number;
    contractViolations: number;
}
interface CostBreakdown {
    totalUsd: number;
    dailyUsd: Record<string, number>;
    perNodeUsd: Record<string, number>;
}

declare const START: "__START__";
declare const END: "__END__";
type NodeId = string | typeof START | typeof END;
interface DirectEdge {
    type: "direct";
    from: string;
    to: NodeId;
}
interface ConditionalEdge<D extends StateSchemaDef> {
    type: "conditional";
    from: string;
    resolver: (state: Readonly<UserState<D>>) => NodeId | Promise<NodeId>;
}
/**
 * Fan-out edge — one node triggers multiple parallel nodes simultaneously.
 * All listed nodes run concurrently via Promise.all.
 */
interface ParallelEdge {
    type: "parallel";
    from: string;
    /** Node IDs to run in parallel. */
    to: string[];
}
/**
 * Merge edge — waits for all listed parallel nodes to finish,
 * then continues to the next node with merged state.
 */
interface MergeEdge {
    type: "merge";
    /** All parallel node IDs that must complete before continuing. */
    from: string[];
    to: NodeId;
}
type Edge<D extends StateSchemaDef> = DirectEdge | ConditionalEdge<D> | ParallelEdge | MergeEdge;
type IntentResetPolicy = "cancel-and-restart" | "yield-and-merge" | "ignore" | ((ctx: {
    runId: RunId;
    newInput: unknown;
}) => "cancel" | "merge" | "ignore");
type ContextPressurePolicy = "compress" | "truncate" | "error" | ((state: unknown) => unknown);
interface ReliabilityConfig {
    toolRetry?: {
        attempts: number;
        backoffMs?: number;
    };
    contextPressure?: ContextPressurePolicy;
    intentReset?: IntentResetPolicy;
    summaryNode?: string;
}
interface BudgetConfig {
    maxTokensPerRun?: number;
    maxCostPerRun?: number;
    maxCostPerTenant?: number;
    onBudgetExceeded?: "yield" | "abort" | "compress";
}
interface GraphConfig<D extends StateSchemaDef> {
    id: string;
    state: StateSchema<D>;
    llm?: LlmClient;
    store?: AgentStore;
    tickBudgetMs?: number;
    maxStepsPerTick?: number;
    maxTotalSteps?: number;
    reliability?: ReliabilityConfig;
    budget?: BudgetConfig;
    context?: ContextConfig;
    /** Agent memory store — enables ctx.memory in all nodes. */
    memoryStore?: AgentMemoryStore;
    /**
     * Registry of named sub-agent graphs that can be spawned via ctx.spawn().
     * Register sub-graphs before compiling the parent graph.
     */
    spawnRegistry?: SpawnRegistry;
    /**
     * Multi-tenant isolation — per-tenant cost caps, rate limits, plan-based budgets.
     * When set, all state is namespaced by tenant and limits are enforced per tenant.
     */
    tenant?: TenantConfig;
    /** Analytics store — zero-config observability. Data lives in your own DB. */
    analytics?: AnalyticsStore;
}
declare class CompiledGraph<D extends StateSchemaDef> {
    readonly id: string;
    readonly schema: StateSchema<D>;
    readonly store: AgentStore;
    readonly nodes: Map<string, CompiledNode<D>>;
    readonly edges: Edge<D>[];
    readonly tickBudgetMs: number;
    readonly maxStepsPerTick: number;
    readonly maxTotalSteps: number;
    readonly reliability: ReliabilityConfig;
    readonly budget: BudgetConfig;
    readonly llm: LlmClient | undefined;
    readonly context: ContextConfig;
    readonly memoryStore: AgentMemoryStore | undefined;
    readonly spawnRegistry: SpawnRegistry | undefined;
    readonly tenant: TenantConfig | undefined;
    readonly analytics: AnalyticsStore | undefined;
    constructor(id: string, schema: StateSchema<D>, store: AgentStore, nodes: Map<string, CompiledNode<D>>, edges: Edge<D>[], tickBudgetMs: number, maxStepsPerTick: number, maxTotalSteps: number, reliability: ReliabilityConfig, budget: BudgetConfig, llm: LlmClient | undefined, context: ContextConfig, memoryStore: AgentMemoryStore | undefined, spawnRegistry: SpawnRegistry | undefined, tenant: TenantConfig | undefined, analytics: AnalyticsStore | undefined);
    resolveNextNode(fromId: string, state: Readonly<UserState<D>>): Promise<NodeId | null>;
    /** Returns the parallel fan-out targets for a node, or null if not parallel. */
    getParallelTargets(fromId: string): string[] | null;
    /** Returns the merge target after all listed parallel nodes complete. */
    getMergeTarget(completedNodeIds: string[]): NodeId | null;
    getEntryNode(): string | null;
}
declare class GraphBuilder<D extends StateSchemaDef> {
    private readonly _config;
    private readonly _nodes;
    private readonly _edges;
    constructor(_config: GraphConfig<D>);
    addNode(node: CompiledNode<D>): this;
    addEdge(from: NodeId, to: NodeId): this;
    addConditionalEdge(from: string, resolver: (state: Readonly<UserState<D>>) => NodeId | Promise<NodeId>): this;
    /**
     * Fan-out: run multiple nodes in parallel after `from` completes.
     *
     * @example
     * graph
     *   .addEdge(START, "classify")
     *   .addParallelEdge("classify", ["researcher", "fact_checker"])
     *   .addMergeEdge(["researcher", "fact_checker"], "writer")
     *   .addEdge("writer", END)
     */
    addParallelEdge(from: NodeId, to: string[]): this;
    /**
     * Fan-in: after ALL listed parallel nodes complete, continue to `to`.
     * The state patches from all parallel nodes are merged before `to` runs.
     */
    addMergeEdge(from: string[], to: NodeId): this;
    compile(overrides?: Partial<GraphConfig<D>>): CompiledGraph<D>;
    private _validateEndpoint;
    private _validateGraph;
    private _getReachableNodes;
    private _productionChecklist;
}
declare function defineGraph<D extends StateSchemaDef>(config: GraphConfig<D>): GraphBuilder<D>;

interface SpawnOptions<D extends StateSchemaDef> {
    /**
     * Initial state for the sub-agent run.
     * Merged with the sub-graph's default state.
     */
    input?: Partial<UserState<D>>;
    /**
     * Consumer metadata passed to the sub-agent's NodeContext.
     * Defaults to inheriting the parent's metadata.
     */
    metadata?: Record<string, unknown>;
    /**
     * Hard cap on total LLM steps for this sub-agent run.
     * Overrides the sub-graph's maxTotalSteps.
     * @default 10
     */
    maxSteps?: number;
    /**
     * Tick budget for the sub-agent in ms.
     * Overrides the sub-graph's tickBudgetMs.
     * @default 30_000
     */
    tickBudgetMs?: number;
}
interface SpawnResult<D extends StateSchemaDef> {
    /** The sub-agent's final state. */
    state: UserState<D>;
    /** The sub-agent's runId — can be used to inspect the checkpoint. */
    runId: string;
    /** How many steps the sub-agent took. */
    totalSteps: number;
    /** How long the sub-agent ran in ms. */
    durationMs: number;
    /** Estimated cost of this sub-agent run in USD. */
    estimatedCostUsd: number;
    /** Whether the sub-agent completed or was cut short. */
    status: "done" | "yielded" | "error";
}
/**
 * A registry of named sub-agent graphs that can be spawned at runtime.
 * Register graphs by name, then call ctx.spawn("name", options).
 *
 * @example
 * const registry = new SpawnRegistry()
 * registry.register("researcher", researcherGraph)
 * registry.register("reviewer",   reviewerGraph)
 *
 * // In graph config:
 * defineGraph({ id: "orchestrator", state, spawnRegistry: registry, ... })
 */
declare class SpawnRegistry {
    private readonly _graphs;
    register<D extends StateSchemaDef>(name: string, graph: CompiledGraph<D>): this;
    get(name: string): CompiledGraph<StateSchemaDef> | null;
    has(name: string): boolean;
    list(): string[];
}
/**
 * The spawn function injected into NodeContext as ctx.spawn().
 * Runs a named sub-agent and returns its result.
 */
type SpawnFn = <D extends StateSchemaDef>(agentName: string, options?: SpawnOptions<D>) => Promise<SpawnResult<D>>;
/**
 * Build the ctx.spawn() function for a given execution context.
 * Called by the runner when constructing NodeContext.
 */
declare function createSpawnFn(registry: SpawnRegistry | undefined, parentStore: AgentStore, parentMem: AgentMemoryStore | undefined, parentMeta: Record<string, unknown>, depth: number, maxDepth: number): SpawnFn;

type ContractViolationPolicy = "interrupt" | "skip" | "retry" | "throw" | "log";
interface ContractClause<D extends StateSchemaDef> {
    /** The condition that must be true. */
    check: (state: Readonly<UserState<D>>, ctx: NodeContext) => boolean | Promise<boolean>;
    /** Human-readable message shown when violated. */
    message: string;
    /** Optional severity — default: "error" */
    severity?: "error" | "warning";
}
interface NodeContracts<D extends StateSchemaDef> {
    /**
     * Pre-conditions — checked BEFORE the node executes.
     * If any fail: the node is blocked from running.
     *
     * @example
     * pre: [
     *   { check: (s) => s.customer !== null,
     *     message: "Customer must be identified" },
     * ]
     */
    pre?: ContractClause<D>[];
    /**
     * Post-conditions — checked AFTER the node executes.
     * If any fail: the state patch is rolled back.
     *
     * @example
     * post: [
     *   { check: (s) => s.context.bookingComplete,
     *     message: "Booking must be confirmed" },
     * ]
     */
    post?: ContractClause<D>[];
    /**
     * Invariants — checked both before AND after execution.
     * These should always be true — if they break, something is seriously wrong.
     *
     * @example
     * invariants: [
     *   { check: (s) => (s.context.lastQuote?.discount_percent ?? 0) <= 20,
     *     message: "Discount cannot exceed 20%" },
     * ]
     */
    invariants?: ContractClause<D>[];
    /**
     * Cost ceiling for this node in USD.
     * If the node would exceed this, it's blocked.
     * @example maxCostUsd: 0.005
     */
    maxCostUsd?: number;
    /**
     * What to do when a contract is violated.
     * @default "interrupt"
     */
    onViolation?: ContractViolationPolicy;
    /**
     * Whether to run contracts in eval/test mode.
     * In eval mode: violations are logged but not enforced.
     * @default false
     */
    evalOnly?: boolean;
}
interface ContractViolation {
    nodeId: string;
    runId: string;
    when: "pre" | "post" | "invariant" | "cost";
    message: string;
    severity: "error" | "warning";
    policy: ContractViolationPolicy;
    /** Current state at time of violation */
    state: Record<string, unknown>;
    /** Timestamp */
    at: number;
}
interface ContractResult {
    /** Did all contracts pass? */
    passed: boolean;
    violations: ContractViolation[];
    /** Suggested action based on onViolation policy */
    action: ContractViolationPolicy | "pass";
}
/**
 * Run contract checks for a node.
 * Called by the executor before and after node execution.
 */
declare function checkContracts<D extends StateSchemaDef>(nodeId: string, contracts: NodeContracts<D>, state: Readonly<UserState<D>>, ctx: NodeContext, when: "pre" | "post" | "invariant", currentCostUsd?: number): Promise<ContractResult>;
interface EvalReport {
    nodeId: string;
    totalRuns: number;
    violations: ContractViolation[];
    passRate: number;
    /** Per-clause pass rates */
    clauseStats: Record<string, {
        passed: number;
        total: number;
        rate: number;
    }>;
}
/**
 * Aggregate eval results from multiple runs.
 * Use this to build your own eval reporting on top of contracts.
 */
declare function aggregateEvalResults(violations: ContractViolation[], totalRuns: number): EvalReport[];

interface VectorSearchResult {
    /** The text content of the retrieved chunk. */
    content: string;
    /** Similarity score (0-1, higher = more relevant). */
    score: number;
    /** Source metadata — document ID, URL, page number, etc. */
    metadata: Record<string, unknown>;
}
interface VectorStore {
    /**
     * Search for similar documents.
     * @param query   The search query (text — will be embedded automatically)
     * @param topK    Number of results to return
     * @param filter  Optional metadata filter
     */
    search(query: string, topK: number, filter?: Record<string, unknown>): Promise<VectorSearchResult[]>;
    /**
     * Optional: embed text (if the store handles embeddings internally).
     * Leave undefined if the store accepts text queries directly.
     */
    embed?: (text: string) => Promise<number[]>;
}
interface RagNodeDef<D extends StateSchemaDef> {
    type: "rag";
    /** The vector store to query. */
    vectorStore: VectorStore;
    /**
     * How many results to retrieve.
     * @default 5
     */
    topK?: number;
    /**
     * Extract the query string from current state.
     * Defaults to the last user message.
     */
    queryFrom?: (state: Readonly<UserState<D>>) => string;
    /**
     * Which state field to store the retrieved results in.
     * @default "context"
     */
    storeAs?: keyof UserState<D> & string;
    /**
     * Optional metadata filter passed to the vector store.
     * Use to filter by tenant, document type, date range, etc.
     */
    filter?: (state: Readonly<UserState<D>>, ctx: NodeContext) => Record<string, unknown>;
    /**
     * Format retrieved results into a string to inject into the LLM context.
     * @default joins content with "\n\n---\n\n"
     */
    format?: (results: VectorSearchResult[]) => string;
    /**
     * Minimum similarity score to include a result (0-1).
     * @default 0.5
     */
    minScore?: number;
    /** Runtime contracts — enforced before and after retrieval. */
    contracts?: NodeContracts<D>;
}
/**
 * Supabase pgvector adapter.
 * Uses your existing Supabase database — no extra service needed.
 * Requires the pgvector extension and an embeddings column.
 *
 * @example
 * // In Supabase SQL editor:
 * // create extension if not exists vector;
 * // create table documents (
 * //   id      bigserial primary key,
 * //   content text,
 * //   embedding vector(1536),
 * //   metadata jsonb
 * // );
 *
 * const store = new SupabaseVectorAdapter({
 *   supabase,
 *   table:         "documents",
 *   embeddingCol:  "embedding",
 *   contentCol:    "content",
 *   embeddingFn:   (text) => openai.embeddings.create({ input: text, model: "text-embedding-3-small" })
 *                             .then((r) => r.data[0].embedding),
 * })
 */
declare class SupabaseVectorAdapter implements VectorStore {
    private readonly opts;
    constructor(opts: {
        supabase: {
            rpc(fn: string, args: Record<string, unknown>): Promise<{
                data: unknown[];
                error: unknown;
            }>;
        };
        table: string;
        embeddingCol?: string;
        contentCol?: string;
        embeddingFn: (text: string) => Promise<number[]>;
        rpcFn?: string;
    });
    search(query: string, topK: number, filter?: Record<string, unknown>): Promise<VectorSearchResult[]>;
}
/**
 * Generic adapter for any Pinecone-compatible store.
 * Works with Pinecone, Weaviate, Qdrant, or any store with a query() method.
 *
 * @example
 * const store = new PineconeAdapter({
 *   index:       pinecone.index("my-index"),
 *   embeddingFn: (text) => openai.embeddings.create(...),
 * })
 */
declare class PineconeAdapter implements VectorStore {
    private readonly opts;
    constructor(opts: {
        index: {
            query(args: {
                vector: number[];
                topK: number;
                filter?: Record<string, unknown>;
                includeMetadata?: boolean;
            }): Promise<{
                matches: Array<{
                    id: string;
                    score: number;
                    metadata?: Record<string, unknown>;
                }>;
            }>;
        };
        embeddingFn: (text: string) => Promise<number[]>;
        contentField?: string;
    });
    search(query: string, topK: number, filter?: Record<string, unknown>): Promise<VectorSearchResult[]>;
}
/**
 * Execute a RAG node — retrieve context and store it in state.
 * Called by the runner executor when node.def.type === "rag".
 */
declare function executeRagNode<D extends StateSchemaDef>(def: RagNodeDef<D>, state: Readonly<UserState<D>>, ctx: NodeContext): Promise<{
    patch: Partial<UserState<D>>;
    results: VectorSearchResult[];
    queryUsed: string;
}>;
declare function defaultRagFormatter(results: VectorSearchResult[]): string;

/** Context object every node handler receives as its second argument. */
interface NodeContext {
    /** Stable ID for the current run — same across all ticks. */
    runId: RunId;
    /** Which tick this is (how many serverless invocations so far). */
    tickCount: number;
    /** How many total LLM steps taken across all ticks. */
    stepCount: number;
    /** AbortSignal — fired when the tick budget is about to expire. */
    signal: AbortSignal;
    /** Consumer-supplied metadata on the run (userId, tenantId, etc.). */
    metadata: Record<string, unknown>;
    /**
     * Agent memory — read/write persistent memories across runs.
     * @example
     * await ctx.memory.remember("last_topic", state.intent, { scope: "user", scopeId: ctx.metadata.userId as string })
     * const past = await ctx.memory.recall("last_topic", { scope: "user", scopeId: ctx.metadata.userId as string })
     */
    memory: MemoryManager;
    /**
     * Dynamically spawn a named sub-agent at runtime.
     * The sub-agent runs inline and returns its final state.
     *
     * @example
     * const research = await ctx.spawn("researcher", {
     *   input:    { topic: state.query },
     *   maxSteps: 10,
     * })
     * return { result: research.state.result }
     */
    spawn: SpawnFn;
}
interface ToolDef<TInput = any, TOutput = any> {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    handler: (input: TInput, ctx: NodeContext) => Promise<TOutput>;
    /** Retry policy — overrides graph-level reliability.toolRetry */
    retry?: {
        attempts: number;
        backoffMs?: number;
    };
}
interface DeterministicNodeDef<D extends StateSchemaDef> {
    type: "deterministic";
    /** Runtime contracts — pre/post conditions enforced at every execution. */
    contracts?: NodeContracts<D>;
    /**
     * Pure function — receives current state, returns a partial state update.
     * Must be fast and have no LLM calls.
     */
    execute: (state: Readonly<UserState<D>>, ctx: NodeContext) => Partial<UserState<D>> | Promise<Partial<UserState<D>>>;
}
type SupportedModel = `claude-${string}` | `gpt-${string}` | `gemini-${string}` | (string & Record<never, never>);
interface AiNodeDef<D extends StateSchemaDef> {
    type: "ai";
    model: SupportedModel;
    /** System prompt — can be a string or a function of current state. */
    system: string | ((state: Readonly<UserState<D>>) => string);
    tools?: ToolDef[];
    /** Max tool call + response cycles per tick (default: 5). */
    maxStepsPerTick?: number;
    /**
     * Runs before the LLM call — lets you inject extra messages or
     * mutate state before the model sees it.
     */
    prepare?: (state: Readonly<UserState<D>>, ctx: NodeContext) => Partial<UserState<D>> | Promise<Partial<UserState<D>>>;
    /**
     * Runs after the LLM finishes — extract structured data from results,
     * update state from tool outputs, etc.
     */
    onComplete?: (result: AiNodeResult, state: Readonly<UserState<D>>, ctx: NodeContext) => Partial<UserState<D>> | Promise<Partial<UserState<D>>>;
}
interface AiNodeResult {
    /** The final text response from the model (if any). */
    text: string | null;
    /** All tool calls + their results, in order. */
    toolResults: ToolCallResult[];
    /** How many steps (tool round-trips) were used. */
    stepsUsed: number;
    /** Whether we hit maxStepsPerTick before the model stopped. */
    yielded: boolean;
    /** Token usage for this node execution. */
    usage: {
        inputTokens: number;
        outputTokens: number;
    };
}
interface ToolCallResult {
    toolName: string;
    input: unknown;
    output: unknown;
    durationMs: number;
    error?: string;
}
interface InterruptNodeDef<D extends StateSchemaDef> {
    type: "interrupt";
    /** Runtime contracts — pre/post conditions enforced at every execution. */
    contracts?: NodeContracts<D>;
    /**
     * Called when the run reaches this node — emit a webhook,
     * send a notification, update a DB row, etc.
     * The run will sit at status "interrupted" until agent.resume() is called.
     */
    onInterrupt?: (state: Readonly<UserState<D>>, ctx: NodeContext) => void | Promise<void>;
}
type NodeDef<D extends StateSchemaDef> = DeterministicNodeDef<D> | AiNodeDef<D> | InterruptNodeDef<D> | RagNodeDef<D>;
/**
 * A named, compiled node — ready to be added to a graph.
 * Consumers get this back from defineNode() and pass it to graph.addNode().
 */
declare class CompiledNode<D extends StateSchemaDef> {
    readonly id: string;
    readonly def: NodeDef<D>;
    constructor(id: string, def: NodeDef<D>);
}
/**
 * Define a graph node.
 *
 * @example
 * const classify = defineNode('classify_intent', {
 *   type: 'deterministic',
 *   execute: async (state) => ({
 *     intent: state.messages.at(-1)?.content.includes('research')
 *       ? 'research' : 'chat',
 *   }),
 * })
 */
declare function defineNode<D extends StateSchemaDef>(id: string, def: NodeDef<D>): CompiledNode<D>;

interface GeminiClientOptions {
    apiKey?: string;
    baseURL?: string;
    maxRetries?: number;
}
declare class GeminiClient implements LlmClient {
    private readonly apiKey;
    private readonly baseURL;
    private readonly maxRetries;
    constructor(opts?: GeminiClientOptions);
    call(options: LlmCallOptions): Promise<LlmResponse>;
    private _blockingCall;
    private _streamCall;
    private _buildRequestBody;
    private _buildUrl;
    private _parseResponse;
}

interface OpenAIClientOptions {
    apiKey?: string;
    baseURL?: string;
    maxRetries?: number;
    /** Organisation ID — optional */
    orgId?: string;
}
declare class OpenAIClient implements LlmClient {
    private readonly apiKey;
    private readonly baseURL;
    private readonly maxRetries;
    private readonly orgId;
    constructor(opts?: OpenAIClientOptions);
    call(options: LlmCallOptions): Promise<LlmResponse>;
    private _blockingCall;
    private _streamCall;
    private _buildBody;
    private _parseResponse;
    private _fetch;
}

type Provider = "anthropic" | "gemini" | "openai";
interface CreateLlmClientOptions {
    /**
     * Explicitly set the provider.
     * If omitted, provider is inferred from `model` or from which API key
     * is present in environment variables.
     */
    provider?: Provider;
    /**
     * Model name — used to auto-detect the provider when `provider` is omitted.
     * e.g. "gemini-2.0-flash", "claude-sonnet-4-20250514", "gpt-4o"
     */
    model?: string;
    /** API key — falls back to environment variables if omitted. */
    apiKey?: string;
    /** Base URL override (useful for OpenAI-compatible APIs like Groq, Together). */
    baseURL?: string;
}
/**
 * Create the right LLM client automatically.
 *
 * Priority order for auto-detection (when provider not specified):
 *   1. Infer from model name
 *   2. Infer from which API key env var is set
 *   3. Throw a helpful error listing what's missing
 */
declare function createLlmClient(opts?: CreateLlmClientOptions): LlmClient;

interface ModelPricing {
    inputPer1M: number;
    outputPer1M: number;
}
declare function getPricing(model: string): ModelPricing;
declare function estimateCost(model: string, inputTokens: number, outputTokens: number): number;
interface NodeUsage {
    nodeId: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    stepCount: number;
    recordedAt: number;
}
declare class TokenBudget {
    private readonly _config;
    private _totalInput;
    private _totalOutput;
    private _totalCost;
    private _nodeUsages;
    constructor(config: BudgetConfig);
    record(nodeId: string, model: string, inputTokens: number, outputTokens: number, stepCount?: number): void;
    get totalInputTokens(): number;
    get totalOutputTokens(): number;
    get totalTokens(): number;
    get estimatedCostUsd(): number;
    get nodeUsages(): NodeUsage[];
    /** Formatted cost string e.g. "$0.0023" */
    get costString(): string;
    /**
     * Check if any budget limit is exceeded.
     * Returns the reason if exceeded, null if within budget.
     */
    checkLimits(): BudgetExceededReason | null;
    /**
     * Returns true if we're approaching a limit (within 20%).
     * Useful for deciding when to start compressing context.
     */
    isApproachingLimit(): boolean;
    snapshot(): BudgetSnapshot;
}
interface BudgetExceededReason {
    type: "tokens" | "cost";
    limit: number;
    current: number;
    message: string;
}
interface BudgetSnapshot {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    costString: string;
    nodeBreakdown: NodeUsage[];
    limits: {
        maxTokensPerRun?: number;
        maxCostPerRun?: number;
    };
}

/** A single LLM token streamed from an ai node. */
interface TokenEvent {
    type: "token";
    runId: RunId;
    nodeId: string;
    delta: string;
}
/** A node finished executing. */
interface NodeDoneEvent {
    type: "node:done";
    runId: RunId;
    nodeId: string;
    durationMs: number;
    /** Partial state update produced by this node. */
    statePatch: Record<string, unknown>;
}
/** A node was skipped because the tick budget was already exceeded. */
interface NodeSkippedEvent {
    type: "node:skipped";
    runId: RunId;
    nodeId: string;
    reason: "tick-budget" | "step-limit";
}
/**
 * The runner is yielding mid-run — hit the tick budget.
 * Caller must re-invoke (via queue, cron, etc.) to continue.
 */
interface YieldEvent {
    type: "yield";
    runId: RunId;
    checkpoint: AgentCheckpoint;
    /** Budget consumption at yield time. */
    budgetUsedPct: number;
    nextNode: string;
}
/** The run reached an interrupt node — waiting for agent.resume(). */
interface InterruptEvent {
    type: "interrupt";
    runId: RunId;
    nodeId: string;
    checkpoint: AgentCheckpoint;
}
/** The run completed successfully. */
interface DoneEvent {
    type: "done";
    runId: RunId;
    checkpoint: AgentCheckpoint;
    durationMs: number;
    totalSteps: number;
    totalTicks: number;
    budgetSnapshot?: BudgetSnapshot;
}
/** The run hit an unrecoverable error. */
interface ErrorEvent {
    type: "error";
    runId: RunId;
    error: Error;
    checkpoint: AgentCheckpoint | null;
    nodeId?: string;
}
/** Checkpoint was persisted to the store. */
interface CheckpointEvent {
    type: "checkpoint";
    runId: RunId;
    version: number;
    status: RunStatus;
}
type StreamEvent = TokenEvent | NodeDoneEvent | NodeSkippedEvent | YieldEvent | InterruptEvent | DoneEvent | ErrorEvent | CheckpointEvent;

interface StreamOptions<D extends StateSchemaDef> {
    /**
     * Pass an existing runId to resume a yielded or interrupted run.
     * Omit to start a fresh run.
     */
    runId?: RunId;
    /**
     * Initial user input — only needed on the first tick of a new run.
     * On resume ticks, omit this (state is loaded from the store).
     */
    input?: Partial<UserState<D>>;
    /**
     * Consumer-supplied metadata attached to the run (userId, tenantId, etc.).
     * Only applied on first tick — ignored on resume.
     */
    metadata?: Record<string, unknown>;
    /**
     * Called when the runner yields mid-run (hit tickBudgetMs).
     * Use this to enqueue a continuation — QStash, Inngest, a cron, etc.
     */
    onYield?: (event: YieldEvent) => void | Promise<void>;
    /**
     * Called when the run reaches END successfully.
     */
    onDone?: (event: DoneEvent) => void | Promise<void>;
    /**
     * Called on terminal errors.
     */
    onError?: (event: ErrorEvent) => void | Promise<void>;
}
declare class AgentRunner<D extends StateSchemaDef> {
    private readonly graph;
    constructor(graph: CompiledGraph<D>);
    /**
     * Run the agent graph for one serverless tick, yielding stream events.
     *
     * This is an async generator — callers use `for await (const event of ...)`.
     * The generator terminates when the run reaches END, yields, interrupts,
     * or errors — never exceeding tickBudgetMs.
     */
    stream(options?: StreamOptions<D>): AsyncGenerator<StreamEvent>;
    /**
     * Run to completion and return the final checkpoint.
     * Does not stream tokens — use stream() if you need those.
     */
    invoke(options?: StreamOptions<D>): Promise<AgentCheckpoint>;
    getSnapshot(runId: RunId): Promise<AgentCheckpoint>;
    private _loadOrCreate;
    private _handleIntentReset;
    private _resolveCurrentNode;
    private _makeContext;
    /** Persist the current checkpoint and emit a CheckpointEvent.
     *  Returns the version now stored (for callers to track). */
    private _persist;
    /** Yield mid-run — save next node into metadata so we can resume. */
    private _yield;
}
/**
 * Create a runner from a compiled graph.
 * This is what consumers call after graph.compile().
 *
 * @example
 * export const agent = createRunner(graph.compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 40 }))
 *
 * // In your route handler:
 * for await (const event of agent.stream({ input: { messages: [...] } })) {
 *   if (event.type === 'token') res.write(event.delta)
 *   if (event.type === 'yield') queue.enqueue({ runId: event.runId })
 *   if (event.type === 'done')  res.end()
 * }
 */
declare function createRunner<D extends StateSchemaDef>(graph: CompiledGraph<D>): AgentRunner<D>;

declare class TickBudget {
    private readonly _startMs;
    private readonly _budgetMs;
    private readonly _controller;
    /** Steps taken within this tick (resets each invocation). */
    private _stepsThisTick;
    constructor(budgetMs: number);
    get signal(): AbortSignal;
    get elapsedMs(): number;
    get remainingMs(): number;
    get stepsThisTick(): number;
    /**
     * Returns true when we should yield — either the wall-clock budget is
     * exhausted or we've taken too many steps within this tick.
     */
    exceeded(maxStepsPerTick: number): boolean;
    /**
     * Signal the AbortController so any in-progress async work can clean up.
     * Called by the runner just before yielding.
     */
    abort(): void;
    /** Increment step counter — called after each node execution. */
    recordStep(): void;
    /** Percentage of budget consumed — useful for logging + dev server. */
    usagePercent(): number;
}

type Platform = "vercel-serverless" | "vercel-pro" | "aws-lambda" | "railway" | "render" | "fly" | "cloudflare-workers" | "local" | "unknown";
/**
 * Detect the current hosting platform from environment variables.
 */
declare function detectPlatform(): Platform;
/**
 * Returns the recommended tickBudgetMs for the current platform.
 * Use this instead of hardcoding a value — it works everywhere.
 *
 * @example
 * .compile({
 *   store,
 *   tickBudgetMs: platformBudget(),
 *   maxTotalSteps: 20,
 * })
 *
 * Platform budgets:
 *   Vercel Serverless  → 25,000ms  (5s before 30s limit)
 *   Vercel Pro         → 55,000ms  (5s before 60s limit)
 *   AWS Lambda default → 25,000ms  (reads TIMEOUT env var if set)
 *   Railway            → 300,000ms (5 minutes — no platform limit)
 *   Render             → 300,000ms (5 minutes — no platform limit)
 *   Fly.io             → 300,000ms (5 minutes — no platform limit)
 *   Local dev          → 300,000ms (5 minutes)
 *   Unknown            → 25,000ms  (safe default)
 */
declare function platformBudget(): number;

export { type AgentCheckpoint, type AgentMemoryStore, AgentRunner, type AgentStore, type AiNodeDef, type AiNodeResult, AnalyticsManager, type AnalyticsStore, type AnalyticsSummary, AnthropicClient, type AnyField, type AnyValueField, type BudgetConfig, type BudgetExceededReason, type BudgetSnapshot, type CheckpointEvent, CompiledGraph, CompiledNode, type ConditionalEdge, type ContextConfig, ContextManager, type ContextPressurePolicy, type ContractClause, type ContractResult, type ContractViolation, type ContractViolationPolicy, type CostBreakdown, type CreateLlmClientOptions, type DeterministicNodeDef, type DirectEdge, type DoneEvent, END, type Edge, type ErrorEvent, type EvalReport, GeminiClient, type GeminiClientOptions, GraphBuilder, type GraphConfig, type InferState, type IntentResetPolicy, type InternalField, type InterruptEvent, type InterruptNodeDef, KVMemoryStore, type KVMemoryStoreOptions, type LlmCallOptions, type LlmClient, type LlmContentBlock, type LlmMessage, type LlmResponse, MemoryAnalyticsStore, type MemoryEntry, MemoryManager, MemoryMemoryStore, type MemoryScope, MemoryStore, type MergeEdge, MissingConfigError, type NodeContext, type NodeContracts, type NodeDef, type NodeDoneEvent, type NodeId, type NodeRecord, type NodeSkippedEvent, type NodeStats, type NodeUsage, OpenAIClient, type OpenAIClientOptions, OptimisticLockError, type ParallelEdge, PineconeAdapter, type Platform, type Provider, type QueryOptions, type RagNodeDef, type RecallOptions, type Reducer, type ReliabilityConfig, type RememberOptions, type RunId, RunNotFoundError, type RunRecord, type RunStatus, START, type SpawnFn, type SpawnOptions, SpawnRegistry, type SpawnResult, StateManager, StateSchema, type StateSchemaDef, type StreamEvent, type StreamOptions, SupabaseAnalyticsStore, SupabaseVectorAdapter, type SupportedModel, TenantAwareStore, type TenantConfig, TenantManager, type TenantPlan, type TenantStats, TickBudget, TokenBudget, type TokenEvent, type ToolCallResult, type ToolDef, type UserState, type ValueField, type VectorSearchResult, type VectorStore, VercelKVStore, type VercelKVStoreOptions, type YieldEvent, aggregateEvalResults, bumpVersion, checkContracts, createInitialCheckpoint, createLlmClient, createRunner, createSpawnFn, dedupeReducer, defaultRagFormatter, defineGraph, defineNode, defineState, detectPlatform, estimateCost, estimateTokens, executeRagNode, getPricing, makeRunId, mergeReducer, messagesReducer, platformBudget, replaceReducer, withRetryOnLock };
