// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — agent memory tests (v0.9)
// ─────────────────────────────────────────────────────────────────────────────

import {
  defineState,
  defineGraph,
  defineNode,
  createRunner,
  MemoryStore,
  MemoryMemoryStore,
  MemoryManager,
  START,
  END,
} from "../index.js";

// ── MemoryMemoryStore ─────────────────────────────────────────────────────────

describe("MemoryMemoryStore", () => {
  it("stores and retrieves a memory", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "topic", value: "quantum", scope: "agent" });
    const entry = await store.get("topic", "agent");
    expect(entry?.value).toBe("quantum");
  });

  it("returns null for missing key", async () => {
    const store = new MemoryMemoryStore();
    expect(await store.get("missing", "agent")).toBeNull();
  });

  it("updates existing memory", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "k", value: "v1", scope: "agent" });
    await store.set({ key: "k", value: "v2", scope: "agent" });
    const entry = await store.get("k", "agent");
    expect(entry?.value).toBe("v2");
  });

  it("preserves createdAt on update", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "k", value: "v1", scope: "agent" });
    const first = await store.get("k", "agent");
    await new Promise((r) => setTimeout(r, 5));
    await store.set({ key: "k", value: "v2", scope: "agent" });
    const second = await store.get("k", "agent");
    expect(second?.createdAt).toBe(first?.createdAt);
    expect(second?.updatedAt).toBeGreaterThan(first?.updatedAt ?? 0);
  });

  it("isolates scopes — agent vs user", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "pref", value: "agent-value", scope: "agent" });
    await store.set({ key: "pref", value: "user-value",  scope: "user", scopeId: "u1" });

    expect((await store.get("pref", "agent"))?.value).toBe("agent-value");
    expect((await store.get("pref", "user", "u1"))?.value).toBe("user-value");
  });

  it("isolates by scopeId — user u1 vs u2", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "name", value: "Alice", scope: "user", scopeId: "u1" });
    await store.set({ key: "name", value: "Bob",   scope: "user", scopeId: "u2" });

    expect((await store.get("name", "user", "u1"))?.value).toBe("Alice");
    expect((await store.get("name", "user", "u2"))?.value).toBe("Bob");
  });

  it("deletes a memory", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "k", value: "v", scope: "agent" });
    await store.delete("k", "agent");
    expect(await store.get("k", "agent")).toBeNull();
  });

  it("respects TTL — returns null after expiry", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "temp", value: "data", scope: "session", ttlMs: 10 });
    expect((await store.get("temp", "session"))?.value).toBe("data");
    await new Promise((r) => setTimeout(r, 20));
    expect(await store.get("temp", "session")).toBeNull();
  });

  it("lists memories in a scope", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "a", value: 1, scope: "agent" });
    await store.set({ key: "b", value: 2, scope: "agent" });
    await store.set({ key: "c", value: 3, scope: "user", scopeId: "u1" }); // different scope

    const agentMems = await store.list("agent");
    expect(agentMems).toHaveLength(2);
    expect(agentMems.map((m) => m.key)).toEqual(expect.arrayContaining(["a", "b"]));
  });

  it("searches memories by content", async () => {
    const store = new MemoryMemoryStore();
    await store.set({ key: "fact1", value: "quantum computing uses qubits", scope: "agent" });
    await store.set({ key: "fact2", value: "classical computers use bits",  scope: "agent" });
    await store.set({ key: "fact3", value: "the sky is blue",               scope: "agent" });

    const results = await store.search("quantum", "agent");
    expect(results).toHaveLength(1);
    expect(results[0]?.key).toBe("fact1");
  });
});

// ── MemoryManager ─────────────────────────────────────────────────────────────

describe("MemoryManager", () => {
  function makeManager() {
    return new MemoryManager(new MemoryMemoryStore(), "test-agent");
  }

  it("remember + recall roundtrip", async () => {
    const m = makeManager();
    await m.remember("topic", "serverless", { scope: "agent" });
    expect(await m.recall("topic", { scope: "agent" })).toBe("serverless");
  });

  it("recall returns null for unknown key", async () => {
    const m = makeManager();
    expect(await m.recall("missing", { scope: "agent" })).toBeNull();
  });

  it("append builds a list", async () => {
    const m = makeManager();
    await m.append("items", "a", { scope: "agent" });
    await m.append("items", "b", { scope: "agent" });
    await m.append("items", "c", { scope: "agent" });

    const list = await m.recall("items", { scope: "agent" });
    expect(list).toEqual(["a", "b", "c"]);
  });

  it("append trims to maxItems", async () => {
    const m = makeManager();
    for (let i = 0; i < 5; i++) {
      await m.append("items", i, { scope: "agent", maxItems: 3 });
    }
    const list = await m.recall("items", { scope: "agent" }) as number[];
    expect(list).toHaveLength(3);
    expect(list).toEqual([2, 3, 4]); // last 3
  });

  it("forget removes a memory", async () => {
    const m = makeManager();
    await m.remember("k", "v", { scope: "agent" });
    await m.forget("k", { scope: "agent" });
    expect(await m.recall("k", { scope: "agent" })).toBeNull();
  });

  it("recallAll fetches multiple keys", async () => {
    const m = makeManager();
    await m.remember("a", 1, { scope: "agent" });
    await m.remember("b", 2, { scope: "agent" });

    const result = await m.recallAll(["a", "b", "c"], { scope: "agent" });
    expect(result["a"]).toBe(1);
    expect(result["b"]).toBe(2);
    expect(result["c"]).toBeNull();
  });

  it("saveMessage + loadHistory", async () => {
    const m = makeManager();
    await m.saveMessage({ role: "user",      content: "Hello" },   { scope: "user", scopeId: "u1" });
    await m.saveMessage({ role: "assistant", content: "Hi there" },{ scope: "user", scopeId: "u1" });

    const history = await m.loadHistory({ scope: "user", scopeId: "u1" });
    expect(history).toHaveLength(2);
    expect(history[0]?.role).toBe("user");
    expect(history[1]?.role).toBe("assistant");
  });

  it("loadHistory respects maxMessages", async () => {
    const m = makeManager();
    for (let i = 0; i < 10; i++) {
      await m.saveMessage({ role: "user", content: `msg ${i}` }, { scope: "user", scopeId: "u1" });
    }
    const history = await m.loadHistory({ scope: "user", scopeId: "u1", maxMessages: 3 });
    expect(history).toHaveLength(3);
    expect(history[2]?.content).toBe("msg 9"); // most recent
  });

  it("clearHistory removes all messages", async () => {
    const m = makeManager();
    await m.saveMessage({ role: "user", content: "Hi" }, { scope: "user", scopeId: "u1" });
    await m.clearHistory({ scope: "user", scopeId: "u1" });
    const history = await m.loadHistory({ scope: "user", scopeId: "u1" });
    expect(history).toHaveLength(0);
  });

  it("agentRemember + agentRecall", async () => {
    const m = makeManager();
    await m.agentRemember("system_prompt_version", "v2");
    expect(await m.agentRecall("system_prompt_version")).toBe("v2");
  });
});

// ── Integration: memory in node ctx ──────────────────────────────────────────

describe("Memory in NodeContext", () => {
  it("ctx.memory is available in deterministic nodes", async () => {
    const schema      = defineState({ result: { type: "value", default: "" } });
    const store       = new MemoryStore();
    const memoryStore = new MemoryMemoryStore();
    let   memoryWorked = false;

    const node = defineNode<typeof schema.__def>("a", {
      type: "deterministic",
      execute: async (state, ctx) => {
        // Write a memory
        await ctx.memory.remember("test_key", "test_value", { scope: "agent" });
        // Read it back
        const val = await ctx.memory.recall("test_key", { scope: "agent" });
        memoryWorked = val === "test_value";
        return { result: String(val) };
      },
    });

    const agent = createRunner(
      defineGraph({ id: "mem-test", state: schema, memoryStore })
        .addNode(node)
        .addEdge(START, "a")
        .addEdge("a", END)
        .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 }),
    );

    const done = await agent.invoke();
    expect(memoryWorked).toBe(true);
    expect(done.state.result).toBe("test_value");
  });

  it("memory persists across separate runs", async () => {
    const schema      = defineState({ result: { type: "value", default: "" } });
    const store       = new MemoryStore();
    const memoryStore = new MemoryMemoryStore(); // shared across runs

    const node = defineNode<typeof schema.__def>("a", {
      type: "deterministic",
      execute: async (state, ctx) => {
        const existing = await ctx.memory.recall("run_count", { scope: "agent" });
        const count    = (typeof existing === "number" ? existing : 0) + 1;
        await ctx.memory.remember("run_count", count, { scope: "agent" });
        return { result: `run ${count}` };
      },
    });

    const graph = defineGraph({ id: "persist-test", state: schema, memoryStore })
      .addNode(node)
      .addEdge(START, "a")
      .addEdge("a", END)
      .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 });

    const agent = createRunner(graph);

    const run1 = await agent.invoke();
    const run2 = await agent.invoke();
    const run3 = await agent.invoke();

    expect(run1.state.result).toBe("run 1");
    expect(run2.state.result).toBe("run 2");
    expect(run3.state.result).toBe("run 3");
  });

  it("user-scoped memory is isolated between users", async () => {
    const schema      = defineState({ result: { type: "value", default: "" } });
    const store       = new MemoryStore();
    const memoryStore = new MemoryMemoryStore();

    const node = defineNode<typeof schema.__def>("a", {
      type: "deterministic",
      execute: async (state, ctx) => {
        const userId = ctx.metadata["userId"] as string;
        await ctx.memory.remember("preference", `pref_for_${userId}`, {
          scope: "user", scopeId: userId,
        });
        const pref = await ctx.memory.recall("preference", {
          scope: "user", scopeId: userId,
        });
        return { result: String(pref) };
      },
    });

    const graph = defineGraph({ id: "user-mem-test", state: schema, memoryStore })
      .addNode(node)
      .addEdge(START, "a")
      .addEdge("a", END)
      .compile({ store, tickBudgetMs: 45_000, maxTotalSteps: 10 });

    const agent = createRunner(graph);

    const alice = await agent.invoke({ metadata: { userId: "alice" } });
    const bob   = await agent.invoke({ metadata: { userId: "bob"   } });

    expect(alice.state.result).toBe("pref_for_alice");
    expect(bob.state.result).toBe("pref_for_bob");
  });
});
