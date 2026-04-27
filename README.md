# ⬡ Layerless

**The serverless-native TypeScript agent framework.**

Zero schema migration. State survives cold starts. Works on any platform.

[![npm version](https://img.shields.io/npm/v/@layerless/core.svg)](https://www.npmjs.com/package/@layerless/core)
[![npm downloads](https://img.shields.io/npm/dm/@layerless/core.svg)](https://www.npmjs.com/package/@layerless/core)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

```bash
npm install @layerless/core
```

---

## The problem

Every AI agent framework forces you to adopt their schema, their database, their infrastructure. You spend days migrating your existing data before writing a single line of agent logic.

And on serverless platforms (Vercel, AWS Lambda), your agent loses its state on every cold start — unless you manually save it everywhere. Miss one `saveSession()` call and your customer starts over.

## What Layerless does differently

**Layerless adopts YOUR schema. Not the other way around.**

```bash
# Point it at your existing database
npx @layerless/cli init --db postgres://... --table sessions

# Get a working store adapter in 30 seconds
# Zero schema changes. Zero migrations.
```

And state persistence is automatic — no `saveSession()` calls anywhere:

```ts
// Before Layerless — 25 lines, 15 places to forget saveSession()
const existing = await store.get(runId);
if (!existing) {
  const initial = createInitialCheckpoint(State, { runId, ... });
  await store.set(runId, initial, 0);
} else {
  const updated = { ...existing, state: { ...existing.state,
    messages: [...existing.state.messages, userMsg] }};
  await store.set(runId, updated, existing.meta.version);
}
const done = await agent.invoke({ runId, metadata });

// After Layerless — 3 lines, zero saveSession() calls
const done = await agent.invoke({
  runId:    SessionsStore.makeRunId(session_id, tenant_id),
  input:    { messages: [{ role: "user", content: message }] },
  metadata: { session_id, tenant_id },
});
```

---

## Quick start

```ts
import {
  defineGraph, defineNode, defineState,
  createRunner, createLlmClient,
  MemoryStore, messagesReducer,
  platformBudget,
  START, END,
} from "@layerless/core";

// 1. Define your state
const schema = defineState({
  messages: {
    type:    "value",
    default: [] as Array<{ role: "user" | "assistant"; content: string }>,
    reducer: messagesReducer,
  },
  response: { type: "value", default: "" },
});

// 2. Define nodes
const chat = defineNode<typeof schema.__def>("chat", {
  type:   "ai",
  model:  "gemini-2.5-flash",
  system: "You are a helpful assistant.",
  onComplete: async (result) => ({
    response: result.text ?? "",
    messages: [{ role: "assistant" as const, content: result.text ?? "" }],
  }),
});

// 3. Build the graph
const graph = defineGraph({ id: "my-agent", state: schema, llm: createLlmClient() })
  .addNode(chat)
  .addEdge(START, "chat")
  .addEdge("chat", END)
  .compile({
    store:         new MemoryStore(),
    tickBudgetMs:  platformBudget(),  // auto-detects Vercel, Railway, Lambda, etc.
    maxTotalSteps: 20,
  });

// 4. Run
const agent = createRunner(graph);
const done  = await agent.invoke({
  input: { messages: [{ role: "user", content: "Hello!" }] },
});

console.log(done.state.response);
// "Hello! How can I help you today?"
```

---

## Works on any platform

```ts
.compile({
  store,
  tickBudgetMs: platformBudget(), // ← one line, works everywhere
  maxTotalSteps: 20,
})
```

| Platform | Auto-detected | Budget |
|---|---|---|
| Vercel Serverless | ✅ | 25s |
| Vercel Pro | ✅ | 55s |
| AWS Lambda | ✅ | timeout - 5s |
| Railway | ✅ | 5 min |
| Render | ✅ | 5 min |
| Fly.io | ✅ | 5 min |
| Local / VPS | ✅ | 5 min |

---

## Core features

### Zero schema migration

```bash
npx @layerless/cli init --db postgres://user:pass@host/db --table sessions
```

Reads your real table, samples your data, detects your JSON blob structure, generates a working TypeScript store adapter. Your table stays exactly as it is.

### Runtime contracts

Enforce business logic at the state transition level — not in LLM prompts:

```ts
const bookAppointment = defineNode("book_appointment", {
  type: "deterministic",
  execute: async (state) => { ... },

  contracts: {
    pre: [
      { check: (s) => s.context.emergencyAsked === true,
        message: "Cannot book before emergency check" },
      { check: (s) => s.customer !== null,
        message: "Customer must be identified first" },
    ],
    post: [
      { check: (s) => s.context.bookingComplete === true,
        message: "Booking must be confirmed" },
    ],
    onViolation: "interrupt",
  },
});
```

### Built-in analytics — free, in your own database

```ts
import { SupabaseAnalyticsStore, AnalyticsManager } from "@layerless/core";

const analytics = new SupabaseAnalyticsStore({ supabase });
defineGraph({ id: "my-agent", state, analytics });

// Query from anywhere
const mgr   = new AnalyticsManager(analytics, "my-agent");
const stats = await mgr.summary({ from: "2026-04-01" });
// { totalRuns: 1240, successRate: 0.97, avgCostUsd: 0.0003 }

const nodes = await mgr.byNode();
// { chat: { runs: 892, avgDurationMs: 1200, contractViolations: 3 } }
```

No LangSmith subscription. Data lives in your Supabase.

### Dynamic agent spawning

```ts
const orchestrator = defineNode("orchestrator", {
  type: "deterministic",
  execute: async (state, ctx) => {
    const research = await ctx.spawn("researcher",   { input: { topic: state.query } });
    const verified = await ctx.spawn("fact_checker", { input: { content: research.state.result } });
    const article  = await ctx.spawn("writer",       { input: { facts: verified.state.result } });
    return { response: article.state.result };
  },
});
```

### Parallel agents

```ts
graph
  .addParallelEdge("fetch", ["analyst", "summarizer"])
  .addMergeEdge(["analyst", "summarizer"], "combine")
```

### Multi-tenant isolation

```ts
defineGraph({
  id: "my-agent",
  state,
  tenant: {
    isolationKey:      (ctx) => ctx.metadata.tenantId as string,
    maxConcurrentRuns: 10,
    maxCostPerDay:     5.00,
    plans: {
      free:  { maxCostPerRun: 0.05 },
      pro:   { maxCostPerRun: 0.50 },
    },
    getPlan: (ctx) => ctx.metadata.plan as string ?? "free",
  },
})
```

### Compile-time production checklist

```
⚠ [layerless:my-agent] No token budget set. A runaway agent loop can
  generate large API bills. Add: budget: { maxCostPerRun: 0.50 }

⚠ [layerless:my-agent] No intentReset policy. Concurrent messages
  will corrupt state. Add: reliability: { intentReset: "cancel-and-restart" }
```

Caught at compile time — not in production at 2am.

---

## LLM support

```ts
// Auto-detects from environment variables
const llm = createLlmClient();
// GEMINI_API_KEY     → Gemini
// ANTHROPIC_API_KEY  → Claude
// OPENAI_API_KEY     → OpenAI

// Or explicit
const llm = createLlmClient({ model: "gemini-2.5-flash" });
const llm = createLlmClient({ model: "claude-sonnet-4-5-20251001" });
const llm = createLlmClient({ model: "gpt-4o" });
```

---

## Store adapters

```ts
// Development
new MemoryStore()

// Supabase (zero schema changes)
new SupabaseStore({ supabase })

// Vercel KV
new VercelKVStore({ kv })

// Any database — generate with CLI
npx @layerless/cli init --db postgres://... --table your_table
```

---

## CLI

```bash
# Generate store adapter from your existing database
npx @layerless/cli init --db postgres://... --table sessions

# Start local dev server
npx @layerless/cli dev

# Replay a production run locally for debugging
npx @layerless/cli replay --runId run_17759abc
```

---

## Real-world proof

Layerless powers [PipePal](https://pipepal.io) — an AI customer service platform for home service businesses. We replaced a 1400-line orchestrator with 150 lines and eliminated 15 manual `saveSession()` calls. State now survives cold starts automatically.

**Before:**
- 1400-line `chat.js` with scattered state management
- 15 `saveSession()` calls — miss one = state lost on cold restart
- Manual DB reads at the start of every request

**After:**
- 150-line agent definition
- Zero `saveSession()` calls
- State persists automatically after every node
- Cold start test: server restarted mid-conversation, resumed perfectly

---

## vs other frameworks

| | LangGraph | Mastra | Cloudflare Agents | **Layerless** |
|---|---|---|---|---|
| Serverless-native | ❌ | Partial | ✅ their platform | ✅ any platform |
| Zero schema migration | ❌ | ❌ | ❌ | ✅ |
| Runtime contracts | ❌ | ❌ | ❌ | ✅ |
| Built-in analytics | ❌ | ✅ paid | ❌ | ✅ free, your DB |
| Multi-tenant built-in | ❌ | ❌ | ❌ | ✅ |
| Platform lock-in | Medium | Medium | Heavy | None |
| Auto-detects platform | ❌ | ❌ | ❌ | ✅ |

---

## Packages

| Package | Version | Description |
|---|---|---|
| `@layerless/core` | [![npm](https://img.shields.io/npm/v/@layerless/core.svg)](https://www.npmjs.com/package/@layerless/core) | Core framework |
| `@layerless/cli` | [![npm](https://img.shields.io/npm/v/@layerless/cli.svg)](https://www.npmjs.com/package/@layerless/cli) | CLI tools |

---

## License

MIT © [Layerless](https://github.com/layerless)
