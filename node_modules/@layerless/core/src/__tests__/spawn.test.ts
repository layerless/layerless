// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — spawnAgent tests (v1.1)
// ─────────────────────────────────────────────────────────────────────────────

import {
  defineState,
  defineGraph,
  defineNode,
  createRunner,
  MemoryStore,
  SpawnRegistry,
  START,
  END,
} from "../index.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeSubAgentGraph(store: MemoryStore, name: string, result: string) {
  const schema = defineState({
    task:   { type: "value", default: "" },
    result: { type: "value", default: "" },
  });
  const node = defineNode<typeof schema.__def>(name, {
    type:    "deterministic",
    execute: async (state) => ({ result: `${result}: ${state.task}` }),
  });
  return defineGraph({ id: name, state: schema })
    .addNode(node)
    .addEdge(START, name)
    .addEdge(name, END)
    .compile({ store, tickBudgetMs: 30_000, maxTotalSteps: 10 });
}

// ── SpawnRegistry ─────────────────────────────────────────────────────────────

describe("SpawnRegistry", () => {
  it("registers and retrieves graphs", () => {
    const store    = new MemoryStore();
    const registry = new SpawnRegistry();
    const graph    = makeSubAgentGraph(store, "researcher", "research");

    registry.register("researcher", graph);
    expect(registry.has("researcher")).toBe(true);
    expect(registry.get("researcher")).toBe(graph);
  });

  it("returns null for unknown agent", () => {
    const registry = new SpawnRegistry();
    expect(registry.get("unknown")).toBeNull();
  });

  it("lists registered agents", () => {
    const store    = new MemoryStore();
    const registry = new SpawnRegistry();
    registry.register("a", makeSubAgentGraph(store, "a", "result-a"));
    registry.register("b", makeSubAgentGraph(store, "b", "result-b"));
    expect(registry.list()).toEqual(expect.arrayContaining(["a", "b"]));
  });
});

// ── ctx.spawn() ───────────────────────────────────────────────────────────────

describe("ctx.spawn — basic", () => {
  it("throws when no registry configured", async () => {
    const schema = defineState({ result: { type: "value", default: "" } });
    const store  = new MemoryStore();

    const node = defineNode<typeof schema.__def>("orchestrator", {
      type:    "deterministic",
      execute: async (state, ctx) => {
        await ctx.spawn("researcher", { maxSteps: 5 });
        return {};
      },
    });

    const agent = createRunner(
      defineGraph({ id: "no-registry", state: schema })
        .addNode(node)
        .addEdge(START, "orchestrator")
        .addEdge("orchestrator", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    await expect(agent.invoke()).rejects.toThrow(/no SpawnRegistry/);
  });

  it("throws when agent not in registry", async () => {
    const schema   = defineState({ result: { type: "value", default: "" } });
    const store    = new MemoryStore();
    const registry = new SpawnRegistry();

    const node = defineNode<typeof schema.__def>("orchestrator", {
      type:    "deterministic",
      execute: async (state, ctx) => {
        await ctx.spawn("ghost");
        return {};
      },
    });

    const agent = createRunner(
      defineGraph({ id: "bad-spawn", state: schema, spawnRegistry: registry })
        .addNode(node)
        .addEdge(START, "orchestrator")
        .addEdge("orchestrator", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    await expect(agent.invoke()).rejects.toThrow(/not found in registry/);
  });

  it("spawns a sub-agent and returns its result", async () => {
    const store    = new MemoryStore();
    const registry = new SpawnRegistry();

    // Sub-agent
    const subSchema = defineState({
      task:   { type: "value", default: "" },
      result: { type: "value", default: "" },
    });
    const subNode = defineNode<typeof subSchema.__def>("worker", {
      type:    "deterministic",
      execute: async (state) => ({ result: `processed: ${state.task}` }),
    });
    const subGraph = defineGraph({ id: "worker", state: subSchema })
      .addNode(subNode)
      .addEdge(START, "worker")
      .addEdge("worker", END)
      .compile({ store, tickBudgetMs: 30_000, maxTotalSteps: 5 });

    registry.register("worker", subGraph);

    // Parent agent
    const parentSchema = defineState({ result: { type: "value", default: "" } });
    const parentNode   = defineNode<typeof parentSchema.__def>("orchestrator", {
      type:    "deterministic",
      execute: async (state, ctx) => {
        const res = await ctx.spawn("worker", {
          input:    { task: "quantum computing" } as never,
          maxSteps: 5,
        });
        return { result: String(res.state.result) };
      },
    });

    const agent = createRunner(
      defineGraph({ id: "parent", state: parentSchema, spawnRegistry: registry })
        .addNode(parentNode)
        .addEdge(START, "orchestrator")
        .addEdge("orchestrator", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(done.state.result).toBe("processed: quantum computing");
  });

  it("spawns multiple sub-agents sequentially", async () => {
    const store    = new MemoryStore();
    const registry = new SpawnRegistry();

    registry.register("researcher",  makeSubAgentGraph(store, "researcher",  "research"));
    registry.register("fact_checker", makeSubAgentGraph(store, "fact_checker", "verified"));

    const parentSchema = defineState({ result: { type: "value", default: "" } });
    const orchestrator = defineNode<typeof parentSchema.__def>("orchestrator", {
      type:    "deterministic",
      execute: async (state, ctx) => {
        const research = await ctx.spawn("researcher", {
          input: { task: "AI trends" } as never, maxSteps: 5,
        });
        const verified = await ctx.spawn("fact_checker", {
          input: { task: research.state.result } as never, maxSteps: 5,
        });
        return { result: String(verified.state.result) };
      },
    });

    const agent = createRunner(
      defineGraph({ id: "multi-spawn", state: parentSchema, spawnRegistry: registry })
        .addNode(orchestrator)
        .addEdge(START, "orchestrator")
        .addEdge("orchestrator", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(done.state.result).toContain("verified");
    expect(done.state.result).toContain("research: AI trends");
  });

  it("spawn result contains status, runId, totalSteps, durationMs", async () => {
    const store    = new MemoryStore();
    const registry = new SpawnRegistry();

    const subSchema = defineState({ result: { type: "value", default: "" } });
    const subNode   = defineNode<typeof subSchema.__def>("sub", {
      type:    "deterministic",
      execute: async () => ({ result: "done" }),
    });
    registry.register("sub",
      defineGraph({ id: "sub", state: subSchema })
        .addNode(subNode)
        .addEdge(START, "sub")
        .addEdge("sub", END)
        .compile({ store, tickBudgetMs: 30_000, maxTotalSteps: 5 }),
    );

    const parentSchema = defineState({ checked: { type: "value", default: false } });
    const parentNode   = defineNode<typeof parentSchema.__def>("parent", {
      type:    "deterministic",
      execute: async (state, ctx) => {
        const res = await ctx.spawn("sub", { maxSteps: 5 });
        expect(res.status).toBe("done");
        expect(typeof res.runId).toBe("string");
        expect(res.totalSteps).toBeGreaterThanOrEqual(1);
        expect(res.durationMs).toBeGreaterThanOrEqual(0);
        return { checked: true };
      },
    });

    const agent = createRunner(
      defineGraph({ id: "check-result", state: parentSchema, spawnRegistry: registry })
        .addNode(parentNode)
        .addEdge(START, "parent")
        .addEdge("parent", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(done.state.checked).toBe(true);
  });

  it("prevents infinite recursion at maxDepth", async () => {
    const store    = new MemoryStore();
    const registry = new SpawnRegistry();

    // A graph that spawns itself — will hit maxDepth
    const schema = defineState({ result: { type: "value", default: "" } });
    const node   = defineNode<typeof schema.__def>("self", {
      type:    "deterministic",
      execute: async (state, ctx) => {
        await ctx.spawn("self-spawner", { maxSteps: 2 }); // will recurse
        return { result: "done" };
      },
    });
    const selfGraph = defineGraph({ id: "self-spawner", state: schema, spawnRegistry: registry })
      .addNode(node)
      .addEdge(START, "self")
      .addEdge("self", END)
      .compile({ store, tickBudgetMs: 30_000, maxTotalSteps: 5 });

    registry.register("self-spawner", selfGraph);

    const agent = createRunner(selfGraph);
    await expect(agent.invoke()).rejects.toThrow(/max spawn depth/);
  });
});
