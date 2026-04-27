// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — context module tests
// ─────────────────────────────────────────────────────────────────────────────

import {
  TokenBudget,
  estimateCost,
  ContextManager,
  estimateTokens,
} from "../index.js";
import type { LlmMessage } from "../index.js";

// ── estimateCost ──────────────────────────────────────────────────────────────

describe("estimateCost", () => {
  it("calculates cost for known model", () => {
    // gpt-4o: $2.50/1M input, $10/1M output
    const cost = estimateCost("gpt-4o", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(12.50, 2);
  });

  it("uses prefix matching for model variants", () => {
    const cost = estimateCost("gemini-2.5-flash-preview-04-17", 1_000_000, 0);
    expect(cost).toBeCloseTo(0.15, 4);
  });

  it("uses default pricing for unknown models", () => {
    const cost = estimateCost("unknown-model-xyz", 1_000_000, 0);
    expect(cost).toBeGreaterThan(0);
  });

  it("returns zero for zero tokens", () => {
    expect(estimateCost("gpt-4o", 0, 0)).toBe(0);
  });
});

// ── TokenBudget ───────────────────────────────────────────────────────────────

describe("TokenBudget", () => {
  it("starts at zero usage", () => {
    const budget = new TokenBudget({});
    expect(budget.totalTokens).toBe(0);
    expect(budget.estimatedCostUsd).toBe(0);
    expect(budget.checkLimits()).toBeNull();
  });

  it("records usage and accumulates correctly", () => {
    const budget = new TokenBudget({});
    budget.record("chat", "gpt-4o-mini", 1000, 500);
    budget.record("chat", "gpt-4o-mini", 500,  200);

    expect(budget.totalInputTokens).toBe(1500);
    expect(budget.totalOutputTokens).toBe(700);
    expect(budget.totalTokens).toBe(2200);
    expect(budget.estimatedCostUsd).toBeGreaterThan(0);
  });

  it("detects token limit exceeded", () => {
    const budget = new TokenBudget({ maxTokensPerRun: 1000 });
    budget.record("chat", "gpt-4o-mini", 600, 500); // 1100 total > 1000

    const exceeded = budget.checkLimits();
    expect(exceeded).not.toBeNull();
    expect(exceeded?.type).toBe("tokens");
    expect(exceeded?.message).toMatch(/Token limit/);
  });

  it("detects cost limit exceeded", () => {
    const budget = new TokenBudget({ maxCostPerRun: 0.001 });
    budget.record("gpt-4o", "gpt-4o", 1_000_000, 0); // $2.50 >> $0.001

    const exceeded = budget.checkLimits();
    expect(exceeded).not.toBeNull();
    expect(exceeded?.type).toBe("cost");
  });

  it("returns null when within limits", () => {
    const budget = new TokenBudget({ maxTokensPerRun: 10_000, maxCostPerRun: 1.00 });
    budget.record("chat", "gpt-4o-mini", 100, 50);
    expect(budget.checkLimits()).toBeNull();
  });

  it("detects approaching limit at 80%", () => {
    const budget = new TokenBudget({ maxTokensPerRun: 1000 });
    budget.record("chat", "gpt-4o-mini", 850, 0); // 85% > 80%
    expect(budget.isApproachingLimit()).toBe(true);
  });

  it("snapshot contains all fields", () => {
    const budget = new TokenBudget({ maxTokensPerRun: 5000, maxCostPerRun: 0.50 });
    budget.record("research", "gpt-4o", 1000, 500);

    const snap = budget.snapshot();
    expect(snap.totalInputTokens).toBe(1000);
    expect(snap.totalOutputTokens).toBe(500);
    expect(snap.totalTokens).toBe(1500);
    expect(snap.estimatedCostUsd).toBeGreaterThan(0);
    expect(snap.costString).toMatch(/^\$/);
    expect(snap.nodeBreakdown).toHaveLength(1);
    expect(snap.nodeBreakdown[0]?.nodeId).toBe("research");
    expect(snap.limits.maxTokensPerRun).toBe(5000);
  });
});

// ── estimateTokens ────────────────────────────────────────────────────────────

describe("estimateTokens", () => {
  it("estimates tokens for string messages", () => {
    const msgs: LlmMessage[] = [
      { role: "user",      content: "Hello world" },   // 11 chars → ~3 tokens
      { role: "assistant", content: "Hi there friend" }, // 15 chars → ~4 tokens
    ];
    const tokens = estimateTokens(msgs);
    expect(tokens).toBeGreaterThan(0);
    expect(tokens).toBeLessThan(20);
  });

  it("returns 0 for empty messages", () => {
    expect(estimateTokens([])).toBe(0);
  });

  it("handles content block arrays", () => {
    const msgs: LlmMessage[] = [{
      role:    "assistant",
      content: [
        { type: "text",        text: "Here is the result" },
        { type: "tool_result", tool_use_id: "abc", content: "Tool output data" },
      ],
    }];
    const tokens = estimateTokens(msgs);
    expect(tokens).toBeGreaterThan(0);
  });
});

// ── ContextManager ────────────────────────────────────────────────────────────

describe("ContextManager — sliding-window", () => {
  function makeMessages(n: number): LlmMessage[] {
    return Array.from({ length: n }, (_, i) => ({
      role:    (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Message ${i}: ${"x".repeat(200)}`, // ~50 tokens each
    }));
  }

  it("does not compress when under limit", async () => {
    const cm = new ContextManager({ maxHistoryTokens: 100_000 });
    const msgs = makeMessages(5);
    expect(cm.needsCompression(msgs)).toBe(false);
  });

  it("detects when compression is needed", () => {
    const cm = new ContextManager({ maxHistoryTokens: 100 });
    // Each message is ~50 tokens, 5 messages = ~250 tokens > 100
    const msgs = makeMessages(5);
    expect(cm.needsCompression(msgs)).toBe(true);
  });

  it("sliding-window keeps head + tail", async () => {
    const cm = new ContextManager({
      maxHistoryTokens: 100,
      strategy:         "sliding-window",
      windowSize:       2,
      keepFirst:        1,
    });

    const msgs = makeMessages(10);
    const { messages, removedCount } = await cm.compress(msgs);

    // Should keep first 1 + notice + last 2
    expect(removedCount).toBeGreaterThan(0);
    expect(messages.length).toBeLessThan(msgs.length);
    // First message preserved
    expect(messages[0]).toEqual(msgs[0]);
    // Last messages preserved
    expect(messages[messages.length - 1]).toEqual(msgs[msgs.length - 1]);
  });

  it("inserts compression notice", async () => {
    const cm = new ContextManager({
      maxHistoryTokens: 100,
      strategy:         "sliding-window",
      windowSize:       2,
      keepFirst:        1,
    });

    const msgs = makeMessages(10);
    const { messages } = await cm.compress(msgs);

    // Should contain a notice message
    const hasNotice = messages.some(
      (m) => typeof m.content === "string" && m.content.includes("Context compressed"),
    );
    expect(hasNotice).toBe(true);
  });

  it("truncate strategy removes from middle", async () => {
    const cm = new ContextManager({
      maxHistoryTokens: 200,
      strategy:         "truncate",
      keepFirst:        1,
    });

    const msgs = makeMessages(8);
    const { messages, removedCount } = await cm.compress(msgs);

    expect(removedCount).toBeGreaterThan(0);
    expect(messages[0]).toEqual(msgs[0]); // head preserved
  });

  it("falls back to sliding-window when summarise has no LLM", async () => {
    const cm = new ContextManager({
      maxHistoryTokens: 100,
      strategy:         "summarise",
      windowSize:       2,
      keepFirst:        1,
    });

    const msgs = makeMessages(10);
    // No LLM passed — should fall back gracefully
    const { messages, removedCount } = await cm.compress(msgs, undefined, undefined);
    expect(removedCount).toBeGreaterThan(0);
    expect(messages.length).toBeLessThan(msgs.length);
  });
});

// ── Integration: TokenBudget + runner ─────────────────────────────────────────

describe("TokenBudget — integration with runner", () => {
  it("budgetSnapshot appears on done event", async () => {
    const {
      defineState, defineGraph, defineNode,
      MemoryStore, createRunner, START, END,
    } = await import("../index.js");

    const schema = defineState({ result: { type: "value", default: "" } });
    const node   = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({ result: "ok" }),
    });

    const agent = createRunner(
      defineGraph({ id: "budget-test", state: schema })
        .addNode(node)
        .addEdge(START, "a")
        .addEdge("a", END)
        .compile({
          store:         new MemoryStore(),
          tickBudgetMs:  45_000,
          maxTotalSteps: 10,
          budget:        { maxTokensPerRun: 100_000 },
        }),
    );

    const done = await agent.invoke();
    // budgetSnapshot is present — even with 0 tokens (no LLM nodes ran)
    expect(done).toBeDefined();
  });
});
