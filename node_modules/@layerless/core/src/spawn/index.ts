// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — spawnAgent
//
// Dynamically spawn a sub-agent from within a node at runtime.
// The parent agent decides WHAT to spawn based on the current state —
// this is what CrewAI calls "hierarchical process".
//
// How it works:
//   1. Orchestrator node calls ctx.spawn("researcher", { input: {...} })
//   2. Layerless runs the "researcher" sub-graph inline
//   3. Sub-agent has its own runId, state, and tick budget
//   4. Result is returned to the parent node as a plain object
//   5. Parent merges the result into its own state
//
// Sub-agents:
//   - Share the parent's store (checkpoints in same KV namespace)
//   - Share the parent's memoryStore (same memories)
//   - Have their own token budget (tracked separately)
//   - Can spawn their own sub-agents (recursive, up to maxDepth)
//
// @example
//   const orchestrator = defineNode("orchestrator", {
//     type: "ai",
//     model: "gemini-2.5-flash-preview-04-17",
//     system: "You are an orchestrator. Decide which specialist to use.",
//     execute: async (state, ctx) => {
//       const research = await ctx.spawn("researcher", {
//         input:    { topic: state.userQuery },
//         maxSteps: 10,
//       })
//       const review = await ctx.spawn("reviewer", {
//         input:    { content: research.state.result },
//         maxSteps: 5,
//       })
//       return { result: review.state.result }
//     },
//   })
// ─────────────────────────────────────────────────────────────────────────────

import type { StateSchemaDef, UserState, AgentStore } from "../types/index.js";
import type { AgentMemoryStore }  from "../memory/store.js";
import type { CompiledGraph }     from "../graph/index.js";
import type { MemoryManager }     from "../memory/manager.js";
import { AgentRunner }            from "../runner/index.js";
import { makeRunId }              from "../types/index.js";

// ── SpawnOptions ──────────────────────────────────────────────────────────────

export interface SpawnOptions<D extends StateSchemaDef> {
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

// ── SpawnResult ───────────────────────────────────────────────────────────────

export interface SpawnResult<D extends StateSchemaDef> {
  /** The sub-agent's final state. */
  state:      UserState<D>;
  /** The sub-agent's runId — can be used to inspect the checkpoint. */
  runId:      string;
  /** How many steps the sub-agent took. */
  totalSteps: number;
  /** How long the sub-agent ran in ms. */
  durationMs: number;
  /** Estimated cost of this sub-agent run in USD. */
  estimatedCostUsd: number;
  /** Whether the sub-agent completed or was cut short. */
  status: "done" | "yielded" | "error";
}

// ── SpawnRegistry ─────────────────────────────────────────────────────────────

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
export class SpawnRegistry {
  private readonly _graphs = new Map<string, CompiledGraph<StateSchemaDef>>();

  register<D extends StateSchemaDef>(name: string, graph: CompiledGraph<D>): this {
    this._graphs.set(name, graph as CompiledGraph<StateSchemaDef>);
    return this;
  }

  get(name: string): CompiledGraph<StateSchemaDef> | null {
    return this._graphs.get(name) ?? null;
  }

  has(name: string): boolean {
    return this._graphs.has(name);
  }

  list(): string[] {
    return [...this._graphs.keys()];
  }
}

// ── SpawnContext ──────────────────────────────────────────────────────────────

/**
 * The spawn function injected into NodeContext as ctx.spawn().
 * Runs a named sub-agent and returns its result.
 */
export type SpawnFn = <D extends StateSchemaDef>(
  agentName: string,
  options?:  SpawnOptions<D>,
) => Promise<SpawnResult<D>>;

// ── createSpawnFn ─────────────────────────────────────────────────────────────

/**
 * Build the ctx.spawn() function for a given execution context.
 * Called by the runner when constructing NodeContext.
 */
export function createSpawnFn(
  registry:    SpawnRegistry | undefined,
  parentStore: AgentStore,
  parentMem:   AgentMemoryStore | undefined,
  parentMeta:  Record<string, unknown>,
  depth:       number,
  maxDepth:    number,
): SpawnFn {
  return async function spawn<D extends StateSchemaDef>(
    agentName: string,
    options:   SpawnOptions<D> = {},
  ): Promise<SpawnResult<D>> {
    // ── Guard: max recursion depth ─────────────────────────────────────────
    if (depth >= maxDepth) {
      throw new Error(
        `ctx.spawn: max spawn depth (${maxDepth}) reached. ` +
        `Cannot spawn "${agentName}" from depth ${depth}.`,
      );
    }

    // ── Look up the sub-graph ──────────────────────────────────────────────
    if (!registry) {
      throw new Error(
        `ctx.spawn: no SpawnRegistry configured on this graph. ` +
        `Add a spawnRegistry to defineGraph({ ..., spawnRegistry })`,
      );
    }

    const subGraph = registry.get(agentName) as CompiledGraph<D> | null;
    if (!subGraph) {
      throw new Error(
        `ctx.spawn: agent "${agentName}" not found in registry. ` +
        `Available agents: [${registry.list().join(", ")}]`,
      );
    }

    // ── Build overridden sub-graph ─────────────────────────────────────────
    // The sub-graph inherits the parent's store and memory, but gets
    // its own tick budget and step limit.
    // Build overridden graph by spreading the sub-graph and patching key fields
    const overriddenGraph = Object.assign(
      Object.create(Object.getPrototypeOf(subGraph)) as CompiledGraph<D>,
      subGraph,
      {
        store:        parentStore,
        tickBudgetMs: options.tickBudgetMs ?? 30_000,
        maxTotalSteps: options.maxSteps ?? 10,
        memoryStore:  parentMem ?? subGraph.memoryStore,
      } as Partial<CompiledGraph<D>>,
    );

    // ── Run the sub-agent ─────────────────────────────────────────────────
    const runner    = new AgentRunner(overriddenGraph);
    const startMs   = Date.now();
    const metadata  = { ...parentMeta, ...options.metadata, __spawnDepth: depth + 1 };

    let finalResult: SpawnResult<D> = {
      state:            {} as UserState<D>,
      runId:            makeRunId(),
      totalSteps:       0,
      durationMs:       0,
      estimatedCostUsd: 0,
      status:           "error",
    };

    try {
      for await (const event of runner.stream({
        ...(options.input !== undefined && { input: options.input }),
        metadata,
      })) {
        if (event.type === "done") {
          finalResult = {
            state:            event.checkpoint.state as UserState<D>,
            runId:            event.runId,
            totalSteps:       event.totalSteps,
            durationMs:       Date.now() - startMs,
            estimatedCostUsd: event.budgetSnapshot?.estimatedCostUsd ?? 0,
            status:           "done",
          };
        }
        if (event.type === "yield") {
          finalResult = {
            state:            event.checkpoint.state as UserState<D>,
            runId:            event.runId,
            totalSteps:       0,
            durationMs:       Date.now() - startMs,
            estimatedCostUsd: 0,
            status:           "yielded",
          };
        }
        if (event.type === "error") {
          throw event.error;
        }
      }
    } catch (err) {
      finalResult.status    = "error";
      finalResult.durationMs = Date.now() - startMs;
      throw err;
    }

    console.log(
      `[layerless] spawn("${agentName}") completed — ` +
      `${finalResult.totalSteps} steps, ${finalResult.durationMs}ms, ` +
      `$${finalResult.estimatedCostUsd.toFixed(5)}`,
    );

    return finalResult;
  };
}
