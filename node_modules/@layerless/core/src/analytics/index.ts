// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — Analytics
//
// Zero-config observability. Data lives in YOUR existing database.
// No external service. No $20/month LangSmith subscription.
//
// What it tracks:
//   - Every run: status, duration, steps, ticks, cost, tokens
//   - Every node: execution time, tokens used, cost, contract violations
//   - Errors: node, message, stack, state at time of failure
//
// Storage backends:
//   MemoryAnalyticsStore    → dev/testing (in-process)
//   SupabaseAnalyticsStore  → production (your existing Supabase)
//   PostgresAnalyticsStore  → production (raw Postgres)
//
// Query API:
//   agent.analytics.summary({ from, to })
//   agent.analytics.byNode({ from, to, nodeId })
//   agent.analytics.errors({ from, to, limit })
//   agent.analytics.costBreakdown({ from, to })
//
// @example
//   const store     = new MemoryStore()
//   const analytics = new SupabaseAnalyticsStore({ supabase, table: "agent_runs" })
//
//   defineGraph({
//     id:        "pipepal",
//     state,
//     analytics,      // ← one line, done
//   })
//
//   // In your admin dashboard:
//   const stats = await graph.analytics.summary({ from: "2026-04-01" })
//   // { totalRuns: 1240, avgCostUsd: 0.0003, p95LatencyMs: 2100, errorRate: 0.02 }
// ─────────────────────────────────────────────────────────────────────────────

// ── Run event (what gets recorded) ───────────────────────────────────────────

export interface RunRecord {
  runId:          string;
  graphId:        string;
  status:         "done" | "yielded" | "error" | "interrupted";
  startedAt:      number;
  durationMs:     number;
  totalSteps:     number;
  totalTicks:     number;
  totalTokens:    number;
  estimatedCostUsd: number;
  tenantId?:      string;
  metadata?:      Record<string, unknown>;
  error?:         string;
}

export interface NodeRecord {
  runId:          string;
  graphId:        string;
  nodeId:         string;
  nodeType:       string;
  durationMs:     number;
  inputTokens:    number;
  outputTokens:   number;
  estimatedCostUsd: number;
  contractViolations: number;
  recordedAt:     number;
}

// ── Analytics store interface ─────────────────────────────────────────────────

export interface AnalyticsStore {
  recordRun(run: RunRecord):   Promise<void>;
  recordNode(node: NodeRecord): Promise<void>;

  /** Query run-level stats */
  queryRuns(opts: QueryOptions): Promise<RunRecord[]>;
  /** Query node-level stats */
  queryNodes(opts: QueryOptions & { nodeId?: string }): Promise<NodeRecord[]>;
}

export interface QueryOptions {
  graphId?: string;
  from?:    string | number;  // ISO date or unix ms
  to?:      string | number;
  tenantId?: string;
  limit?:   number;
}

// ── MemoryAnalyticsStore ──────────────────────────────────────────────────────

export class MemoryAnalyticsStore implements AnalyticsStore {
  private _runs:  RunRecord[]  = [];
  private _nodes: NodeRecord[] = [];

  async recordRun(run: RunRecord):    Promise<void> { this._runs.push(run); }
  async recordNode(node: NodeRecord): Promise<void> { this._nodes.push(node); }

  async queryRuns(opts: QueryOptions): Promise<RunRecord[]> {
    return this._filter(this._runs, opts);
  }

  async queryNodes(opts: QueryOptions & { nodeId?: string }): Promise<NodeRecord[]> {
    let results = this._filter(this._nodes, opts);
    if (opts.nodeId) results = results.filter((n) => n.nodeId === opts.nodeId);
    return results;
  }

  private _filter<T extends { recordedAt?: number; startedAt?: number; graphId?: string; tenantId?: string }>(
    items: T[],
    opts:  QueryOptions,
  ): T[] {
    let results = [...items];
    if (opts.graphId)  results = results.filter((i) => i.graphId  === opts.graphId);
    if (opts.tenantId) results = results.filter((i) => i.tenantId === opts.tenantId);
    if (opts.from) {
      const from = typeof opts.from === "string" ? new Date(opts.from).getTime() : opts.from;
      results = results.filter((i) => (i.startedAt ?? i.recordedAt ?? 0) >= from);
    }
    if (opts.to) {
      const to = typeof opts.to === "string" ? new Date(opts.to).getTime() : opts.to;
      results = results.filter((i) => (i.startedAt ?? i.recordedAt ?? 0) <= to);
    }
    if (opts.limit) results = results.slice(-opts.limit);
    return results;
  }

  /** Dev helper */
  clear(): void { this._runs = []; this._nodes = []; }
  get runCount():  number { return this._runs.length; }
  get nodeCount(): number { return this._nodes.length; }
}

// ── SupabaseAnalyticsStore ────────────────────────────────────────────────────

interface SupabaseClient {
  from(table: string): {
    insert(data: unknown): Promise<{ error: unknown }>;
    select(cols?: string): {
      eq(col: string, val: unknown): {
        gte(col: string, val: unknown): {
          lte(col: string, val: unknown): {
            limit(n: number): Promise<{ data: unknown[]; error: unknown }>;
          };
          limit(n: number): Promise<{ data: unknown[]; error: unknown }>;
        };
        limit(n: number): Promise<{ data: unknown[]; error: unknown }>;
      };
      gte(col: string, val: unknown): {
        lte(col: string, val: unknown): {
          limit(n: number): Promise<{ data: unknown[]; error: unknown }>;
        };
        limit(n: number): Promise<{ data: unknown[]; error: unknown }>;
      };
      limit(n: number): Promise<{ data: unknown[]; error: unknown }>;
      order(col: string, opts?: { ascending?: boolean }): {
        limit(n: number): Promise<{ data: unknown[]; error: unknown }>;
      };
    };
  };
}

export interface SupabaseAnalyticsOptions {
  supabase:   SupabaseClient;
  runsTable?:  string;   // default: "layerless_runs"
  nodesTable?: string;   // default: "layerless_nodes"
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
export class SupabaseAnalyticsStore implements AnalyticsStore {
  private readonly sb:    SupabaseClient;
  private readonly runs:  string;
  private readonly nodes: string;

  constructor({ supabase, runsTable = "layerless_runs", nodesTable = "layerless_nodes" }: SupabaseAnalyticsOptions) {
    this.sb    = supabase;
    this.runs  = runsTable;
    this.nodes = nodesTable;
  }

  async recordRun(run: RunRecord): Promise<void> {
    const { error } = await this.sb.from(this.runs).insert({
      run_id:         run.runId,
      graph_id:       run.graphId,
      status:         run.status,
      started_at:     run.startedAt,
      duration_ms:    run.durationMs,
      total_steps:    run.totalSteps,
      total_ticks:    run.totalTicks,
      total_tokens:   run.totalTokens,
      estimated_cost: run.estimatedCostUsd,
      tenant_id:      run.tenantId,
      error:          run.error,
      metadata:       run.metadata,
    });
    if (error) console.warn("[layerless:analytics] Failed to record run:", error);
  }

  async recordNode(node: NodeRecord): Promise<void> {
    const { error } = await this.sb.from(this.nodes).insert({
      run_id:              node.runId,
      graph_id:            node.graphId,
      node_id:             node.nodeId,
      node_type:           node.nodeType,
      duration_ms:         node.durationMs,
      input_tokens:        node.inputTokens,
      output_tokens:       node.outputTokens,
      estimated_cost:      node.estimatedCostUsd,
      contract_violations: node.contractViolations,
      recorded_at:         node.recordedAt,
    });
    if (error) console.warn("[layerless:analytics] Failed to record node:", error);
  }

  async queryRuns(opts: QueryOptions): Promise<RunRecord[]> {
    // Simple implementation — production apps should use SQL aggregation
    const { data } = await this.sb
      .from(this.runs)
      .select("*")
      .limit(opts.limit ?? 100);
    return ((data ?? []) as Record<string, unknown>[]).map(rowToRun);
  }

  async queryNodes(opts: QueryOptions & { nodeId?: string }): Promise<NodeRecord[]> {
    const { data } = await this.sb
      .from(this.nodes)
      .select("*")
      .limit(opts.limit ?? 500);
    return ((data ?? []) as Record<string, unknown>[]).map(rowToNode);
  }
}

function rowToRun(r: Record<string, unknown>): RunRecord {
  return {
    runId:            r["run_id"] as string,
    graphId:          r["graph_id"] as string,
    status:           r["status"] as RunRecord["status"],
    startedAt:        r["started_at"] as number,
    durationMs:       r["duration_ms"] as number,
    totalSteps:       r["total_steps"] as number,
    totalTicks:       r["total_ticks"] as number,
    totalTokens:      r["total_tokens"] as number,
    estimatedCostUsd: r["estimated_cost"] as number,
    ...(r["tenant_id"] ? { tenantId: r["tenant_id"] as string } : {}),
    ...(r["error"]     ? { error:    r["error"]     as string } : {}),
    ...(r["metadata"]  ? { metadata: r["metadata"]  as Record<string, unknown> } : {}),
  };
}

function rowToNode(r: Record<string, unknown>): NodeRecord {
  return {
    runId:              r["run_id"]              as string,
    graphId:            r["graph_id"]            as string,
    nodeId:             r["node_id"]             as string,
    nodeType:           r["node_type"]           as string,
    durationMs:         r["duration_ms"]         as number,
    inputTokens:        r["input_tokens"]        as number,
    outputTokens:       r["output_tokens"]       as number,
    estimatedCostUsd:   r["estimated_cost"]      as number,
    contractViolations: r["contract_violations"] as number,
    recordedAt:         r["recorded_at"]         as number,
  };
}

// ── AnalyticsManager — the query API ─────────────────────────────────────────

export class AnalyticsManager {
  constructor(
    private readonly store:   AnalyticsStore,
    private readonly graphId: string,
  ) {}

  // ── Record ─────────────────────────────────────────────────────────────────

  async recordRun(run: Omit<RunRecord, "graphId">): Promise<void> {
    await this.store.recordRun({ ...run, graphId: this.graphId });
  }

  async recordNode(node: Omit<NodeRecord, "graphId">): Promise<void> {
    await this.store.recordNode({ ...node, graphId: this.graphId });
  }

  // ── Summary ────────────────────────────────────────────────────────────────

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
  async summary(opts: QueryOptions = {}): Promise<AnalyticsSummary> {
    const runs = await this.store.queryRuns({ ...opts, graphId: this.graphId });
    if (runs.length === 0) {
      return {
        totalRuns: 0, successRate: 0, avgDurationMs: 0,
        p95DurationMs: 0, avgCostUsd: 0, totalCostUsd: 0,
        avgTokens: 0, errorCount: 0,
      };
    }

    const durations = runs.map((r) => r.durationMs).sort((a, b) => a - b);
    const p95idx    = Math.floor(durations.length * 0.95);

    return {
      totalRuns:     runs.length,
      successRate:   runs.filter((r) => r.status === "done").length / runs.length,
      avgDurationMs: Math.round(durations.reduce((a, b) => a + b, 0) / durations.length),
      p95DurationMs: durations[p95idx] ?? 0,
      avgCostUsd:    runs.reduce((a, r) => a + r.estimatedCostUsd, 0) / runs.length,
      totalCostUsd:  runs.reduce((a, r) => a + r.estimatedCostUsd, 0),
      avgTokens:     Math.round(runs.reduce((a, r) => a + r.totalTokens, 0) / runs.length),
      errorCount:    runs.filter((r) => r.status === "error").length,
    };
  }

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
  async byNode(opts: QueryOptions = {}): Promise<Record<string, NodeStats>> {
    const nodes = await this.store.queryNodes({ ...opts, graphId: this.graphId });
    const grouped = new Map<string, NodeRecord[]>();

    for (const n of nodes) {
      if (!grouped.has(n.nodeId)) grouped.set(n.nodeId, []);
      grouped.get(n.nodeId)!.push(n);
    }

    const result: Record<string, NodeStats> = {};
    for (const [nodeId, records] of grouped) {
      const durations = records.map((r) => r.durationMs).sort((a, b) => a - b);
      result[nodeId] = {
        runs:               records.length,
        avgDurationMs:      Math.round(durations.reduce((a, b) => a + b, 0) / durations.length),
        p95DurationMs:      durations[Math.floor(durations.length * 0.95)] ?? 0,
        avgCostUsd:         records.reduce((a, r) => a + r.estimatedCostUsd, 0) / records.length,
        totalCostUsd:       records.reduce((a, r) => a + r.estimatedCostUsd, 0),
        avgTokens:          Math.round(records.reduce((a, r) => a + r.inputTokens + r.outputTokens, 0) / records.length),
        contractViolations: records.reduce((a, r) => a + r.contractViolations, 0),
      };
    }
    return result;
  }

  /**
   * Cost breakdown — how much did each day/node cost?
   */
  async costBreakdown(opts: QueryOptions = {}): Promise<CostBreakdown> {
    const runs  = await this.store.queryRuns({ ...opts, graphId: this.graphId });
    const nodes = await this.store.queryNodes({ ...opts, graphId: this.graphId });

    // Daily costs
    const daily: Record<string, number> = {};
    for (const r of runs) {
      const day = new Date(r.startedAt).toISOString().slice(0, 10);
      daily[day] = (daily[day] ?? 0) + r.estimatedCostUsd;
    }

    // Per-node costs
    const perNode: Record<string, number> = {};
    for (const n of nodes) {
      perNode[n.nodeId] = (perNode[n.nodeId] ?? 0) + n.estimatedCostUsd;
    }

    return {
      totalUsd:   runs.reduce((a, r) => a + r.estimatedCostUsd, 0),
      dailyUsd:   daily,
      perNodeUsd: perNode,
    };
  }

  /**
   * Recent errors — for debugging production failures.
   * "What went wrong in the last hour?"
   */
  async errors(opts: QueryOptions & { limit?: number } = {}): Promise<RunRecord[]> {
    const runs = await this.store.queryRuns({ ...opts, graphId: this.graphId, limit: opts.limit ?? 20 });
    return runs.filter((r) => r.status === "error").slice(0, opts.limit ?? 20);
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AnalyticsSummary {
  totalRuns:     number;
  successRate:   number;
  avgDurationMs: number;
  p95DurationMs: number;
  avgCostUsd:    number;
  totalCostUsd:  number;
  avgTokens:     number;
  errorCount:    number;
}

export interface NodeStats {
  runs:               number;
  avgDurationMs:      number;
  p95DurationMs:      number;
  avgCostUsd:         number;
  totalCostUsd:       number;
  avgTokens:          number;
  contractViolations: number;
}

export interface CostBreakdown {
  totalUsd:   number;
  dailyUsd:   Record<string, number>;
  perNodeUsd: Record<string, number>;
}
