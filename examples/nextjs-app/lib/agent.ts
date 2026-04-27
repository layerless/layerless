// lib/agent.ts
// ─────────────────────────────────────────────────────────────────────────────
// Define your Layerless agent once — import it in any route handler.
// ─────────────────────────────────────────────────────────────────────────────

import {
  defineState,
  defineGraph,
  defineNode,
  createLlmClient,
  messagesReducer,
  START,
  END,
} from "@layerless/core";
import { VercelKVStore } from "@layerless/core";
import { kv } from "@vercel/kv";          // swap for MemoryStore in dev
import { createRunner } from "@layerless/core";

// ── State ─────────────────────────────────────────────────────────────────────

export const AgentState = defineState({
  messages: {
    type:    "value",
    default: [] as Array<{ role: string; content: string }>,
    reducer: messagesReducer,
  },
  intent:  { type: "value", default: null as string | null },
  result:  { type: "value", default: "" },
  sources: { type: "value", default: [] as string[] },
});

const MODEL = process.env["LLM_MODEL"] ?? "gemini-2.5-flash-preview-04-17";

// ── Nodes ─────────────────────────────────────────────────────────────────────

const classifyIntent = defineNode<typeof AgentState.__def>("classify_intent", {
  type: "deterministic",
  execute: async (state) => ({
    intent: (state.messages.at(-1)?.content ?? "").toLowerCase().includes("research")
      ? "research"
      : "chat",
  }),
});

const researchNode = defineNode<typeof AgentState.__def>("research", {
  type:            "ai",
  model:           MODEL,
  system:          "You are a thorough research assistant. Provide detailed, well-structured answers.",
  maxStepsPerTick: 4,
  onComplete:      async (result) => ({ result: result.text ?? "" }),
});

const chatNode = defineNode<typeof AgentState.__def>("chat", {
  type:            "ai",
  model:           MODEL,
  system:          "You are a helpful, friendly assistant.",
  maxStepsPerTick: 2,
  onComplete:      async (result) => ({ result: result.text ?? "" }),
});

// ── Graph ─────────────────────────────────────────────────────────────────────

const graph = defineGraph({
  id:    "my-agent",
  state: AgentState,
  llm:   createLlmClient({ model: MODEL }),

  budget: {
    maxTokensPerRun:  100_000,
    maxCostPerRun:    0.25,
    onBudgetExceeded: "yield",
  },

  context: {
    maxHistoryTokens: 60_000,
    strategy:         "sliding-window",
    windowSize:       20,
  },
})
  .addNode(classifyIntent)
  .addNode(researchNode)
  .addNode(chatNode)
  .addEdge(START, "classify_intent")
  .addConditionalEdge("classify_intent", (s) =>
    s.intent === "research" ? "research" : "chat",
  )
  .addEdge("research", END)
  .addEdge("chat",     END)
  .compile({
    store:         new VercelKVStore({ kv, namespace: "my-agent" }),
    tickBudgetMs:  50_000,   // yield 10s before Vercel's 60s limit
    maxTotalSteps: 30,
    reliability: {
      toolRetry:   { attempts: 3, backoffMs: 500 },
      intentReset: "cancel-and-restart",
    },
  });

export const agent = createRunner(graph);
