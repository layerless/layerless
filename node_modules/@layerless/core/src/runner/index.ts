// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — AgentRunner
//
// The execution engine. All three layers converge here:
//   Layer 1 (State)       — loads checkpoint, persists after every node
//   Layer 2 (Router)      — walks the graph, resolves edges
//   Layer 3 (Reliability) — yields before timeout, handles errors, intent reset
//
// Usage:
//   const runner = new AgentRunner(compiledGraph)
//   for await (const event of runner.stream({ input, onYield, onDone })) {
//     if (event.type === 'token')  process.stdout.write(event.delta)
//     if (event.type === 'yield')  queue.enqueue({ runId: event.runId })
//     if (event.type === 'done')   saveResult(event.checkpoint)
//   }
// ─────────────────────────────────────────────────────────────────────────────

import {
  type AgentCheckpoint,
  type RunId,
  type StateSchemaDef,
  type UserState,
  bumpVersion,
  makeRunId,
  OptimisticLockError,
  RunNotFoundError,
} from "../types/index.js";
import {
  StateManager,
  createInitialCheckpoint,
} from "../state/index.js";
import { withRetryOnLock } from "../store/index.js";
import { END } from "../graph/index.js";
import type { CompiledGraph } from "../graph/index.js";
import type { NodeContext } from "../node/index.js";
import { executeNode } from "./executor.js";
import { TickBudget } from "./tick-budget.js";
import { TokenBudget } from "../context/token-budget.js";
import { MemoryManager } from "../memory/manager.js";
import { MemoryMemoryStore } from "../memory/store.js";
import { createSpawnFn } from "../spawn/index.js";
import { AnalyticsManager } from "../analytics/index.js";
import { ContextManager } from "../context/context-manager.js";
import type { StreamEvent, YieldEvent, DoneEvent, ErrorEvent } from "./events.js";

// ── Stream options ────────────────────────────────────────────────────────────

export interface StreamOptions<D extends StateSchemaDef> {
  /**
   * Pass an existing runId to resume a yielded or interrupted run.
   * Omit to start a fresh run.
   */
  runId?:   RunId;

  /**
   * Initial user input — only needed on the first tick of a new run.
   * On resume ticks, omit this (state is loaded from the store).
   */
  input?:   Partial<UserState<D>>;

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

// ── AgentRunner ───────────────────────────────────────────────────────────────

export class AgentRunner<D extends StateSchemaDef> {
  constructor(private readonly graph: CompiledGraph<D>) {}

  // ── stream() ───────────────────────────────────────────────────────────────

  /**
   * Run the agent graph for one serverless tick, yielding stream events.
   *
   * This is an async generator — callers use `for await (const event of ...)`.
   * The generator terminates when the run reaches END, yields, interrupts,
   * or errors — never exceeding tickBudgetMs.
   */
  async *stream(options: StreamOptions<D> = {}): AsyncGenerator<StreamEvent> {
    const runStartMs     = Date.now();
    const budget         = new TickBudget(this.graph.tickBudgetMs);
    const tokenBudget    = new TokenBudget(this.graph.budget);
    const analyticsManager = this.graph.analytics
      ? new AnalyticsManager(this.graph.analytics, this.graph.id)
      : null;
    const contextManager = new ContextManager(this.graph.context);
    let checkpoint: AgentCheckpoint<UserState<D>> | null = null;
    let lastStoredVersion = 0;

    try {
      // ── 1. Load or create checkpoint ──────────────────────────────────────
      checkpoint = await this._loadOrCreate(options);
      lastStoredVersion = checkpoint.meta.version;
      const manager = new StateManager(this.graph.schema, checkpoint);

      // ── 2. Determine which node to run next ───────────────────────────────
      let currentNodeId = this._resolveCurrentNode(checkpoint);

      if (!currentNodeId) {
        // Fresh run — start from the entry node
        currentNodeId = this.graph.getEntryNode();
        if (!currentNodeId) {
          throw new Error(`Graph "${this.graph.id}" has no edge from START`);
        }
        manager.__updateMeta({ status: "running", tickCount: 1 });
      } else {
        // Resume — increment tick count
        manager.__updateMeta({
          status:    "running",
          tickCount: checkpoint.meta.tickCount + 1,
        });
      }

      // Persist "running" status immediately
      lastStoredVersion = yield* this._persist(manager, lastStoredVersion);

      // ── 3. Walk the graph ─────────────────────────────────────────────────
      // completedParallelNodes tracks which parallel branches have finished
      // so we know when all branches are done and can trigger the merge node.
      const completedParallelNodes: string[] = [];

      while (currentNodeId && currentNodeId !== END) {
        // ── Handle parallel fan-out ────────────────────────────────────────
        // Special token: "__parallel__:nodeA,nodeB" means run both in parallel
        if (currentNodeId.startsWith("__parallel__:")) {
          const nodeIds = currentNodeId.slice("__parallel__:".length).split(",");

          yield {
            type:   "node:done",
            runId:  manager.runId,
            nodeId: `parallel[${nodeIds.join(",")}]`,
            durationMs: 0,
            statePatch: {},
          } as StreamEvent;

          // Run all parallel nodes simultaneously
          const parallelStart = Date.now();
          const parallelResults = await Promise.all(
            nodeIds.map((nid) =>
              executeNode(nid, this.graph, manager.current, this._makeContext(manager, budget), budget),
            ),
          );

          // Merge all patches — apply in order (later wins for scalars, reducers accumulate)
          for (let i = 0; i < parallelResults.length; i++) {
            const res    = parallelResults[i]!;
            const nodeId = nodeIds[i]!;

            // Apply patch
            if (Object.keys(res.patch).length > 0) manager.set(res.patch);

            // Record tokens
            if (res.usage) {
              const nd    = this.graph.nodes.get(nodeId);
              const model = nd?.def.type === "ai" ? nd.def.model : "unknown";
              tokenBudget.record(nodeId, model, res.usage.inputTokens, res.usage.outputTokens);
            }

            // Emit node events
            for (const event of res.events) yield event;

            completedParallelNodes.push(nodeId);
            manager.__updateMeta({ stepCount: manager.stepCount + 1 });
            budget.recordStep();
          }

          console.log(`[layerless] Parallel nodes [${nodeIds.join(", ")}] completed in ${Date.now() - parallelStart}ms`);

          // Persist merged state
          lastStoredVersion = yield* this._persist(manager, lastStoredVersion);

          // Check if all parallel branches for a merge edge are done
          const mergeTarget = this.graph.getMergeTarget(completedParallelNodes);
          currentNodeId = mergeTarget as string ?? END;
          continue;
        }

        // ── Check tick budget ──────────────────────────────────────────────
        if (budget.exceeded(this.graph.maxStepsPerTick)) {
          yield* this._yield(manager, currentNodeId, budget, lastStoredVersion, options.onYield);
          return;
        }

        // Check total step limit
        if (manager.stepCount >= this.graph.maxTotalSteps) {
          yield* this._yield(manager, currentNodeId, budget, lastStoredVersion, options.onYield);
          return;
        }

        // ── Check for parallel fan-out from this node ──────────────────────
        const parallelTargets = this.graph.getParallelTargets(currentNodeId);
        if (parallelTargets) {
          // Execute current node first, then fan out
          const ctx    = this._makeContext(manager, budget);
          const result = await executeNode(currentNodeId, this.graph, manager.current, ctx, budget);

          if (Object.keys(result.patch).length > 0) manager.set(result.patch);
          if (result.usage) {
            const nd    = this.graph.nodes.get(currentNodeId);
            const model = nd?.def.type === "ai" ? nd.def.model : "unknown";
            tokenBudget.record(currentNodeId, model, result.usage.inputTokens, result.usage.outputTokens);
          }
          manager.__updateMeta({ stepCount: manager.stepCount + 1 });
          budget.recordStep();
          for (const event of result.events) yield event;
          lastStoredVersion = yield* this._persist(manager, lastStoredVersion);

          // Set up parallel execution on next iteration
          currentNodeId = `__parallel__:${parallelTargets.join(",")}`;
          continue;
        }

        // ── Normal single-node execution ───────────────────────────────────
        const ctx = this._makeContext(manager, budget);
        const result = await executeNode(currentNodeId, this.graph, manager.current, ctx, budget);

        if (Object.keys(result.patch).length > 0) manager.set(result.patch);

        // Record token usage
        if (result.usage) {
          const nd    = this.graph.nodes.get(currentNodeId);
          const model = nd?.def.type === "ai" ? nd.def.model : "unknown";
          tokenBudget.record(currentNodeId, model, result.usage.inputTokens, result.usage.outputTokens);

          const exceeded = tokenBudget.checkLimits();
          if (exceeded) {
            const policy = this.graph.budget.onBudgetExceeded ?? "yield";
            console.warn("[layerless] Budget exceeded:", exceeded.message, "Policy:", policy);
            if (policy === "abort") throw new Error("Budget exceeded: " + exceeded.message);
            yield* this._yield(manager, currentNodeId, budget, lastStoredVersion, options.onYield);
            return;
          }
        }

        // Context compression
        const stateMessages = (manager.current as Record<string, unknown>)["messages"];
        if (Array.isArray(stateMessages) && contextManager.needsCompression(stateMessages)) {
          const { messages: compressed, removedCount } = await contextManager.compress(
            stateMessages,
            this.graph.llm,
            this.graph.nodes.get(currentNodeId)?.def.type === "ai"
              ? (this.graph.nodes.get(currentNodeId)!.def as { model: string }).model
              : undefined,
          );
          if (removedCount > 0) {
            manager.set({ messages: compressed } as Partial<UserState<D>>);
          }
        }

        manager.__updateMeta({ stepCount: manager.stepCount + 1 });
        budget.recordStep();
        for (const event of result.events) yield event;
        lastStoredVersion = yield* this._persist(manager, lastStoredVersion);

        // Handle interrupt
        if (result.interrupted) {
          manager.__updateMeta({ status: "interrupted" });
          lastStoredVersion = yield* this._persist(manager, lastStoredVersion);
          yield {
            type: "interrupt", runId: manager.runId,
            nodeId: currentNodeId, checkpoint: manager.__snapshot() as AgentCheckpoint,
          } as StreamEvent;
          return;
        }

        const nextId = await this.graph.resolveNextNode(currentNodeId, manager.current);
        currentNodeId = nextId as string | null ?? END;
      }

      // ── 4. Run complete ───────────────────────────────────────────────────
      manager.__updateMeta({ status: "done" });
      lastStoredVersion = yield* this._persist(manager, lastStoredVersion);

      // Record analytics
      if (analyticsManager) {
        await analyticsManager.recordRun({
          runId:            manager.runId,
          status:           "done",
          startedAt:        runStartMs,
          durationMs:       Date.now() - runStartMs,
          totalSteps:       manager.stepCount,
          totalTicks:       manager.tickCount,
          totalTokens:      tokenBudget.totalTokens,
          estimatedCostUsd: tokenBudget.estimatedCostUsd,
          ...(manager.__snapshot().metadata?.["tenantId"]
            ? { tenantId: manager.__snapshot().metadata["tenantId"] as string }
            : {}),
        }).catch(console.warn);
      }

      const doneEvent: DoneEvent = {
        type:           "done",
        runId:          manager.runId,
        checkpoint:     manager.__snapshot() as AgentCheckpoint,
        durationMs:     Date.now() - runStartMs,
        totalSteps:     manager.stepCount,
        totalTicks:     manager.tickCount,
        budgetSnapshot: tokenBudget.snapshot(),
      };

      yield doneEvent;
      await options.onDone?.(doneEvent);

    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));

      // Try to persist error state
      if (checkpoint) {
        try {
          await withRetryOnLock(
            this.graph.store,
            checkpoint.runId,
            (current) => bumpVersion(current, {
              status:       "error",
              errorMessage: error.message,
            }),
          );
        } catch {
          // Best-effort — don't throw from error handler
        }
      }

      const errorEvent: ErrorEvent = {
        type:       "error",
        runId:      checkpoint?.runId ?? makeRunId(),
        error,
        checkpoint: checkpoint,
      };

      yield errorEvent;
      await options.onError?.(errorEvent);
    }
  }

  // ── invoke() — non-streaming convenience wrapper ───────────────────────────

  /**
   * Run to completion and return the final checkpoint.
   * Does not stream tokens — use stream() if you need those.
   */
  async invoke(options: StreamOptions<D> = {}): Promise<AgentCheckpoint> {
    let last: AgentCheckpoint | null = null;

    for await (const event of this.stream(options)) {
      if (event.type === "done" || event.type === "yield" || event.type === "interrupt") {
        last = event.checkpoint;
      }
      if (event.type === "error") {
        throw event.error;
      }
    }

    if (!last) throw new Error("AgentRunner.invoke: no checkpoint produced");
    return last;
  }

  // ── getSnapshot() ──────────────────────────────────────────────────────────

  async getSnapshot(runId: RunId): Promise<AgentCheckpoint> {
    const cp = await this.graph.store.get(runId);
    if (!cp) throw new RunNotFoundError(runId);
    return cp;
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private async _loadOrCreate(
    options: StreamOptions<D>,
  ): Promise<AgentCheckpoint<UserState<D>>> {
    if (options.runId) {
      const existing = await this.graph.store.get(options.runId);

      if (!existing) {
        // Auto-create — no manual createInitialCheckpoint needed in route handlers
        const cp = createInitialCheckpoint(this.graph.schema, {
          runId:    options.runId,
          ...(options.metadata && { metadata:     options.metadata }),
          ...(options.input    && { initialState: options.input }),
        });
        await this.graph.store.set(cp.runId, cp as AgentCheckpoint, 0);
        return cp;
      }

      // Existing run — auto-append messages from input
      if (options.input) {
        const inputMessages = (options.input as Record<string, unknown>)["messages"];
        if (Array.isArray(inputMessages) && inputMessages.length > 0) {
          const existingMessages = ((existing.state as Record<string, unknown>)["messages"] as unknown[]) ?? [];
          const merged = {
            ...existing,
            meta: { ...existing.meta, status: "running" as const },
            state: {
              ...existing.state,
              messages: [...existingMessages, ...inputMessages],
            } as UserState<D>,
          };
          await this.graph.store.set(options.runId, merged as AgentCheckpoint, existing.meta.version);
          return merged as AgentCheckpoint<UserState<D>>;
        }
        if (existing.meta.status === "done" || existing.meta.status === "error") {
          return this._handleIntentReset(existing as AgentCheckpoint<UserState<D>>, options);
        }
      }

      return existing as AgentCheckpoint<UserState<D>>;
    }

    // New run — no runId provided
    const cp = createInitialCheckpoint(this.graph.schema, {
      ...(options.metadata && { metadata:     options.metadata }),
      ...(options.input    && { initialState: options.input }),
    });
    await this.graph.store.set(cp.runId, cp as AgentCheckpoint, 0);
    return cp;
  }

  private _handleIntentReset(
    existing: AgentCheckpoint<UserState<D>>,
    options:  StreamOptions<D>,
  ): AgentCheckpoint<UserState<D>> {
    const policy = this.graph.reliability.intentReset ?? "cancel-and-restart";

    if (policy === "cancel-and-restart") {
      // Start fresh — new runId, new state
      return createInitialCheckpoint(this.graph.schema, {
        metadata:     existing.metadata,
        ...(options.input && { initialState: options.input }),
      });
    }

    if (policy === "ignore") {
      return existing;
    }

    if (policy === "yield-and-merge") {
      // Merge new input into existing state
      const merged = { ...existing.state, ...options.input };
      return bumpVersion(
        { ...existing, state: merged },
        { status: "idle" },
      ) as AgentCheckpoint<UserState<D>>;
    }

    if (typeof policy === "function") {
      const decision = policy({ runId: existing.runId, newInput: options.input });
      if (decision === "cancel") {
        return createInitialCheckpoint(this.graph.schema, {
          metadata: existing.metadata,
          ...(options.input && { initialState: options.input }),
        });
      }
      return existing;
    }

    return existing;
  }

  private _resolveCurrentNode(cp: AgentCheckpoint): string | null {
    // A run that's "idle" hasn't started — treat as fresh
    if (cp.meta.status === "idle") return null;
    // A yielded run has the next node stored in metadata
    if (cp.meta.status === "yielded") {
      return (cp.metadata["__nextNode"] as string) ?? null;
    }
    return null;
  }

  private _makeContext(
    manager: StateManager<D>,
    budget:  TickBudget,
  ): NodeContext {
    const memStore   = this.graph.memoryStore ?? new MemoryMemoryStore();
    const memManager = new MemoryManager(memStore, this.graph.id);
    const metadata   = manager.__snapshot().metadata;
    const depth      = typeof metadata["__spawnDepth"] === "number" ? metadata["__spawnDepth"] : 0;

    const spawnFn = createSpawnFn(
      this.graph.spawnRegistry,
      this.graph.store,
      this.graph.memoryStore,
      metadata,
      depth,
      5, // maxDepth — prevent infinite recursion
    );

    return {
      runId:     manager.runId,
      tickCount: manager.tickCount,
      stepCount: manager.stepCount,
      signal:    budget.signal,
      metadata,
      memory:    memManager,
      spawn:     spawnFn,
    };
  }

  /** Persist the current checkpoint and emit a CheckpointEvent.
   *  Returns the version now stored (for callers to track). */
  private async *_persist(
    manager:             StateManager<D>,
    lastStoredVersion:   number,
  ): AsyncGenerator<StreamEvent, number> {
    const cp = manager.__takeCheckpoint();
    if (!cp) return lastStoredVersion; // nothing dirty — no-op

    try {
      await this.graph.store.set(
        cp.runId,
        cp as AgentCheckpoint,
        lastStoredVersion,
      );
    } catch (err) {
      if (err instanceof OptimisticLockError) {
        console.warn(
          `[layerless] Optimistic lock conflict on run "${cp.runId}" — ` +
          `tick ${manager.tickCount} lost the race. The winning tick will continue.`,
        );
        return lastStoredVersion; // don't advance — store wasn't updated
      }
      throw err;
    }

    yield {
      type:    "checkpoint",
      runId:   cp.runId,
      version: cp.meta.version,
      status:  cp.meta.status,
    };

    return cp.meta.version; // store now holds this version
  }

  /** Yield mid-run — save next node into metadata so we can resume. */
  private async *_yield(
    manager:            StateManager<D>,
    nextNodeId:         string,
    budget:             TickBudget,
    lastStoredVersion:  number,
    onYield?:           (e: YieldEvent) => void | Promise<void>,
  ): AsyncGenerator<StreamEvent> {
    budget.abort();

    manager.__updateMeta({ status: "yielded" });
    const snap = manager.__snapshot();

    const cpWithNext: AgentCheckpoint<UserState<D>> = {
      ...snap,
      metadata: { ...snap.metadata, __nextNode: nextNodeId },
    };

    try {
      await this.graph.store.set(
        cpWithNext.runId,
        cpWithNext as AgentCheckpoint,
        lastStoredVersion,
      );
    } catch {
      // Best-effort on yield persist
    }

    const yieldEvent: YieldEvent = {
      type:          "yield",
      runId:         manager.runId,
      checkpoint:    cpWithNext as AgentCheckpoint,
      budgetUsedPct: budget.usagePercent(),
      nextNode:      nextNodeId,
    };

    yield yieldEvent;
    await onYield?.(yieldEvent);
  }
}

// ── Factory function ──────────────────────────────────────────────────────────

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
export function createRunner<D extends StateSchemaDef>(
  graph: CompiledGraph<D>,
): AgentRunner<D> {
  return new AgentRunner(graph);
}
