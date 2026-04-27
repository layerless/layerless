// ─────────────────────────────────────────────────────────────────────────────
// layerless.config.ts
//
// Switch providers by changing ONE line.
// Set the matching env variable before running:
//
//   $env:ANTHROPIC_API_KEY = "sk-ant-..."
//   $env:GEMINI_API_KEY    = "AIza..."
//   $env:OPENAI_API_KEY    = "sk-..."
// ─────────────────────────────────────────────────────────────────────────────

import {
  defineState, defineGraph, defineNode,
  MemoryStore, createLlmClient,
  messagesReducer, START, END,
} from "./packages/core/src/index.js";

const MODEL = "gemini-2.5-flash";

const AgentState = defineState({
  messages: { type: "value", default: [] as Array<{role:string;content:string}>, reducer: messagesReducer },
  intent:   { type: "value", default: null as string | null },
  result:   { type: "value", default: "" },
});

const classifyIntent = defineNode<typeof AgentState.__def>("classify_intent", {
  type: "deterministic",
  execute: async (state) => ({
    intent: (state.messages.at(-1)?.content ?? "").toLowerCase().includes("research") ? "research" : "chat",
  }),
});

const researchNode = defineNode<typeof AgentState.__def>("research", {
  type: "ai", model: MODEL,
  system: "You are a thorough research assistant. Answer in detail.",
  maxStepsPerTick: 3,
  onComplete: async (result) => ({ result: result.text ?? "" }),
});

const chatNode = defineNode<typeof AgentState.__def>("chat", {
  type: "ai", model: MODEL,
  system: "You are a friendly, helpful assistant. Keep responses concise.",
  maxStepsPerTick: 2,
  onComplete: async (result) => ({ result: result.text ?? "" }),
});

export default defineGraph({
  id:    "layerless-agent",
  state: AgentState,
  llm:   createLlmClient({ model: MODEL }),

  // v0.6 — token budgeting
  budget: {
    maxTokensPerRun:  50_000,   // hard cap per run
    maxCostPerRun:    0.10,     // max $0.10 per run
    onBudgetExceeded: "yield",  // yield gracefully instead of crashing
  },

  // v0.6 — context compression
  context: {
    maxHistoryTokens: 30_000,        // compress when history > 30k tokens
    strategy:         "sliding-window",
    windowSize:       20,
    keepFirst:        1,
  },
})
  .addNode(classifyIntent)
  .addNode(researchNode)
  .addNode(chatNode)
  .addEdge(START, "classify_intent")
  .addConditionalEdge("classify_intent", (s) => s.intent === "research" ? "research" : "chat")
  .addEdge("research", END)
  .addEdge("chat", END)
  .compile({
    store:         new MemoryStore(),
    tickBudgetMs:  45_000,
    maxTotalSteps: 20,
    reliability:   { intentReset: "cancel-and-restart" },
  });