// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — StreamEvent
//
// Every event the runner can emit. Callers iterate these with:
//   for await (const event of agent.stream(...)) { ... }
// ─────────────────────────────────────────────────────────────────────────────

import type { AgentCheckpoint, RunId, RunStatus } from "../types/index.js";

/** A single LLM token streamed from an ai node. */
export interface TokenEvent {
  type:    "token";
  runId:   RunId;
  nodeId:  string;
  delta:   string;
}

/** A node finished executing. */
export interface NodeDoneEvent {
  type:       "node:done";
  runId:      RunId;
  nodeId:     string;
  durationMs: number;
  /** Partial state update produced by this node. */
  statePatch: Record<string, unknown>;
}

/** A node was skipped because the tick budget was already exceeded. */
export interface NodeSkippedEvent {
  type:    "node:skipped";
  runId:   RunId;
  nodeId:  string;
  reason:  "tick-budget" | "step-limit";
}

/**
 * The runner is yielding mid-run — hit the tick budget.
 * Caller must re-invoke (via queue, cron, etc.) to continue.
 */
export interface YieldEvent {
  type:         "yield";
  runId:        RunId;
  checkpoint:   AgentCheckpoint;
  /** Budget consumption at yield time. */
  budgetUsedPct: number;
  nextNode:     string;
}

/** The run reached an interrupt node — waiting for agent.resume(). */
export interface InterruptEvent {
  type:       "interrupt";
  runId:      RunId;
  nodeId:     string;
  checkpoint: AgentCheckpoint;
}

/** The run completed successfully. */
export interface DoneEvent {
  type:           "done";
  runId:          RunId;
  checkpoint:     AgentCheckpoint;
  durationMs:     number;
  totalSteps:     number;
  totalTicks:     number;
  budgetSnapshot?: import("../context/token-budget.js").BudgetSnapshot;
}

/** The run hit an unrecoverable error. */
export interface ErrorEvent {
  type:       "error";
  runId:      RunId;
  error:      Error;
  checkpoint: AgentCheckpoint | null;
  nodeId?:    string;
}

/** Checkpoint was persisted to the store. */
export interface CheckpointEvent {
  type:    "checkpoint";
  runId:   RunId;
  version: number;
  status:  RunStatus;
}

export type StreamEvent =
  | TokenEvent
  | NodeDoneEvent
  | NodeSkippedEvent
  | YieldEvent
  | InterruptEvent
  | DoneEvent
  | ErrorEvent
  | CheckpointEvent;
