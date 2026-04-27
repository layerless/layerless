# Getting Started with Layerless

Build your first agent in 5 minutes.

## Prerequisites

- Node.js 18+
- A Gemini, Anthropic, or OpenAI API key

## Install

```bash
npm install @layerless/core
```

## Set your API key

```bash
# Pick one
export GEMINI_API_KEY=AIza...
export ANTHROPIC_API_KEY=sk-ant-...
export OPENAI_API_KEY=sk-...
```

## Your first agent

Create `agent.ts`:

```ts
import {
  defineGraph, defineNode, defineState,
  createRunner, createLlmClient,
  MemoryStore, messagesReducer,
  platformBudget, START, END,
} from "@layerless/core";

// 1. State
const schema = defineState({
  messages: {
    type:    "value",
    default: [] as Array<{ role: "user" | "assistant"; content: string }>,
    reducer: messagesReducer,
  },
  response: { type: "value", default: "" },
});

// 2. Node
const chat = defineNode<typeof schema.__def>("chat", {
  type:   "ai",
  system: "You are a helpful assistant.",
  onComplete: async (result) => ({
    response: result.text ?? "",
    messages: [{ role: "assistant" as const, content: result.text ?? "" }],
  }),
});

// 3. Graph
const graph = defineGraph({
  id:  "my-agent",
  state: schema,
  llm:   createLlmClient(),
})
  .addNode(chat)
  .addEdge(START, "chat")
  .addEdge("chat", END)
  .compile({
    store:         new MemoryStore(),
    tickBudgetMs:  platformBudget(),
    maxTotalSteps: 20,
    budget:        { maxCostPerRun: 0.10, onBudgetExceeded: "yield" },
    reliability:   { intentReset: "cancel-and-restart" },
  });

// 4. Run
const agent = createRunner(graph);

const done = await agent.invoke({
  input: { messages: [{ role: "user", content: "What is 2 + 2?" }] },
});

console.log(done.state.response);
// "2 + 2 equals 4."

// Send a follow-up — state persists automatically
const done2 = await agent.invoke({
  runId: done.runId,  // same session
  input: { messages: [{ role: "user", content: "And 4 + 4?" }] },
});

console.log(done2.state.response);
// "4 + 4 equals 8."
```

Run it:

```bash
npx tsx agent.ts
```

## Add persistence with Supabase

Swap `MemoryStore` for `SupabaseStore`:

```ts
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);
```

**Option A — Use the CLI to generate an adapter for your existing table:**

```bash
npx @layerless/cli init --db postgres://... --table your_table
```

**Option B — Use the built-in SupabaseStore with a new table:**

```ts
import { SupabaseStore } from "@layerless/core";

// Requires a `sessions` table with columns:
// session_id text, tenant_id text, data jsonb, updated_at timestamptz
const store = new SupabaseStore({ supabase });
```

## Use in Next.js (Pages Router)

```ts
// pages/api/chat.ts
import { createRunner, createLlmClient, SupabaseStore, platformBudget } from "@layerless/core";

const agent = createRunner(graph.compile({
  store:        new SupabaseStore({ supabase }),
  tickBudgetMs: platformBudget(),  // auto-detects Vercel
  maxTotalSteps: 20,
}));

export default async function handler(req, res) {
  const { message, session_id, tenant_id } = req.body;

  const done = await agent.invoke({
    runId:    SupabaseStore.makeRunId(session_id, tenant_id),
    input:    { messages: [{ role: "user", content: message }] },
    metadata: { session_id, tenant_id },
  });

  res.json({ message: done.state.response });
}
```

State persists to Supabase after every node. Cold starts are handled automatically.

## Add contracts

Enforce business rules at the state transition level:

```ts
const checkout = defineNode("checkout", {
  type: "deterministic",
  execute: async (state) => { ... },

  contracts: {
    pre: [
      { check: (s) => s.cart.length > 0,    message: "Cart cannot be empty" },
      { check: (s) => s.customer !== null,   message: "Must be logged in" },
    ],
    post: [
      { check: (s) => s.orderConfirmed,      message: "Order must be confirmed" },
    ],
    onViolation: "interrupt",
  },
});
```

## Next steps

- [API Reference](./api-reference.md)
- [Platform Guide](./platform-guide.md)
- [Examples](../examples/)
- [npm — @layerless/core](https://www.npmjs.com/package/@layerless/core)
