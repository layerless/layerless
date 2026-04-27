// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — defineNode + defineGraph + compile() tests
// ─────────────────────────────────────────────────────────────────────────────

import {
  defineState,
  defineNode,
  defineGraph,
  MemoryStore,
  MissingConfigError,
  START,
  END,
} from "../index.js";

// ── Shared schema + nodes used across tests ───────────────────────────────────

function makeSchema() {
  return defineState({
    intent:  { type: "value", default: null as string | null },
    result:  { type: "value", default: "" },
    visited: { type: "value", default: [] as string[] },
  });
}

// ── defineNode ────────────────────────────────────────────────────────────────

describe("defineNode", () => {
  it("creates a deterministic node", () => {
    const schema = makeSchema();
    const node = defineNode<typeof schema.__def>("classify", {
      type: "deterministic",
      execute: async (state) => ({ intent: "research" }),
    });
    expect(node.id).toBe("classify");
    expect(node.def.type).toBe("deterministic");
  });

  it("creates an ai node", () => {
    const schema = makeSchema();
    const node = defineNode<typeof schema.__def>("research", {
      type:   "ai",
      model:  "claude-sonnet-4-20250514",
      system: "You are a research assistant.",
    });
    expect(node.def.type).toBe("ai");
  });

  it("creates an interrupt node", () => {
    const schema = makeSchema();
    const node = defineNode<typeof schema.__def>("review", {
      type: "interrupt",
      onInterrupt: async (state, ctx) => {
        // would send a notification
      },
    });
    expect(node.def.type).toBe("interrupt");
  });

  it("throws on empty id", () => {
    expect(() =>
      defineNode("", { type: "deterministic", execute: async () => ({}) }),
    ).toThrow(/non-empty string/);
  });

  it("throws on reserved ids", () => {
    expect(() =>
      defineNode("__START__", { type: "deterministic", execute: async () => ({}) }),
    ).toThrow(/reserved/);
    expect(() =>
      defineNode("__END__", { type: "deterministic", execute: async () => ({}) }),
    ).toThrow(/reserved/);
  });
});

// ── defineGraph + addNode + addEdge ───────────────────────────────────────────

describe("GraphBuilder", () => {
  function makeBasicGraph() {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const classify = defineNode<typeof schema.__def>("classify", {
      type: "deterministic",
      execute: async (state) => ({ intent: "research" }),
    });

    const research = defineNode<typeof schema.__def>("research", {
      type:   "ai",
      model:  "claude-sonnet-4-20250514",
      system: "Research assistant",
    });

    const graph = defineGraph({
      id:    "test-graph",
      state: schema,
      store,
      tickBudgetMs:  45_000,
      maxTotalSteps: 20,
    });

    graph.addNode(classify);
    graph.addNode(research);
    graph.addEdge(START, "classify");
    graph.addConditionalEdge("classify", (state) =>
      state.intent === "research" ? "research" : END,
    );
    graph.addEdge("research", END);

    return { graph, schema, store };
  }

  it("compiles a valid graph", () => {
    const { graph } = makeBasicGraph();
    const compiled = graph.compile();
    expect(compiled.id).toBe("test-graph");
    expect(compiled.nodes.size).toBe(2);
    expect(compiled.maxStepsPerTick).toBe(5); // default
  });

  it("compile() overrides config", () => {
    const { graph, store } = makeBasicGraph();
    const compiled = graph.compile({ maxStepsPerTick: 3 });
    expect(compiled.maxStepsPerTick).toBe(3);
  });

  it("throws MissingConfigError when store is absent", () => {
    const schema = makeSchema();
    const graph  = defineGraph({ id: "no-store", state: schema });
    const node   = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({}),
    });
    graph.addNode(node);
    graph.addEdge(START, "a");
    graph.addEdge("a", END);

    expect(() => graph.compile({ tickBudgetMs: 45_000, maxTotalSteps: 10 }))
      .toThrow(MissingConfigError);
  });

  it("throws MissingConfigError when tickBudgetMs is absent", () => {
    const schema = makeSchema();
    const store  = new MemoryStore();
    const graph  = defineGraph({ id: "no-budget", state: schema });
    const node   = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({}),
    });
    graph.addNode(node);
    graph.addEdge(START, "a");
    graph.addEdge("a", END);

    expect(() => graph.compile({ store, maxTotalSteps: 10 }))
      .toThrow(MissingConfigError);
  });

  it("throws MissingConfigError when maxTotalSteps is absent", () => {
    const schema = makeSchema();
    const store  = new MemoryStore();
    const graph  = defineGraph({ id: "no-steps", state: schema });
    const node   = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({}),
    });
    graph.addNode(node);
    graph.addEdge(START, "a");
    graph.addEdge("a", END);

    expect(() => graph.compile({ store, tickBudgetMs: 45_000 }))
      .toThrow(MissingConfigError);
  });

  it("throws when adding duplicate node", () => {
    const schema = makeSchema();
    const graph  = defineGraph({ id: "dup-test", state: schema });
    const node   = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({}),
    });
    graph.addNode(node);
    expect(() => graph.addNode(node)).toThrow(/already added/);
  });

  it("throws when wiring edge to unknown node", () => {
    const schema = makeSchema();
    const graph  = defineGraph({ id: "bad-edge", state: schema });
    expect(() => graph.addEdge(START, "ghost")).toThrow(/not found/);
  });

  it("throws when graph has no START edge", () => {
    const schema = makeSchema();
    const store  = new MemoryStore();
    const graph  = defineGraph({ id: "no-start", state: schema });
    const node   = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({}),
    });
    graph.addNode(node);
    graph.addEdge("a", END);

    expect(() => graph.compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }))
      .toThrow(/no edge from START/);
  });

  it("throws when a node has no outgoing edge", () => {
    const schema = makeSchema();
    const store  = new MemoryStore();
    const graph  = defineGraph({ id: "dead-end", state: schema });
    const a = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({}),
    });
    const b = defineNode<typeof schema.__def>("b", {
      type: "deterministic", execute: async () => ({}),
    });
    graph.addNode(a);
    graph.addNode(b);
    graph.addEdge(START, "a");
    graph.addEdge("a", "b");
    // b has no outgoing edge — should throw

    expect(() => graph.compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }))
      .toThrow(/no outgoing edges/);
  });
});

// ── CompiledGraph.resolveNextNode ─────────────────────────────────────────────

describe("CompiledGraph routing", () => {
  it("resolves direct edges", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const a = defineNode<typeof schema.__def>("a", {
      type: "deterministic", execute: async () => ({}),
    });
    const b = defineNode<typeof schema.__def>("b", {
      type: "deterministic", execute: async () => ({}),
    });

    const compiled = defineGraph({ id: "route-test", state: schema })
      .addNode(a).addNode(b)
      .addEdge(START, "a")
      .addEdge("a", "b")
      .addEdge("b", END)
      .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 });

    const state = { intent: null, result: "", visited: [] };
    expect(await compiled.resolveNextNode("a", state)).toBe("b");
    expect(await compiled.resolveNextNode("b", state)).toBe(END);
  });

  it("resolves conditional edges based on state", async () => {
    const schema = makeSchema();
    const store  = new MemoryStore();

    const classify = defineNode<typeof schema.__def>("classify", {
      type: "deterministic", execute: async () => ({}),
    });
    const research = defineNode<typeof schema.__def>("research", {
      type: "ai", model: "claude-sonnet-4-20250514", system: "...",
    });

    const compiled = defineGraph({ id: "cond-test", state: schema })
      .addNode(classify).addNode(research)
      .addEdge(START, "classify")
      .addConditionalEdge("classify", (state) =>
        state.intent === "research" ? "research" : END,
      )
      .addEdge("research", END)
      .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 });

    const researchState = { intent: "research", result: "", visited: [] };
    const chatState     = { intent: "chat",     result: "", visited: [] };

    expect(await compiled.resolveNextNode("classify", researchState)).toBe("research");
    expect(await compiled.resolveNextNode("classify", chatState)).toBe(END);
  });

  it("returns the entry node via getEntryNode()", () => {
    const schema = makeSchema();
    const store  = new MemoryStore();
    const node   = defineNode<typeof schema.__def>("first", {
      type: "deterministic", execute: async () => ({}),
    });

    const compiled = defineGraph({ id: "entry-test", state: schema })
      .addNode(node)
      .addEdge(START, "first")
      .addEdge("first", END)
      .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 });

    expect(compiled.getEntryNode()).toBe("first");
  });
});
