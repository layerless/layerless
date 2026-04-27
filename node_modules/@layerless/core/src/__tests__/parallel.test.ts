// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — parallel agent tests (v0.8)
// ─────────────────────────────────────────────────────────────────────────────

import {
  defineState,
  defineGraph,
  defineNode,
  createRunner,
  MemoryStore,
  START,
  END,
  messagesReducer,
} from "../index.js";

// ── Shared helpers ────────────────────────────────────────────────────────────

function makeSchema() {
  return defineState({
    visited:    { type: "value", default: [] as string[], reducer: (p: string[], n: string[]) => [...p, ...n] },
    research:   { type: "value", default: "" },
    factCheck:  { type: "value", default: "" },
    result:     { type: "value", default: "" },
    messages:   { type: "value", default: [] as Array<{role:string;content:string}>, reducer: messagesReducer },
  });
}

// ── addParallelEdge validation ────────────────────────────────────────────────

describe("GraphBuilder — parallel edges", () => {
  it("throws when parallel target not found", () => {
    const schema = makeSchema();
    const graph  = defineGraph({ id: "test", state: schema });
    const a = defineNode<typeof schema.__def>("a", { type: "deterministic", execute: async () => ({}) });
    graph.addNode(a);

    expect(() => graph.addParallelEdge(START, ["a", "ghost"]))
      .toThrow(/not found/);
  });

  it("throws with fewer than 2 parallel targets", () => {
    const schema = makeSchema();
    const graph  = defineGraph({ id: "test", state: schema });
    const a = defineNode<typeof schema.__def>("a", { type: "deterministic", execute: async () => ({}) });
    graph.addNode(a);

    expect(() => graph.addParallelEdge(START, ["a"]))
      .toThrow(/at least 2/);
  });

  it("compiles a valid parallel graph", () => {
    const schema   = makeSchema();
    const store    = new MemoryStore();
    const graph    = defineGraph({ id: "par", state: schema });

    const a = defineNode<typeof schema.__def>("a", { type: "deterministic", execute: async () => ({}) });
    const b = defineNode<typeof schema.__def>("b", { type: "deterministic", execute: async () => ({}) });
    const c = defineNode<typeof schema.__def>("c", { type: "deterministic", execute: async () => ({}) });

    expect(() =>
      graph.addNode(a).addNode(b).addNode(c)
        .addParallelEdge(START, ["a", "b"])
        .addMergeEdge(["a", "b"], "c")
        .addEdge("c", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    ).not.toThrow();
  });
});

// ── Parallel execution ────────────────────────────────────────────────────────

describe("Parallel execution — fan-out/fan-in", () => {
  it("runs two nodes in parallel and merges state", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const researcher = defineNode<typeof schema.__def>("researcher", {
      type:    "deterministic",
      execute: async () => ({ research: "quantum computing research result", visited: ["researcher"] }),
    });

    const factChecker = defineNode<typeof schema.__def>("fact_checker", {
      type:    "deterministic",
      execute: async () => ({ factCheck: "facts verified", visited: ["fact_checker"] }),
    });

    const writer = defineNode<typeof schema.__def>("writer", {
      type:    "deterministic",
      execute: async (state) => ({
        result: `${state.research} | verified: ${state.factCheck}`,
        visited: ["writer"],
      }),
    });

    const agent = createRunner(
      defineGraph({ id: "parallel-test", state: schema })
        .addNode(researcher)
        .addNode(factChecker)
        .addNode(writer)
        .addParallelEdge(START, ["researcher", "fact_checker"])
        .addMergeEdge(["researcher", "fact_checker"], "writer")
        .addEdge("writer", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();

    // Both parallel nodes ran
    expect(done.state.research).toBe("quantum computing research result");
    expect(done.state.factCheck).toBe("facts verified");

    // Writer merged both results
    expect(done.state.result).toContain("quantum computing");
    expect(done.state.result).toContain("verified");

    // All three nodes ran
    expect(done.state.visited).toContain("researcher");
    expect(done.state.visited).toContain("fact_checker");
    expect(done.state.visited).toContain("writer");
    expect(done.meta.status).toBe("done");
  });

  it("parallel nodes run faster than sequential", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

    const slow1 = defineNode<typeof schema.__def>("slow1", {
      type:    "deterministic",
      execute: async () => { await delay(50); return { visited: ["slow1"] }; },
    });
    const slow2 = defineNode<typeof schema.__def>("slow2", {
      type:    "deterministic",
      execute: async () => { await delay(50); return { visited: ["slow2"] }; },
    });
    const merge = defineNode<typeof schema.__def>("merge", {
      type:    "deterministic",
      execute: async () => ({ visited: ["merge"] }),
    });

    const start = Date.now();
    const agent = createRunner(
      defineGraph({ id: "speed-test", state: schema })
        .addNode(slow1).addNode(slow2).addNode(merge)
        .addParallelEdge(START, ["slow1", "slow2"])
        .addMergeEdge(["slow1", "slow2"], "merge")
        .addEdge("merge", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    await agent.invoke();
    const elapsed = Date.now() - start;

    // Should take ~50ms (parallel), not ~100ms (sequential)
    expect(elapsed).toBeLessThan(150);
    expect(elapsed).toBeGreaterThanOrEqual(45);
  });

  it("reducer correctly accumulates visited from parallel nodes", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const a = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({ visited: ["a"] }),
    });
    const b = defineNode<typeof schema.__def>("b", {
      type: "deterministic", execute: async () => ({ visited: ["b"] }),
    });
    const c = defineNode<typeof schema.__def>("c", {
      type: "deterministic", execute: async () => ({ visited: ["c"] }),
    });

    const agent = createRunner(
      defineGraph({ id: "reduce-test", state: schema })
        .addNode(a).addNode(b).addNode(c)
        .addParallelEdge(START, ["a", "b"])
        .addMergeEdge(["a", "b"], "c")
        .addEdge("c", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(done.state.visited).toContain("a");
    expect(done.state.visited).toContain("b");
    expect(done.state.visited).toContain("c");
    expect(done.state.visited).toHaveLength(3);
  });

  it("node → parallel fan-out → merge → node sequence works", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const classify = defineNode<typeof schema.__def>("classify", {
      type: "deterministic",
      execute: async () => ({ visited: ["classify"] }),
    });
    const a = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({ visited: ["a"] }),
    });
    const b = defineNode<typeof schema.__def>("b", {
      type: "deterministic", execute: async () => ({ visited: ["b"] }),
    });
    const summarise = defineNode<typeof schema.__def>("summarise", {
      type: "deterministic", execute: async () => ({ visited: ["summarise"] }),
    });

    const agent = createRunner(
      defineGraph({ id: "full-test", state: schema })
        .addNode(classify).addNode(a).addNode(b).addNode(summarise)
        .addEdge(START, "classify")
        .addParallelEdge("classify", ["a", "b"])
        .addMergeEdge(["a", "b"], "summarise")
        .addEdge("summarise", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(done.state.visited).toEqual(
      expect.arrayContaining(["classify", "a", "b", "summarise"]),
    );
    expect(done.meta.status).toBe("done");
  });
});

// ── getMergeTarget ────────────────────────────────────────────────────────────

describe("CompiledGraph.getMergeTarget", () => {
  it("returns merge target only when all sources complete", () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const a = defineNode<typeof schema.__def>("a", { type: "deterministic", execute: async () => ({}) });
    const b = defineNode<typeof schema.__def>("b", { type: "deterministic", execute: async () => ({}) });
    const c = defineNode<typeof schema.__def>("c", { type: "deterministic", execute: async () => ({}) });

    const compiled = defineGraph({ id: "m", state: schema })
      .addNode(a).addNode(b).addNode(c)
      .addParallelEdge(START, ["a", "b"])
      .addMergeEdge(["a", "b"], "c")
      .addEdge("c", END)
      .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 });

    expect(compiled.getMergeTarget(["a"])).toBeNull();         // only a done
    expect(compiled.getMergeTarget(["b"])).toBeNull();         // only b done
    expect(compiled.getMergeTarget(["a", "b"])).toBe("c");     // both done ✓
  });
});
