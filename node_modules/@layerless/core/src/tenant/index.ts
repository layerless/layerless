// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — Multi-tenant isolation
//
// Every B2B SaaS agent needs tenant isolation. No other framework has this
// built-in — developers always bolt it on manually. Layerless makes it
// a first-class concept.
//
// What it does:
//   - Namespaces all state by tenantId (no cross-tenant data leaks)
//   - Per-tenant cost caps (one misbehaving customer can't bankrupt you)
//   - Per-tenant rate limiting (concurrent run caps)
//   - Per-tenant token budgets (different limits per pricing tier)
//
// @example
//   defineGraph({
//     id: "pipepal",
//     state,
//     tenant: {
//       isolationKey:      (ctx) => ctx.metadata.tenantId as string,
//       maxConcurrentRuns: 10,
//       maxCostPerDay:     5.00,
//       plans: {
//         free:       { maxCostPerRun: 0.05, maxTokensPerRun: 10_000 },
//         pro:        { maxCostPerRun: 0.50, maxTokensPerRun: 100_000 },
//         enterprise: { maxCostPerRun: 5.00, maxTokensPerRun: 1_000_000 },
//       },
//       getPlan: (ctx) => ctx.metadata.plan as string ?? "free",
//     },
//   })
// ─────────────────────────────────────────────────────────────────────────────

import type { NodeContext } from "../node/index.js";
import type { BudgetConfig } from "../graph/index.js";

// ── TenantPlan ────────────────────────────────────────────────────────────────

export interface TenantPlan {
  /** Max cost per single agent run in USD. */
  maxCostPerRun?:    number;
  /** Max tokens per single agent run. */
  maxTokensPerRun?:  number;
  /** Max concurrent runs for this tenant. */
  maxConcurrentRuns?: number;
  /** What happens when budget is exceeded. */
  onBudgetExceeded?: "yield" | "abort";
}

// ── TenantConfig ──────────────────────────────────────────────────────────────

export interface TenantConfig {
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

// ── TenantManager ─────────────────────────────────────────────────────────────

/**
 * Manages tenant isolation, rate limiting, and per-tenant budgets.
 * Created once per graph, shared across all runs.
 */
export class TenantManager {
  private readonly config: TenantConfig;

  // In-memory tracking — in production, use Redis/KV for distributed systems
  private readonly _activeCounts = new Map<string, number>();
  private readonly _dailyCosts   = new Map<string, { cost: number; date: string }>();

  constructor(config: TenantConfig) {
    this.config = config;
  }

  /**
   * Get the tenant ID for a run.
   */
  getTenantId(ctx: NodeContext): string {
    return this.config.isolationKey(ctx);
  }

  /**
   * Get the budget config for a specific tenant/plan.
   * Merges global budget with plan-specific overrides.
   */
  getBudgetForTenant(ctx: NodeContext, globalBudget: BudgetConfig): BudgetConfig {
    const plan = this.config.getPlan?.(ctx);
    if (!plan || !this.config.plans) return globalBudget;

    const planConfig = this.config.plans[plan];
    if (!planConfig) return globalBudget;

    return {
      ...globalBudget,
      ...(planConfig.maxCostPerRun   !== undefined && { maxCostPerRun:   planConfig.maxCostPerRun   }),
      ...(planConfig.maxTokensPerRun !== undefined && { maxTokensPerRun: planConfig.maxTokensPerRun }),
      ...(planConfig.onBudgetExceeded !== undefined && { onBudgetExceeded: planConfig.onBudgetExceeded }),
    };
  }

  /**
   * Check if a tenant can start a new run.
   * Returns an error message if blocked, null if allowed.
   */
  checkConcurrency(tenantId: string): string | null {
    const max     = this.config.maxConcurrentRuns ?? 20;
    const current = this._activeCounts.get(tenantId) ?? 0;
    if (current >= max) {
      return `Tenant "${tenantId}" has reached the concurrent run limit (${max}). Try again later.`;
    }
    return null;
  }

  /**
   * Check daily cost limit for a tenant.
   */
  checkDailyCost(tenantId: string, estimatedCost: number): string | null {
    if (!this.config.maxCostPerDay) return null;

    const today   = new Date().toISOString().slice(0, 10);
    const record  = this._dailyCosts.get(tenantId);
    const todayCost = (record?.date === today ? record.cost : 0) + estimatedCost;

    if (todayCost > this.config.maxCostPerDay) {
      return `Tenant "${tenantId}" has exceeded the daily cost limit ($${this.config.maxCostPerDay.toFixed(2)}/day).`;
    }
    return null;
  }

  /** Track an active run starting. */
  incrementActive(tenantId: string): void {
    this._activeCounts.set(tenantId, (this._activeCounts.get(tenantId) ?? 0) + 1);
  }

  /** Track a run completing. */
  decrementActive(tenantId: string): void {
    const current = this._activeCounts.get(tenantId) ?? 0;
    this._activeCounts.set(tenantId, Math.max(0, current - 1));
  }

  /** Record cost for daily tracking. */
  recordCost(tenantId: string, cost: number): void {
    const today  = new Date().toISOString().slice(0, 10);
    const record = this._dailyCosts.get(tenantId);
    this._dailyCosts.set(tenantId, {
      cost: (record?.date === today ? record.cost : 0) + cost,
      date: today,
    });
  }

  /** Get current stats for a tenant (useful for dashboards). */
  getStats(tenantId: string): TenantStats {
    const today      = new Date().toISOString().slice(0, 10);
    const costRecord = this._dailyCosts.get(tenantId);
    return {
      tenantId,
      activeRuns:   this._activeCounts.get(tenantId) ?? 0,
      todayCostUsd: costRecord?.date === today ? costRecord.cost : 0,
      limits: {
        maxConcurrentRuns: this.config.maxConcurrentRuns ?? 20,
        ...(this.config.maxCostPerDay !== undefined && { maxCostPerDay: this.config.maxCostPerDay }),
      },
    };
  }
}

export interface TenantStats {
  tenantId:     string;
  activeRuns:   number;
  todayCostUsd: number;
  limits: {
    maxConcurrentRuns: number;
    maxCostPerDay?:    number;
  };
}

// ── TenantAwareStore ──────────────────────────────────────────────────────────

import type { AgentStore, AgentCheckpoint, RunId, RunStatus } from "../types/index.js";

/**
 * Wraps any AgentStore to namespace all keys by tenantId.
 * Prevents cross-tenant data access at the storage layer.
 *
 * @example
 * const store = new TenantAwareStore(new VercelKVStore({ kv }), "acme-corp");
 * // All keys are prefixed: "acme-corp:run_123abc"
 */
export class TenantAwareStore implements AgentStore {
  constructor(
    private readonly inner:    AgentStore,
    private readonly tenantId: string,
  ) {}

  private _ns(runId: RunId): RunId {
    const id = String(runId);
    // Don't double-namespace if already namespaced
    if (id.startsWith(`${this.tenantId}:`)) return runId;
    return `${this.tenantId}:${id}` as RunId;
  }

  async get(runId: RunId): Promise<AgentCheckpoint | null> {
    return this.inner.get(this._ns(runId));
  }

  async set(runId: RunId, checkpoint: AgentCheckpoint, expectedVersion: number): Promise<void> {
    return this.inner.set(this._ns(runId), checkpoint, expectedVersion);
  }

  async delete(runId: RunId): Promise<void> {
    return this.inner.delete(this._ns(runId));
  }

  async list(options?: { tenantId?: string; status?: RunStatus; limit?: number }): Promise<{ checkpoints: AgentCheckpoint[] }> {
    return this.inner.list({ ...options, tenantId: this.tenantId });
  }
}
