// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — TickBudget
//
// Tracks wall-clock time within a single serverless invocation.
// Every node checks `budget.exceeded()` before executing — if true, the runner
// yields instead of continuing, so we never hit the platform's hard timeout.
// ─────────────────────────────────────────────────────────────────────────────

export class TickBudget {
  private readonly _startMs:  number;
  private readonly _budgetMs: number;
  private readonly _controller: AbortController;

  /** Steps taken within this tick (resets each invocation). */
  private _stepsThisTick = 0;

  constructor(budgetMs: number) {
    this._startMs   = Date.now();
    this._budgetMs  = budgetMs;
    this._controller = new AbortController();
  }

  // ── Accessors ─────────────────────────────────────────────────────────────

  get signal(): AbortSignal {
    return this._controller.signal;
  }

  get elapsedMs(): number {
    return Date.now() - this._startMs;
  }

  get remainingMs(): number {
    return Math.max(0, this._budgetMs - this.elapsedMs);
  }

  get stepsThisTick(): number {
    return this._stepsThisTick;
  }

  // ── Budget checks ─────────────────────────────────────────────────────────

  /**
   * Returns true when we should yield — either the wall-clock budget is
   * exhausted or we've taken too many steps within this tick.
   */
  exceeded(maxStepsPerTick: number): boolean {
    return this.elapsedMs >= this._budgetMs || this._stepsThisTick >= maxStepsPerTick;
  }

  /**
   * Signal the AbortController so any in-progress async work can clean up.
   * Called by the runner just before yielding.
   */
  abort(): void {
    this._controller.abort();
  }

  /** Increment step counter — called after each node execution. */
  recordStep(): void {
    this._stepsThisTick++;
  }

  /** Percentage of budget consumed — useful for logging + dev server. */
  usagePercent(): number {
    return Math.min(100, Math.round((this.elapsedMs / this._budgetMs) * 100));
  }
}
