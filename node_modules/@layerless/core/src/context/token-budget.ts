// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — TokenBudget
//
// Tracks token usage and estimated cost per run.
// Every ai node execution reports its usage here.
// The runner checks limits before each node — yields or aborts if exceeded.
//
// Model pricing (per 1M tokens, USD) — updated April 2026:
//   gemini-2.5-flash-preview  input $0.15  output $0.60
//   claude-sonnet-4            input $3.00  output $15.00
//   gpt-4o                     input $2.50  output $10.00
//   gpt-4o-mini                input $0.15  output $0.60
// ─────────────────────────────────────────────────────────────────────────────

import type { BudgetConfig } from "../graph/index.js";

// ── Pricing table ─────────────────────────────────────────────────────────────

interface ModelPricing {
  inputPer1M:  number;   // USD per 1M input tokens
  outputPer1M: number;   // USD per 1M output tokens
}

const PRICING: Record<string, ModelPricing> = {
  // Gemini
  "gemini-2.5-flash-preview-04-17": { inputPer1M: 0.15,  outputPer1M: 0.60  },
  "gemini-2.5-pro-preview-03-25":   { inputPer1M: 1.25,  outputPer1M: 10.00 },
  "gemini-1.5-flash":               { inputPer1M: 0.075, outputPer1M: 0.30  },
  "gemini-1.5-pro":                 { inputPer1M: 1.25,  outputPer1M: 5.00  },
  "gemini-2.0-flash-lite":          { inputPer1M: 0.075, outputPer1M: 0.30  },
  // Anthropic
  "claude-sonnet-4-20250514":       { inputPer1M: 3.00,  outputPer1M: 15.00 },
  "claude-opus-4-20250514":         { inputPer1M: 15.00, outputPer1M: 75.00 },
  "claude-haiku-4-5-20251001":      { inputPer1M: 0.80,  outputPer1M: 4.00  },
  // OpenAI
  "gpt-4o":                         { inputPer1M: 2.50,  outputPer1M: 10.00 },
  "gpt-4o-mini":                    { inputPer1M: 0.15,  outputPer1M: 0.60  },
  "o3-mini":                        { inputPer1M: 1.10,  outputPer1M: 4.40  },
};

const DEFAULT_PRICING: ModelPricing = { inputPer1M: 1.00, outputPer1M: 4.00 };

export function getPricing(model: string): ModelPricing {
  // Exact match first
  if (PRICING[model]) return PRICING[model]!;
  // Prefix match (handles dated variants)
  for (const [key, price] of Object.entries(PRICING)) {
    if (model.startsWith(key) || key.startsWith(model)) return price;
  }
  return DEFAULT_PRICING;
}

export function estimateCost(
  model:        string,
  inputTokens:  number,
  outputTokens: number,
): number {
  const p = getPricing(model);
  return (inputTokens / 1_000_000) * p.inputPer1M
       + (outputTokens / 1_000_000) * p.outputPer1M;
}

// ── NodeUsage ─────────────────────────────────────────────────────────────────

export interface NodeUsage {
  nodeId:       string;
  model:        string;
  inputTokens:  number;
  outputTokens: number;
  estimatedCostUsd: number;
  stepCount:    number;
  recordedAt:   number;
}

// ── TokenBudget ───────────────────────────────────────────────────────────────

export class TokenBudget {
  private readonly _config: BudgetConfig;
  private _totalInput  = 0;
  private _totalOutput = 0;
  private _totalCost   = 0;
  private _nodeUsages: NodeUsage[] = [];

  constructor(config: BudgetConfig) {
    this._config = config;
  }

  // ── Record ─────────────────────────────────────────────────────────────────

  record(nodeId: string, model: string, inputTokens: number, outputTokens: number, stepCount = 1): void {
    const cost = estimateCost(model, inputTokens, outputTokens);

    this._totalInput  += inputTokens;
    this._totalOutput += outputTokens;
    this._totalCost   += cost;

    this._nodeUsages.push({
      nodeId,
      model,
      inputTokens,
      outputTokens,
      estimatedCostUsd: cost,
      stepCount,
      recordedAt: Date.now(),
    });
  }

  // ── Read ───────────────────────────────────────────────────────────────────

  get totalInputTokens():  number { return this._totalInput; }
  get totalOutputTokens(): number { return this._totalOutput; }
  get totalTokens():       number { return this._totalInput + this._totalOutput; }
  get estimatedCostUsd():  number { return this._totalCost; }
  get nodeUsages():        NodeUsage[] { return [...this._nodeUsages]; }

  /** Formatted cost string e.g. "$0.0023" */
  get costString(): string {
    return `$${this._totalCost.toFixed(4)}`;
  }

  // ── Limit checks ───────────────────────────────────────────────────────────

  /**
   * Check if any budget limit is exceeded.
   * Returns the reason if exceeded, null if within budget.
   */
  checkLimits(): BudgetExceededReason | null {
    const cfg = this._config;

    if (cfg.maxTokensPerRun && this.totalTokens >= cfg.maxTokensPerRun) {
      return {
        type:    "tokens",
        limit:   cfg.maxTokensPerRun,
        current: this.totalTokens,
        message: `Token limit reached: ${this.totalTokens} / ${cfg.maxTokensPerRun}`,
      };
    }

    if (cfg.maxCostPerRun && this._totalCost >= cfg.maxCostPerRun) {
      return {
        type:    "cost",
        limit:   cfg.maxCostPerRun,
        current: this._totalCost,
        message: `Cost limit reached: ${this.costString} / $${cfg.maxCostPerRun}`,
      };
    }

    return null;
  }

  /**
   * Returns true if we're approaching a limit (within 20%).
   * Useful for deciding when to start compressing context.
   */
  isApproachingLimit(): boolean {
    const cfg = this._config;
    if (cfg.maxTokensPerRun) {
      if (this.totalTokens >= cfg.maxTokensPerRun * 0.8) return true;
    }
    if (cfg.maxCostPerRun) {
      if (this._totalCost >= cfg.maxCostPerRun * 0.8) return true;
    }
    return false;
  }

  // ── Snapshot ───────────────────────────────────────────────────────────────

  snapshot(): BudgetSnapshot {
    return {
      totalInputTokens:  this._totalInput,
      totalOutputTokens: this._totalOutput,
      totalTokens:       this.totalTokens,
      estimatedCostUsd:  this._totalCost,
      costString:        this.costString,
      nodeBreakdown:     this.nodeUsages,
      limits: {
        ...(this._config.maxTokensPerRun !== undefined && { maxTokensPerRun: this._config.maxTokensPerRun }),
        ...(this._config.maxCostPerRun   !== undefined && { maxCostPerRun:   this._config.maxCostPerRun   }),
      },
    };
  }
}

export interface BudgetExceededReason {
  type:    "tokens" | "cost";
  limit:   number;
  current: number;
  message: string;
}

export interface BudgetSnapshot {
  totalInputTokens:  number;
  totalOutputTokens: number;
  totalTokens:       number;
  estimatedCostUsd:  number;
  costString:        string;
  nodeBreakdown:     NodeUsage[];
  limits: {
    maxTokensPerRun?: number;
    maxCostPerRun?:   number;
  };
}
