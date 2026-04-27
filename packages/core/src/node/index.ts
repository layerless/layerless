// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — defineNode
//
// Three node types, ordered by cost:
//   1. deterministic  — pure function, no LLM, runs first, cheapest
//   2. ai             — owns the LLM call + inner tool loop
//   3. interrupt      — pauses the run, waits for external resume
// ─────────────────────────────────────────────────────────────────────────────

import type {
  AgentStore,
  RunId,
  RunStatus,
  StateSchemaDef,
  UserState,
} from "../types/index.js";
import type { StateManager } from "../state/index.js";
import type { MemoryManager } from "../memory/manager.js";
import type { SpawnFn } from "../spawn/index.js";
import type { NodeContracts } from "../contracts/index.js";
import type { RagNodeDef }    from "../rag/index.js";

// ── Node execution context ────────────────────────────────────────────────────

/** Context object every node handler receives as its second argument. */
export interface NodeContext {
  /** Stable ID for the current run — same across all ticks. */
  runId:     RunId;
  /** Which tick this is (how many serverless invocations so far). */
  tickCount: number;
  /** How many total LLM steps taken across all ticks. */
  stepCount: number;
  /** AbortSignal — fired when the tick budget is about to expire. */
  signal:    AbortSignal;
  /** Consumer-supplied metadata on the run (userId, tenantId, etc.). */
  metadata:  Record<string, unknown>;
  /**
   * Agent memory — read/write persistent memories across runs.
   * @example
   * await ctx.memory.remember("last_topic", state.intent, { scope: "user", scopeId: ctx.metadata.userId as string })
   * const past = await ctx.memory.recall("last_topic", { scope: "user", scopeId: ctx.metadata.userId as string })
   */
  memory:    MemoryManager;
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
  spawn:     SpawnFn;
}

// ── Tool definition ───────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface ToolDef<TInput = any, TOutput = any> {
  name:        string;
  description: string;
  // JSON Schema for the input — passed to the LLM as the tool schema
  inputSchema: Record<string, unknown>;
  handler:     (input: TInput, ctx: NodeContext) => Promise<TOutput>;
  /** Retry policy — overrides graph-level reliability.toolRetry */
  retry?: { attempts: number; backoffMs?: number };
}

// ── Deterministic node ────────────────────────────────────────────────────────

export interface DeterministicNodeDef<D extends StateSchemaDef> {
  type: "deterministic";
  /** Runtime contracts — pre/post conditions enforced at every execution. */
  contracts?: NodeContracts<D>;
  /**
   * Pure function — receives current state, returns a partial state update.
   * Must be fast and have no LLM calls.
   */
  execute: (
    state:   Readonly<UserState<D>>,
    ctx:     NodeContext,
  ) => Partial<UserState<D>> | Promise<Partial<UserState<D>>>;
}

// ── AI node ───────────────────────────────────────────────────────────────────

export type SupportedModel =
  | `claude-${string}`
  | `gpt-${string}`
  | `gemini-${string}`
  | (string & Record<never, never>); // allow arbitrary strings with autocomplete

export interface AiNodeDef<D extends StateSchemaDef> {
  type:  "ai";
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
  prepare?: (
    state: Readonly<UserState<D>>,
    ctx:   NodeContext,
  ) => Partial<UserState<D>> | Promise<Partial<UserState<D>>>;
  /**
   * Runs after the LLM finishes — extract structured data from results,
   * update state from tool outputs, etc.
   */
  onComplete?: (
    result: AiNodeResult,
    state:  Readonly<UserState<D>>,
    ctx:    NodeContext,
  ) => Partial<UserState<D>> | Promise<Partial<UserState<D>>>;
}

export interface AiNodeResult {
  /** The final text response from the model (if any). */
  text:        string | null;
  /** All tool calls + their results, in order. */
  toolResults: ToolCallResult[];
  /** How many steps (tool round-trips) were used. */
  stepsUsed:   number;
  /** Whether we hit maxStepsPerTick before the model stopped. */
  yielded:     boolean;
  /** Token usage for this node execution. */
  usage: {
    inputTokens:  number;
    outputTokens: number;
  };
}

export interface ToolCallResult {
  toolName: string;
  input:    unknown;
  output:   unknown;
  durationMs: number;
  error?:   string;
}

// ── Interrupt node ────────────────────────────────────────────────────────────

export interface InterruptNodeDef<D extends StateSchemaDef> {
  type: "interrupt";
  /** Runtime contracts — pre/post conditions enforced at every execution. */
  contracts?: NodeContracts<D>;
  /**
   * Called when the run reaches this node — emit a webhook,
   * send a notification, update a DB row, etc.
   * The run will sit at status "interrupted" until agent.resume() is called.
   */
  onInterrupt?: (
    state: Readonly<UserState<D>>,
    ctx:   NodeContext,
  ) => void | Promise<void>;
}

// ── Union ─────────────────────────────────────────────────────────────────────

export type NodeDef<D extends StateSchemaDef> =
  | DeterministicNodeDef<D>
  | AiNodeDef<D>
  | InterruptNodeDef<D>
  | RagNodeDef<D>;

// ── CompiledNode ─────────────────────────────────────────────────────────────

/**
 * A named, compiled node — ready to be added to a graph.
 * Consumers get this back from defineNode() and pass it to graph.addNode().
 */
export class CompiledNode<D extends StateSchemaDef> {
  constructor(
    public readonly id:  string,
    public readonly def: NodeDef<D>,
  ) {}
}

// ── defineNode ────────────────────────────────────────────────────────────────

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
export function defineNode<D extends StateSchemaDef>(
  id:  string,
  def: NodeDef<D>,
): CompiledNode<D> {
  if (!id || id.trim() === "") {
    throw new Error("defineNode: node id must be a non-empty string");
  }
  if (id === "__START__" || id === "__END__") {
    throw new Error(`defineNode: "${id}" is a reserved node id`);
  }
  return new CompiledNode(id, def);
}

// ── Re-export for convenience ─────────────────────────────────────────────────
export { defineNode as default };
