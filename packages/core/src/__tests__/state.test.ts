// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — tests
// Run with: node --experimental-vm-modules node_modules/.bin/jest
// ─────────────────────────────────────────────────────────────────────────────

import {
  defineState,
  messagesReducer,
  dedupeReducer,
  createInitialCheckpoint,
  StateManager,
  MemoryStore,
  withRetryOnLock,
  bumpVersion,
  OptimisticLockError,
  makeRunId,
} from "../index.js";

// ── defineState ────────────────────────────────────────────────────────────────
describe("defineState", () => {
  it("creates a schema with correct defaults", () => {
    const schema = defineState({
      messages: { type: "value", default: [] as string[], reducer: messagesReducer },
      intent:   { type: "value", default: null as string | null },
      count:    { type: "value", default: 0 },
      __meta:   { type: "internal" },
    });

    const checkpoint = createInitialCheckpoint(schema);

    expect(checkpoint.state.messages).toEqual([]);
    expect(checkpoint.state.intent).toBeNull();
    expect(checkpoint.state.count).toBe(0);
    // __meta should NOT appear in user state
    expect("__meta" in checkpoint.state).toBe(false);
  });

  it("deep-clones defaults so runs don't share references", () => {
    const schema = defineState({
      tags: { type: "value", default: ["a", "b"] },
    });

    const c1 = createInitialCheckpoint(schema);
    const c2 = createInitialCheckpoint(schema);

    c1.state.tags.push("c");
    expect(c2.state.tags).toEqual(["a", "b"]); // unaffected
  });

  it("applies initialState overrides", () => {
    const schema = defineState({
      count: { type: "value", default: 0 },
    });

    const checkpoint = createInitialCheckpoint(schema, {
      initialState: { count: 42 },
    });

    expect(checkpoint.state.count).toBe(42);
  });
});

// ── StateManager ───────────────────────────────────────────────────────────────
describe("StateManager", () => {
  function makeManager() {
    const schema = defineState({
      messages: {
        type: "value",
        default: [] as Array<{ role: string; content: string }>,
        reducer: messagesReducer,
      },
      intent: { type: "value", default: null as string | null },
      sources: {
        type: "value",
        default: [] as string[],
        reducer: dedupeReducer,
      },
    });

    const checkpoint = createInitialCheckpoint(schema, {
      runId: makeRunId("run_test"),
    });

    return { schema, manager: new StateManager(schema, checkpoint) };
  }

  it("reads initial state correctly", () => {
    const { manager } = makeManager();
    expect(manager.get("messages")).toEqual([]);
    expect(manager.get("intent")).toBeNull();
  });

  it("applies messagesReducer (appends, never overwrites)", () => {
    const { manager } = makeManager();

    manager.set({ messages: [{ role: "user", content: "Hello" }] });
    manager.set({ messages: [{ role: "assistant", content: "Hi!" }] });

    expect(manager.get("messages")).toHaveLength(2);
    expect(manager.get("messages")[0]).toEqual({ role: "user", content: "Hello" });
    expect(manager.get("messages")[1]).toEqual({ role: "assistant", content: "Hi!" });
  });

  it("applies dedupeReducer (no duplicate sources)", () => {
    const { manager } = makeManager();

    manager.set({ sources: ["https://example.com", "https://other.com"] });
    manager.set({ sources: ["https://example.com", "https://new.com"] }); // dupe

    expect(manager.get("sources")).toHaveLength(3);
    expect(manager.get("sources")).toContain("https://new.com");
  });

  it("applies last-write-wins for scalar fields", () => {
    const { manager } = makeManager();

    manager.set({ intent: "research" });
    manager.set({ intent: "summarise" });

    expect(manager.get("intent")).toBe("summarise");
  });

  it("marks dirty after set, clears after __takeCheckpoint", () => {
    const { manager } = makeManager();
    expect(manager.__takeCheckpoint()).toBeNull(); // not dirty yet

    manager.set({ intent: "research" });
    const cp = manager.__takeCheckpoint();
    expect(cp).not.toBeNull();
    expect(cp?.state.intent).toBe("research");
    expect(manager.__takeCheckpoint()).toBeNull(); // cleared
  });

  it("bumps version on every set()", () => {
    const { manager } = makeManager();
    const v0 = manager.__snapshot().meta.version;

    manager.set({ intent: "a" });
    const v1 = manager.__snapshot().meta.version;

    manager.set({ intent: "b" });
    const v2 = manager.__snapshot().meta.version;

    expect(v1).toBeGreaterThan(v0);
    expect(v2).toBeGreaterThan(v1);
  });

  it("throws when setting an unknown field", () => {
    const { manager } = makeManager();
    expect(() =>
      manager.set({ unknownField: "oops" } as never),
    ).toThrow(/not a user-defined field/);
  });
});

// ── MemoryStore ────────────────────────────────────────────────────────────────
describe("MemoryStore", () => {
  function makeCheckpoint(runId = makeRunId("run_test")) {
    const schema = defineState({ value: { type: "value", default: 0 } });
    return createInitialCheckpoint(schema, { runId });
  }

  it("returns null for unknown runId", async () => {
    const store = new MemoryStore();
    expect(await store.get(makeRunId("run_missing"))).toBeNull();
  });

  it("stores and retrieves a checkpoint", async () => {
    const store = new MemoryStore();
    const cp = makeCheckpoint();

    await store.set(cp.runId, cp, 0);
    const result = await store.get(cp.runId);

    expect(result?.runId).toBe(cp.runId);
    expect(result?.meta.version).toBe(cp.meta.version);
  });

  it("stores a deep clone — mutations don't corrupt stored state", async () => {
    const store = new MemoryStore();
    const cp = makeCheckpoint();

    await store.set(cp.runId, cp, 0);
    // Mutate the original — should not affect stored version
    (cp.state as Record<string, unknown>)["value"] = 999;

    const result = await store.get(cp.runId);
    expect(result?.state.value).toBe(0);
  });

  it("deletes a checkpoint", async () => {
    const store = new MemoryStore();
    const cp = makeCheckpoint();
    await store.set(cp.runId, cp, 0);
    await store.delete(cp.runId);
    expect(await store.get(cp.runId)).toBeNull();
  });

  it("lists stored checkpoints", async () => {
    const store = new MemoryStore();
    const cp1 = makeCheckpoint(makeRunId("run_1"));
    const cp2 = makeCheckpoint(makeRunId("run_2"));
    await store.set(cp1.runId, cp1, 0);
    await store.set(cp2.runId, cp2, 0);

    const { checkpoints } = await store.list();
    expect(checkpoints).toHaveLength(2);
  });
});

// ── Optimistic locking ─────────────────────────────────────────────────────────
describe("Optimistic locking", () => {
  it("throws OptimisticLockError when version mismatch on update", async () => {
    const store = new MemoryStore();
    const schema = defineState({ count: { type: "value", default: 0 } });
    const cp = createInitialCheckpoint(schema);

    // First write — creates the record at version 0
    await store.set(cp.runId, cp, 0);

    // Tick A reads version 0 and writes version 1
    const cp_v1 = bumpVersion(cp, { status: "running" });
    await store.set(cp.runId, cp_v1, 0); // ✅ OK — expected 0, was 0

    // Tick B also read version 0 (stale) and tries to write — CONFLICT
    await expect(
      store.set(cp.runId, bumpVersion(cp, { status: "yielded" }), 0),
    ).rejects.toThrow(OptimisticLockError);
  });

  it("allows sequential updates with correct versions", async () => {
    const store = new MemoryStore();
    const schema = defineState({ count: { type: "value", default: 0 } });
    const cp = createInitialCheckpoint(schema); // version 0

    await store.set(cp.runId, cp, 0);

    const v1 = bumpVersion(cp); // version 1
    await store.set(cp.runId, v1, 0); // expected 0 ✅

    const v2 = bumpVersion(v1); // version 2
    await store.set(cp.runId, v2, 1); // expected 1 ✅

    const result = await store.get(cp.runId);
    expect(result?.meta.version).toBe(v2.meta.version);
  });

  it("withRetryOnLock retries and succeeds on transient conflict", async () => {
    const store = new MemoryStore();
    const schema = defineState({ count: { type: "value", default: 0 } });
    const cp = createInitialCheckpoint(schema);
    await store.set(cp.runId, cp, 0);

    // Simulate a concurrent writer bumping the version mid-flight
    let callCount = 0;
    const originalSet = store.set.bind(store);
    store.set = async (runId, checkpoint, expectedVersion) => {
      if (callCount === 0) {
        callCount++;
        // Sneak in a competing write to cause a lock conflict on first attempt
        const current = await store.get(runId);
        if (current) await originalSet(runId, bumpVersion(current), current.meta.version);
        throw new OptimisticLockError(runId, expectedVersion, expectedVersion + 1);
      }
      return originalSet(runId, checkpoint, expectedVersion);
    };

    // withRetryOnLock should recover transparently
    const result = await withRetryOnLock(store, cp.runId, (current) =>
      bumpVersion(current, { status: "done" }),
    );

    expect(result.meta.status).toBe("done");
  });
});
