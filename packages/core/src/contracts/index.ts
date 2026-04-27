// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — Runtime Contracts
//
// Formal invariants enforced at every node execution in production.
// Not tests. Not guardrails around LLM output. State transition enforcement.
//
// The distinction that matters:
//   Guardrails  = check if LLM output text is safe (content filtering)
//   Evals       = run test cases offline, catch regressions pre-deploy
//   Contracts   = enforce business logic invariants at state transition time
//
// A model can be trained not to give wrong quotes, but that doesn't prevent
// it from calling generate_quote without a customer in state. Contracts catch
// the state violation before the node even runs.
//
// @example
//   const bookAppointment = defineNode("book_appointment", {
//     type: "deterministic",
//     execute: async (state) => { ... },
//
//     contracts: {
//       pre: [
//         { check: (s) => s.context.emergencyAsked === true,
//           message: "Cannot book before emergency check" },
//         { check: (s) => s.customer !== null,
//           message: "Customer must be identified before booking" },
//       ],
//       post: [
//         { check: (s) => s.context.bookingComplete === true,
//           message: "Booking confirmation required" },
//       ],
//       maxCostUsd:  0.005,
//       onViolation: "interrupt",
//     },
//   })
// ─────────────────────────────────────────────────────────────────────────────

import type { StateSchemaDef, UserState } from "../types/index.js";
import type { NodeContext } from "../node/index.js";

// ── Contract types ────────────────────────────────────────────────────────────

export type ContractViolationPolicy =
  | "interrupt"   // halt the run, save state, emit interrupt event — default
  | "skip"        // skip this node entirely, move to next
  | "retry"       // retry the node once (useful for flaky tools)
  | "throw"       // throw an error, run fails
  | "log";        // log and continue (audit mode)

export interface ContractClause<D extends StateSchemaDef> {
  /** The condition that must be true. */
  check:    (state: Readonly<UserState<D>>, ctx: NodeContext) => boolean | Promise<boolean>;
  /** Human-readable message shown when violated. */
  message:  string;
  /** Optional severity — default: "error" */
  severity?: "error" | "warning";
}

export interface NodeContracts<D extends StateSchemaDef> {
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

// ── ContractViolation ─────────────────────────────────────────────────────────

export interface ContractViolation {
  nodeId:   string;
  runId:    string;
  when:     "pre" | "post" | "invariant" | "cost";
  message:  string;
  severity: "error" | "warning";
  policy:   ContractViolationPolicy;
  /** Current state at time of violation */
  state:    Record<string, unknown>;
  /** Timestamp */
  at:       number;
}

// ── ContractResult ────────────────────────────────────────────────────────────

export interface ContractResult {
  /** Did all contracts pass? */
  passed:     boolean;
  violations: ContractViolation[];
  /** Suggested action based on onViolation policy */
  action:     ContractViolationPolicy | "pass";
}

// ── checkContracts ────────────────────────────────────────────────────────────

/**
 * Run contract checks for a node.
 * Called by the executor before and after node execution.
 */
export async function checkContracts<D extends StateSchemaDef>(
  nodeId:    string,
  contracts: NodeContracts<D>,
  state:     Readonly<UserState<D>>,
  ctx:       NodeContext,
  when:      "pre" | "post" | "invariant",
  currentCostUsd?: number,
): Promise<ContractResult> {
  const violations: ContractViolation[] = [];
  const policy = contracts.onViolation ?? "interrupt";

  const clauses: ContractClause<D>[] =
    when === "pre"       ? [...(contracts.pre       ?? []), ...(contracts.invariants ?? [])] :
    when === "post"      ? [...(contracts.post      ?? []), ...(contracts.invariants ?? [])] :
    contracts.invariants ?? [];

  // Check cost ceiling (pre only)
  if (when === "pre" && contracts.maxCostUsd !== undefined && currentCostUsd !== undefined) {
    if (currentCostUsd >= contracts.maxCostUsd) {
      violations.push({
        nodeId,
        runId:    ctx.runId,
        when:     "cost",
        message:  `Node cost ceiling exceeded: $${currentCostUsd.toFixed(5)} >= $${contracts.maxCostUsd}`,
        severity: "error",
        policy,
        state:    state as Record<string, unknown>,
        at:       Date.now(),
      });
    }
  }

  // Check clauses
  for (const clause of clauses) {
    const severity = clause.severity ?? "error";
    let passed: boolean;

    try {
      passed = await clause.check(state, ctx);
    } catch (err) {
      // A clause that throws counts as a violation
      violations.push({
        nodeId,
        runId:    ctx.runId,
        when,
        message:  `Contract check threw: ${(err as Error).message}`,
        severity: "error",
        policy,
        state:    state as Record<string, unknown>,
        at:       Date.now(),
      });
      continue;
    }

    if (!passed) {
      violations.push({
        nodeId,
        runId:    ctx.runId,
        when,
        message:  clause.message,
        severity,
        policy,
        state:    state as Record<string, unknown>,
        at:       Date.now(),
      });
    }
  }

  // Determine action
  const hasErrors   = violations.some((v) => v.severity === "error");
  const passed      = violations.length === 0;
  const action      = passed ? "pass" : (hasErrors ? policy : "log");

  // Log all violations regardless of policy
  for (const v of violations) {
    const icon  = v.severity === "error" ? "✗" : "⚠";
    const when_ = v.when === "pre" ? "PRE" : v.when === "post" ? "POST" : v.when.toUpperCase();
    console.warn(
      `[layerless:contracts] ${icon} [${when_}] node="${v.nodeId}" policy="${v.policy}": ${v.message}`,
    );
  }

  return { passed, violations, action };
}

// ── Eval mode helpers ─────────────────────────────────────────────────────────

export interface EvalReport {
  nodeId:      string;
  totalRuns:   number;
  violations:  ContractViolation[];
  passRate:    number;
  /** Per-clause pass rates */
  clauseStats: Record<string, { passed: number; total: number; rate: number }>;
}

/**
 * Aggregate eval results from multiple runs.
 * Use this to build your own eval reporting on top of contracts.
 */
export function aggregateEvalResults(violations: ContractViolation[], totalRuns: number): EvalReport[] {
  const byNode = new Map<string, ContractViolation[]>();
  for (const v of violations) {
    if (!byNode.has(v.nodeId)) byNode.set(v.nodeId, []);
    byNode.get(v.nodeId)!.push(v);
  }

  return [...byNode.entries()].map(([nodeId, nodeViolations]) => {
    const clauseStats: EvalReport["clauseStats"] = {};
    for (const v of nodeViolations) {
      if (!clauseStats[v.message]) {
        clauseStats[v.message] = { passed: totalRuns, total: totalRuns, rate: 1 };
      }
      clauseStats[v.message]!.passed--;
    }
    for (const stat of Object.values(clauseStats)) {
      stat.rate = stat.passed / stat.total;
    }

    return {
      nodeId,
      totalRuns,
      violations: nodeViolations,
      passRate:   (totalRuns - nodeViolations.length) / totalRuns,
      clauseStats,
    };
  });
}
