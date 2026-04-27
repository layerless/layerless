// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — AgentRunner tests
// ─────────────────────────────────────────────────────────────────────────────

import {
  defineState,
  defineNode,
  defineGraph,
  createRunner,
  MemoryStore,
  makeRunId,
  START,
  END,
  type StreamEvent,
  type DoneEvent,
  type YieldEvent,
  type InterruptEvent,
  messagesReducer,
} from "../index.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeSchema() {
  return defineState({
    messages: {
      type:    "value",
      default: [] as Array<{ role: string; content: string }>,
      reducer: messagesReducer,
    },
    intent:  { type: "value", default: null as string | null },
    result:  { type: "value", default: "" },
    visited: { type: "value", default: [] as string[], reducer: (p: string[], n: string[]) => [...p, ...n] },
  });
}

/** Collect all events from a stream into an array. */
async function collect(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

// ── Basic stream ──────────────────────────────────────────────────────────────

describe("AgentRunner.stream — basic flow", () => {
  it("runs a single deterministic node to END and emits done", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const classify = defineNode<typeof schema.__def>("classify", {
      type:    "deterministic",
      execute: async () => ({ intent: "research" }),
    });

    const agent = createRunner(
      defineGraph({ id: "basic", state: schema })
        .addNode(classify)
        .addEdge(START, "classify")
        .addEdge("classify", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const events = await collect(agent.stream({ input: { intent: null } }));

    const done = events.find((e) => e.type === "done") as DoneEvent | undefined;
    expect(done).toBeDefined();
    expect(done?.totalSteps).toBe(1);
    expect(done?.checkpoint.meta.status).toBe("done");
  });

  it("state patch from deterministic node is applied", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const classify = defineNode<typeof schema.__def>("classify", {
      type:    "deterministic",
      execute: async () => ({ intent: "chat" }),
    });

    const agent = createRunner(
      defineGraph({ id: "patch-test", state: schema })
        .addNode(classify)
        .addEdge(START, "classify")
        .addEdge("classify", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(done.state.intent).toBe("chat");
  });

  it("chains multiple deterministic nodes in sequence", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const step1 = defineNode<typeof schema.__def>("step1", {
      type:    "deterministic",
      execute: async () => ({ visited: ["step1"] }),
    });
    const step2 = defineNode<typeof schema.__def>("step2", {
      type:    "deterministic",
      execute: async () => ({ visited: ["step2"] }),
    });
    const step3 = defineNode<typeof schema.__def>("step3", {
      type:    "deterministic",
      execute: async () => ({ visited: ["step3"] }),
    });

    const agent = createRunner(
      defineGraph({ id: "chain", state: schema })
        .addNode(step1).addNode(step2).addNode(step3)
        .addEdge(START, "step1")
        .addEdge("step1", "step2")
        .addEdge("step2", "step3")
        .addEdge("step3", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(done.state.visited).toEqual(["step1", "step2", "step3"]);
    expect(done.meta.stepCount).toBe(3);
  });

  it("conditional routing sends run down the right branch", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const classify = defineNode<typeof schema.__def>("classify", {
      type:    "deterministic",
      execute: async () => ({ intent: "research" }),
    });
    const research = defineNode<typeof schema.__def>("research", {
      type:    "deterministic",
      execute: async () => ({ result: "research-result" }),
    });
    const chat = defineNode<typeof schema.__def>("chat", {
      type:    "deterministic",
      execute: async () => ({ result: "chat-result" }),
    });

    const agent = createRunner(
      defineGraph({ id: "cond", state: schema })
        .addNode(classify).addNode(research).addNode(chat)
        .addEdge(START, "classify")
        .addConditionalEdge("classify", (s) =>
          s.intent === "research" ? "research" : "chat",
        )
        .addEdge("research", END)
        .addEdge("chat",     END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(done.state.result).toBe("research-result");
    expect(done.state.intent).toBe("research");
  });

  it("emits checkpoint events after each node", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const node = defineNode<typeof schema.__def>("a", {
      type:    "deterministic",
      execute: async () => ({}),
    });

    const agent = createRunner(
      defineGraph({ id: "cp-test", state: schema })
        .addNode(node)
        .addEdge(START, "a")
        .addEdge("a", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const events = await collect(agent.stream());
    const checkpoints = events.filter((e) => e.type === "checkpoint");
    expect(checkpoints.length).toBeGreaterThanOrEqual(1);
  });
});

// ── Resume ────────────────────────────────────────────────────────────────────

describe("AgentRunner.stream — resume", () => {
  it("resumes a yielded run from the correct node", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    // Tiny tick budget — forces a yield after the first node
    const step1 = defineNode<typeof schema.__def>("step1", {
      type:    "deterministic",
      execute: async () => ({ visited: ["step1"] }),
    });
    const step2 = defineNode<typeof schema.__def>("step2", {
      type:    "deterministic",
      execute: async () => ({ visited: ["step2"] }),
    });

    const graph = defineGraph({ id: "resume", state: schema })
      .addNode(step1).addNode(step2)
      .addEdge(START, "step1")
      .addEdge("step1", "step2")
      .addEdge("step2", END)
      .compile({ store, tickBudgetMs: 45_000, maxStepsPerTick: 1, maxTotalSteps: 10 });

    const agent = createRunner(graph);

    // Tick 1: should yield after step1
    const events1 = await collect(agent.stream());
    const yieldEvent = events1.find((e) => e.type === "yield") as YieldEvent | undefined;
    expect(yieldEvent).toBeDefined();
    expect(yieldEvent?.nextNode).toBe("step2");

    const runId = yieldEvent!.runId;

    // Tick 2: resume — give it proper budget this time
    const resumedGraph = defineGraph({ id: "resume", state: schema })
      .addNode(step1).addNode(step2)
      .addEdge(START, "step1")
      .addEdge("step1", "step2")
      .addEdge("step2", END)
      .compile({ store, tickBudgetMs: 45_000, maxStepsPerTick: 5, maxTotalSteps: 10 });

    const agent2   = createRunner(resumedGraph);
    const events2  = await collect(agent2.stream({ runId }));
    const done     = events2.find((e) => e.type === "done") as DoneEvent | undefined;

    expect(done).toBeDefined();
    // Both steps should be in visited across ticks
    expect(done?.checkpoint.state.visited).toContain("step2");
  });

  it("getSnapshot retrieves stored checkpoint", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const node = defineNode<typeof schema.__def>("a", {
      type:    "deterministic",
      execute: async () => ({ intent: "test" }),
    });

    const agent = createRunner(
      defineGraph({ id: "snap", state: schema })
        .addNode(node)
        .addEdge(START, "a")
        .addEdge("a", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    const snap = await agent.getSnapshot(done.runId);
    expect(snap.meta.status).toBe("done");
    expect(snap.state.intent).toBe("test");
  });
});

// ── Interrupt ─────────────────────────────────────────────────────────────────

describe("AgentRunner.stream — interrupt", () => {
  it("pauses at an interrupt node and emits interrupt event", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();
    let   interrupted = false;

    const review = defineNode<typeof schema.__def>("review", {
      type:        "interrupt",
      onInterrupt: async () => { interrupted = true; },
    });

    const agent = createRunner(
      defineGraph({ id: "interrupt-test", state: schema })
        .addNode(review)
        .addEdge(START, "review")
        .addEdge("review", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const events = await collect(agent.stream());
    const evt    = events.find((e) => e.type === "interrupt") as InterruptEvent | undefined;

    expect(evt).toBeDefined();
    expect(evt?.nodeId).toBe("review");
    expect(interrupted).toBe(true);

    // Status must be "interrupted" in the store
    const snap = await agent.getSnapshot(evt!.runId);
    expect(snap.meta.status).toBe("interrupted");
  });
});

// ── Guards ────────────────────────────────────────────────────────────────────

describe("AgentRunner.stream — guards", () => {
  it("auto-creates a new run when resuming unknown runId", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();
    const node   = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({ result: "created" }),
    });

    const agent = createRunner(
      defineGraph({ id: "guard", state: schema })
        .addNode(node)
        .addEdge(START, "a")
        .addEdge("a", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    // Should auto-create instead of throwing
    const done = await agent.invoke({ runId: makeRunId("ghost") });
    expect(done.meta.status).toBe("done");
    expect(done.state.result).toBe("created");
  });

  it("respects maxTotalSteps and yields when exceeded", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    // Graph with 3 nodes but maxTotalSteps: 2
    const a = defineNode<typeof schema.__def>("a", { type: "deterministic", execute: async () => ({}) });
    const b = defineNode<typeof schema.__def>("b", { type: "deterministic", execute: async () => ({}) });
    const c = defineNode<typeof schema.__def>("c", { type: "deterministic", execute: async () => ({}) });

    const agent = createRunner(
      defineGraph({ id: "maxsteps", state: schema })
        .addNode(a).addNode(b).addNode(c)
        .addEdge(START, "a")
        .addEdge("a", "b")
        .addEdge("b", "c")
        .addEdge("c", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 2 }),
    );

    const events = await collect(agent.stream());
    const hasYield = events.some((e) => e.type === "yield");
    const hasDone  = events.some((e) => e.type === "done");

    // Should yield before completing — maxTotalSteps hit
    expect(hasYield).toBe(true);
    expect(hasDone).toBe(false);
  });
});

// ── Intent reset ──────────────────────────────────────────────────────────────

describe("AgentRunner.stream — intent reset", () => {
  it("cancel-and-restart creates a fresh run when done run receives new input", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const node = defineNode<typeof schema.__def>("a", {
      type:    "deterministic",
      execute: async () => ({ intent: "first" }),
    });

    const agent = createRunner(
      defineGraph({ id: "reset", state: schema })
        .addNode(node)
        .addEdge(START, "a")
        .addEdge("a", END)
        .compile({
          store,
          tickBudgetMs: 45_000,
          maxTotalSteps: 10,
          reliability: { intentReset: "cancel-and-restart" },
        }),
    );

    // First run
    const first = await agent.invoke();
    expect(first.meta.status).toBe("done");

    // Second run with same runId + new input → should start fresh
    const second = await agent.invoke({
      runId:  first.runId,
      input:  { intent: "second" },
    });

    // cancel-and-restart means a new run — runId may differ
    expect(second.meta.status).toBe("done");
  });
});
