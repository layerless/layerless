// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — defineGraph + compile()
// v0.8: adds parallel fan-out/fan-in edges
// ─────────────────────────────────────────────────────────────────────────────

import {
  type AgentStore,
  type StateSchemaDef,
  type UserState,
  type RunId,
  MissingConfigError,
  StateSchema,
} from "../types/index.js";
import type { CompiledNode } from "../node/index.js";
import type { LlmClient }    from "../llm/client.js";
import type { ContextConfig } from "../context/context-manager.js";
import type { AgentMemoryStore } from "../memory/store.js";
import type { SpawnRegistry }  from "../spawn/index.js";
import type { TenantConfig }    from "../tenant/index.js";
import type { AnalyticsStore }  from "../analytics/index.js";

// ── Sentinels ─────────────────────────────────────────────────────────────────

export const START = "__START__" as const;
export const END   = "__END__"   as const;
export type NodeId = string | typeof START | typeof END;

// ── Edge types ────────────────────────────────────────────────────────────────

export interface DirectEdge {
  type: "direct";
  from: string;
  to:   NodeId;
}

export interface ConditionalEdge<D extends StateSchemaDef> {
  type:     "conditional";
  from:     string;
  resolver: (state: Readonly<UserState<D>>) => NodeId | Promise<NodeId>;
}

/**
 * Fan-out edge — one node triggers multiple parallel nodes simultaneously.
 * All listed nodes run concurrently via Promise.all.
 */
export interface ParallelEdge {
  type:  "parallel";
  from:  string;
  /** Node IDs to run in parallel. */
  to:    string[];
}

/**
 * Merge edge — waits for all listed parallel nodes to finish,
 * then continues to the next node with merged state.
 */
export interface MergeEdge {
  type:    "merge";
  /** All parallel node IDs that must complete before continuing. */
  from:    string[];
  to:      NodeId;
}

export type Edge<D extends StateSchemaDef> =
  | DirectEdge
  | ConditionalEdge<D>
  | ParallelEdge
  | MergeEdge;

// ── Reliability ───────────────────────────────────────────────────────────────

export type IntentResetPolicy =
  | "cancel-and-restart"
  | "yield-and-merge"
  | "ignore"
  | ((ctx: { runId: RunId; newInput: unknown }) => "cancel" | "merge" | "ignore");

export type ContextPressurePolicy =
  | "compress"
  | "truncate"
  | "error"
  | ((state: unknown) => unknown);

export interface ReliabilityConfig {
  toolRetry?:       { attempts: number; backoffMs?: number };
  contextPressure?: ContextPressurePolicy;
  intentReset?:     IntentResetPolicy;
  summaryNode?:     string;
}

// ── Budget ────────────────────────────────────────────────────────────────────

export interface BudgetConfig {
  maxTokensPerRun?:  number;
  maxCostPerRun?:    number;
  maxCostPerTenant?: number;
  onBudgetExceeded?: "yield" | "abort" | "compress";
}

// ── Graph config ──────────────────────────────────────────────────────────────

export interface GraphConfig<D extends StateSchemaDef> {
  id:               string;
  state:            StateSchema<D>;
  llm?:             LlmClient;
  store?:           AgentStore;
  tickBudgetMs?:    number;
  maxStepsPerTick?: number;
  maxTotalSteps?:   number;
  reliability?:     ReliabilityConfig;
  budget?:          BudgetConfig;
  context?:         ContextConfig;
  /** Agent memory store — enables ctx.memory in all nodes. */
  memoryStore?:     AgentMemoryStore;
  /**
   * Registry of named sub-agent graphs that can be spawned via ctx.spawn().
   * Register sub-graphs before compiling the parent graph.
   */
  spawnRegistry?:   SpawnRegistry;
  /**
   * Multi-tenant isolation — per-tenant cost caps, rate limits, plan-based budgets.
   * When set, all state is namespaced by tenant and limits are enforced per tenant.
   */
  tenant?:          TenantConfig;
  /** Analytics store — zero-config observability. Data lives in your own DB. */
  analytics?:       AnalyticsStore;
}

// ── CompiledGraph ─────────────────────────────────────────────────────────────

export class CompiledGraph<D extends StateSchemaDef> {
  constructor(
    public readonly id:              string,
    public readonly schema:          StateSchema<D>,
    public readonly store:           AgentStore,
    public readonly nodes:           Map<string, CompiledNode<D>>,
    public readonly edges:           Edge<D>[],
    public readonly tickBudgetMs:    number,
    public readonly maxStepsPerTick: number,
    public readonly maxTotalSteps:   number,
    public readonly reliability:     ReliabilityConfig,
    public readonly budget:          BudgetConfig,
    public readonly llm:             LlmClient | undefined,
    public readonly context:         ContextConfig,
    public readonly memoryStore:     AgentMemoryStore | undefined,
    public readonly spawnRegistry:   SpawnRegistry | undefined,
    public readonly tenant:          TenantConfig | undefined,
    public readonly analytics:       AnalyticsStore | undefined,
  ) {}

  // ── Edge resolution ──────────────────────────────────────────────────────

  async resolveNextNode(
    fromId: string,
    state:  Readonly<UserState<D>>,
  ): Promise<NodeId | null> {
    for (const edge of this.edges) {
      if (edge.type === "direct"      && edge.from === fromId) return edge.to;
      if (edge.type === "conditional" && edge.from === fromId) return await edge.resolver(state);
      // parallel + merge are handled separately by the runner
    }
    return null;
  }

  /** Returns the parallel fan-out targets for a node, or null if not parallel. */
  getParallelTargets(fromId: string): string[] | null {
    const edge = this.edges.find(
      (e): e is ParallelEdge => e.type === "parallel" && e.from === fromId,
    );
    return edge?.to ?? null;
  }

  /** Returns the merge target after all listed parallel nodes complete. */
  getMergeTarget(completedNodeIds: string[]): NodeId | null {
    for (const edge of this.edges) {
      if (edge.type !== "merge") continue;
      const allDone = edge.from.every((id) => completedNodeIds.includes(id));
      if (allDone) return edge.to;
    }
    return null;
  }

  getEntryNode(): string | null {
    // Check direct edge from START
    const directStart = this.edges.find(
      (e): e is DirectEdge => e.type === "direct" && e.from === START,
    );
    if (directStart) return directStart.to as string;

    // Check parallel fan-out from START
    const parallelStart = this.edges.find(
      (e): e is ParallelEdge => e.type === "parallel" && e.from === START,
    );
    if (parallelStart) return `__parallel__:${parallelStart.to.join(",")}`;

    return null;
  }
}

// ── GraphBuilder ──────────────────────────────────────────────────────────────

export class GraphBuilder<D extends StateSchemaDef> {
  private readonly _nodes  = new Map<string, CompiledNode<D>>();
  private readonly _edges: Edge<D>[] = [];

  constructor(private readonly _config: GraphConfig<D>) {}

  addNode(node: CompiledNode<D>): this {
    if (this._nodes.has(node.id)) {
      throw new Error(`GraphBuilder: node "${node.id}" already added to graph "${this._config.id}"`);
    }
    this._nodes.set(node.id, node);
    return this;
  }

  addEdge(from: NodeId, to: NodeId): this {
    this._validateEndpoint(from, "from");
    this._validateEndpoint(to,   "to");
    if (from === END) throw new Error("GraphBuilder: END cannot have outgoing edges");
    this._edges.push({ type: "direct", from: from as string, to });
    return this;
  }

  addConditionalEdge(
    from:     string,
    resolver: (state: Readonly<UserState<D>>) => NodeId | Promise<NodeId>,
  ): this {
    if (!this._nodes.has(from) && from !== START) {
      throw new Error(`GraphBuilder: conditional edge source "${from}" not found`);
    }
    this._edges.push({ type: "conditional", from, resolver });
    return this;
  }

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
  addParallelEdge(from: NodeId, to: string[]): this {
    if (from !== START && !this._nodes.has(from as string)) {
      throw new Error(`GraphBuilder: parallel edge source "${String(from)}" not found`);
    }
    for (const nodeId of to) {
      if (!this._nodes.has(nodeId)) {
        throw new Error(`GraphBuilder: parallel edge target "${nodeId}" not found — call addNode() first`);
      }
    }
    if (to.length < 2) {
      throw new Error("GraphBuilder: addParallelEdge requires at least 2 target nodes");
    }
    this._edges.push({ type: "parallel", from: from as string, to });
    return this;
  }

  /**
   * Fan-in: after ALL listed parallel nodes complete, continue to `to`.
   * The state patches from all parallel nodes are merged before `to` runs.
   */
  addMergeEdge(from: string[], to: NodeId): this {
    for (const nodeId of from) {
      if (!this._nodes.has(nodeId)) {
        throw new Error(`GraphBuilder: merge edge source "${nodeId}" not found`);
      }
    }
    this._validateEndpoint(to, "to");
    this._edges.push({ type: "merge", from, to });
    return this;
  }

  compile(overrides: Partial<GraphConfig<D>> = {}): CompiledGraph<D> {
    const cfg: GraphConfig<D> = { ...this._config, ...overrides };

    if (!cfg.store)         throw new MissingConfigError("store");
    if (!cfg.tickBudgetMs)  throw new MissingConfigError("tickBudgetMs");
    if (!cfg.maxTotalSteps) throw new MissingConfigError("maxTotalSteps");

    this._validateGraph();
    this._productionChecklist(cfg);

    return new CompiledGraph(
      cfg.id,
      cfg.state,
      cfg.store,
      new Map(this._nodes),
      [...this._edges],
      cfg.tickBudgetMs,
      cfg.maxStepsPerTick ?? 5,
      cfg.maxTotalSteps,
      cfg.reliability ?? {},
      cfg.budget ?? {},
      cfg.llm,
      cfg.context ?? {},
      cfg.memoryStore,
      cfg.spawnRegistry,
      cfg.tenant,
      cfg.analytics,
    );
  }

  private _validateEndpoint(id: NodeId, role: string): void {
    if (id === START || id === END) return;
    if (!this._nodes.has(id as string)) {
      throw new Error(`GraphBuilder: edge ${role} "${String(id)}" not found — call addNode() first`);
    }
  }

  private _validateGraph(): void {
    if (this._nodes.size === 0) {
      throw new Error(`GraphBuilder: graph "${this._config.id}" has no nodes`);
    }
    const hasStart = this._edges.some((e) =>
      (e.type === "direct" || e.type === "parallel" || e.type === "conditional") &&
      e.from === START,
    );
    if (!hasStart) {
      throw new Error(`GraphBuilder: graph "${this._config.id}" has no edge from START`);
    }
    // Reachability — only check direct edges statically
    const reachable = this._getReachableNodes();
    for (const nodeId of reachable) {
      if (nodeId === END) continue;
      const hasOutgoing = this._edges.some((e) => {
        if (e.type === "merge") return e.from.includes(nodeId);
        return e.from === nodeId;
      });
      if (!hasOutgoing) {
        throw new Error(`GraphBuilder: node "${nodeId}" has no outgoing edges`);
      }
    }
    for (const nodeId of this._nodes.keys()) {
      if (!reachable.has(nodeId)) {
        console.warn(`[layerless] Warning: node "${nodeId}" in graph "${this._config.id}" is not reachable from START`);
      }
    }
  }

  private _getReachableNodes(): Set<string> {
    const visited = new Set<string>();
    const queue: NodeId[] = [START];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === END || visited.has(current as string)) continue;
      if (current !== START) visited.add(current as string);
      for (const edge of this._edges) {
        if (edge.type === "direct" && edge.from === current)      queue.push(edge.to);
        if (edge.type === "parallel" && edge.from === current)    edge.to.forEach((n) => queue.push(n));
        if (edge.type === "merge" && edge.from.includes(current as string)) queue.push(edge.to);
      }
    }
    return visited;
  }

  // ── Production checklist ───────────────────────────────────────────────────
  // Warns about common mistakes that cause silent failures in production.
  // These fire at compile-time so you catch them before deploying.

  private _productionChecklist(cfg: GraphConfig<D>): void {
    const warnings: string[] = [];
    const graphId = `[layerless:${cfg.id}]`;

    // 1. Tick budget too close to common platform limits
    if (cfg.tickBudgetMs && cfg.tickBudgetMs > 55_000) {
      warnings.push(
        `${graphId} tickBudgetMs=${cfg.tickBudgetMs}ms is dangerously close to Vercel's 60s limit. ` +
        `Set to 50_000 or less to give Layerless time to yield before timeout.`,
      );
    }

    // 2. No token budget — surprise bills risk
    if (!cfg.budget?.maxTokensPerRun && !cfg.budget?.maxCostPerRun) {
      warnings.push(
        `${graphId} No token budget set. A runaway agent loop can generate large API bills. ` +
        `Add: budget: { maxCostPerRun: 0.50, onBudgetExceeded: "yield" }`,
      );
    }

    // 3. No LLM client but graph has ai nodes
    const hasAiNodes = [...this._nodes.values()].some((n) => n.def.type === "ai");
    if (hasAiNodes && !cfg.llm) {
      warnings.push(
        `${graphId} Graph has ${[...this._nodes.values()].filter((n) => n.def.type === "ai").length} AI node(s) ` +
        `but no LLM client configured. Add: llm: createLlmClient({ model: "..." })`,
      );
    }

    // 4. No memory store — users lose context between sessions
    if (hasAiNodes && !cfg.memoryStore) {
      // Only a hint, not a hard warning — many valid use cases don't need memory
      // so we only hint if maxTotalSteps is high (multi-turn agent)
      if ((cfg.maxTotalSteps ?? 0) > 10) {
        warnings.push(
          `${graphId} No memoryStore configured. Users will lose conversational context between ` +
          `separate runs. Add: memoryStore: new KVMemoryStore({ kv }) for production.`,
        );
      }
    }

    // 5. maxTotalSteps very high with no budget
    if ((cfg.maxTotalSteps ?? 0) > 50 && !cfg.budget?.maxCostPerRun) {
      warnings.push(
        `${graphId} maxTotalSteps=${cfg.maxTotalSteps} with no cost cap. ` +
        `An infinite loop could generate thousands of API calls. Add a maxCostPerRun limit.`,
      );
    }

    // 6. No context compression with large step count
    if ((cfg.maxTotalSteps ?? 0) > 20 && !cfg.context?.maxHistoryTokens) {
      warnings.push(
        `${graphId} Long-running agent (maxTotalSteps=${cfg.maxTotalSteps}) with no context compression. ` +
        `Message history will grow unbounded. Add: context: { maxHistoryTokens: 60_000 }`,
      );
    }

    // 7. No intent reset policy for multi-turn agents
    if (hasAiNodes && !cfg.reliability?.intentReset) {
      warnings.push(
        `${graphId} No intentReset policy. If a user sends a new message while the agent is mid-run, ` +
        `state may be corrupted. Add: reliability: { intentReset: "cancel-and-restart" }`,
      );
    }

    // Print all warnings
    if (warnings.length > 0) {
      console.warn("\n[layerless] ⚠  Production checklist warnings:");
      warnings.forEach((w, i) => console.warn(`  ${i + 1}. ${w}`));
      console.warn("");
    }
  }

}

// ── defineGraph ───────────────────────────────────────────────────────────────

export function defineGraph<D extends StateSchemaDef>(
  config: GraphConfig<D>,
): GraphBuilder<D> {
  return new GraphBuilder(config);
}
