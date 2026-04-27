"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  AgentRunner: () => AgentRunner,
  AnalyticsManager: () => AnalyticsManager,
  AnthropicClient: () => AnthropicClient,
  CompiledGraph: () => CompiledGraph,
  CompiledNode: () => CompiledNode,
  ContextManager: () => ContextManager,
  END: () => END,
  GeminiClient: () => GeminiClient,
  GraphBuilder: () => GraphBuilder,
  KVMemoryStore: () => KVMemoryStore,
  MemoryAnalyticsStore: () => MemoryAnalyticsStore,
  MemoryManager: () => MemoryManager,
  MemoryMemoryStore: () => MemoryMemoryStore,
  MemoryStore: () => MemoryStore,
  MissingConfigError: () => MissingConfigError,
  OpenAIClient: () => OpenAIClient,
  OptimisticLockError: () => OptimisticLockError,
  PineconeAdapter: () => PineconeAdapter,
  RunNotFoundError: () => RunNotFoundError,
  START: () => START,
  SpawnRegistry: () => SpawnRegistry,
  StateManager: () => StateManager,
  StateSchema: () => StateSchema,
  SupabaseAnalyticsStore: () => SupabaseAnalyticsStore,
  SupabaseVectorAdapter: () => SupabaseVectorAdapter,
  TenantAwareStore: () => TenantAwareStore,
  TenantManager: () => TenantManager,
  TickBudget: () => TickBudget,
  TokenBudget: () => TokenBudget,
  VercelKVStore: () => VercelKVStore,
  aggregateEvalResults: () => aggregateEvalResults,
  bumpVersion: () => bumpVersion,
  checkContracts: () => checkContracts,
  createInitialCheckpoint: () => createInitialCheckpoint,
  createLlmClient: () => createLlmClient,
  createRunner: () => createRunner,
  createSpawnFn: () => createSpawnFn,
  dedupeReducer: () => dedupeReducer,
  defaultRagFormatter: () => defaultRagFormatter,
  defineGraph: () => defineGraph,
  defineNode: () => defineNode,
  defineState: () => defineState,
  detectPlatform: () => detectPlatform,
  estimateCost: () => estimateCost,
  estimateTokens: () => estimateTokens,
  executeRagNode: () => executeRagNode,
  getPricing: () => getPricing,
  makeRunId: () => makeRunId,
  mergeReducer: () => mergeReducer,
  messagesReducer: () => messagesReducer,
  platformBudget: () => platformBudget,
  replaceReducer: () => replaceReducer,
  withRetryOnLock: () => withRetryOnLock
});
module.exports = __toCommonJS(index_exports);

// src/types/index.ts
function makeRunId(id) {
  return id ?? `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
function bumpVersion(checkpoint, patch = {}) {
  return {
    ...checkpoint,
    meta: {
      ...checkpoint.meta,
      ...patch,
      version: checkpoint.meta.version + 1,
      updatedAt: Date.now()
    }
  };
}
var OptimisticLockError = class extends Error {
  constructor(runId, expectedVersion, actualVersion) {
    super(
      `Optimistic lock conflict on run "${runId}": expected version ${expectedVersion}, got ${actualVersion}`
    );
    this.runId = runId;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
    this.name = "OptimisticLockError";
  }
  runId;
  expectedVersion;
  actualVersion;
};
var RunNotFoundError = class extends Error {
  constructor(runId) {
    super(`Run "${runId}" not found`);
    this.runId = runId;
    this.name = "RunNotFoundError";
  }
  runId;
};
var MissingConfigError = class extends Error {
  constructor(field) {
    super(
      `Layerless: cannot compile graph without required field "${field}". Production agents must declare this before going live.`
    );
    this.name = "MissingConfigError";
  }
};
var StateSchema = class {
  /** @internal — never access outside of @layerless/core */
  __def;
  constructor(def) {
    this.__def = def;
  }
};

// src/state/index.ts
var messagesReducer = (prev, next) => [...prev, ...next];
var dedupeReducer = (prev, next) => {
  const seen = new Set(prev.map((v) => JSON.stringify(v)));
  return [...prev, ...next.filter((v) => !seen.has(JSON.stringify(v)))];
};
var replaceReducer = (_prev, next) => next;
var mergeReducer = (prev, next) => ({
  ...prev,
  ...next
});
function defineState(def) {
  for (const [key, field] of Object.entries(def)) {
    if (field.type !== "value" && field.type !== "internal") {
      throw new Error(
        `defineState: field "${key}" has unknown type "${field.type}". Use "value" or "internal".`
      );
    }
  }
  return new StateSchema(def);
}
var StateManager = class {
  constructor(schema, checkpoint) {
    this.schema = schema;
    this._checkpoint = checkpoint;
  }
  schema;
  _checkpoint;
  _dirty = false;
  // ── Read ─────────────────────────────────────────────────────────────────
  get runId() {
    return this._checkpoint.runId;
  }
  get status() {
    return this._checkpoint.meta.status;
  }
  get tickCount() {
    return this._checkpoint.meta.tickCount;
  }
  get stepCount() {
    return this._checkpoint.meta.stepCount;
  }
  get current() {
    return this._checkpoint.state;
  }
  get(key) {
    return this._checkpoint.state[key];
  }
  // ── Write ────────────────────────────────────────────────────────────────
  set(partial) {
    const nextState = { ...this._checkpoint.state };
    for (const [key, nextValue] of Object.entries(partial)) {
      const fieldDef = this.schema.__def[key];
      if (!fieldDef || fieldDef.type === "internal") {
        throw new Error(`StateManager.set: "${key}" is not a user-defined field.`);
      }
      const prev = nextState[key];
      const reducer = fieldDef.reducer ?? replaceReducer;
      nextState[key] = reducer(prev, nextValue);
    }
    this._checkpoint = bumpVersion({ ...this._checkpoint, state: nextState });
    this._dirty = true;
  }
  // ── Framework internals ──────────────────────────────────────────────────
  /** Returns the checkpoint if dirty, then clears the dirty flag. */
  __takeCheckpoint() {
    if (!this._dirty) return null;
    this._dirty = false;
    return this._checkpoint;
  }
  __snapshot() {
    return this._checkpoint;
  }
  __updateMeta(patch) {
    this._checkpoint = {
      ...this._checkpoint,
      meta: {
        ...this._checkpoint.meta,
        ...patch,
        version: this._checkpoint.meta.version + 1,
        updatedAt: Date.now()
      }
    };
    this._dirty = true;
  }
};
function createInitialCheckpoint(schema, options = {}) {
  const state = {};
  for (const [key, field] of Object.entries(schema.__def)) {
    if (field.type === "internal") continue;
    state[key] = structuredClone(field.default);
  }
  if (options.initialState) {
    Object.assign(state, options.initialState);
  }
  const now = Date.now();
  return {
    runId: options.runId ?? makeRunId(),
    state,
    meta: {
      version: 0,
      stepCount: 0,
      tickCount: 0,
      status: "idle",
      createdAt: now,
      updatedAt: now
    },
    metadata: options.metadata ?? {}
  };
}

// src/store/index.ts
var MemoryStore = class {
  _store = /* @__PURE__ */ new Map();
  async get(runId) {
    return this._store.get(runId) ?? null;
  }
  async set(runId, checkpoint, expectedVersion) {
    const existing = this._store.get(runId);
    const currentVersion = existing?.meta.version ?? 0;
    if (existing !== void 0 && currentVersion !== expectedVersion) {
      throw new OptimisticLockError(runId, expectedVersion, currentVersion);
    }
    this._store.set(runId, structuredClone(checkpoint));
  }
  async delete(runId) {
    this._store.delete(runId);
  }
  async list(options) {
    let results = [...this._store.values()];
    if (options?.status) {
      results = results.filter((c) => c.meta.status === options.status);
    }
    const limit = options?.limit ?? 50;
    const start = options?.cursor ? results.findIndex((c) => c.runId === options.cursor) + 1 : 0;
    const page = results.slice(start, start + limit);
    const nextCursor = start + limit < results.length ? String(results[start + limit - 1]?.runId) : void 0;
    return { checkpoints: page, ...nextCursor !== void 0 ? { nextCursor } : {} };
  }
  /** Convenience for tests — how many runs are currently stored. */
  size() {
    return this._store.size;
  }
  /** Convenience for tests — clear all stored state. */
  clear() {
    this._store.clear();
  }
};
async function withRetryOnLock(store, runId, mutate, maxRetries = 3) {
  let attempt = 0;
  while (attempt <= maxRetries) {
    const current = await store.get(runId);
    if (!current) {
      throw new Error(`withRetryOnLock: run "${runId}" not found`);
    }
    const next = await mutate(current);
    const expectedVersion = current.meta.version;
    try {
      await store.set(runId, next, expectedVersion);
      return next;
    } catch (err) {
      if (err instanceof OptimisticLockError && attempt < maxRetries) {
        await sleep(10 * 2 ** attempt);
        attempt++;
        continue;
      }
      throw err;
    }
  }
  throw new Error("withRetryOnLock: max retries exceeded");
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// src/store/vercel-kv.ts
var VercelKVStore = class {
  kv;
  ns;
  ttl;
  constructor({ kv, namespace = "default", ttlSeconds }) {
    this.kv = kv;
    this.ns = namespace;
    this.ttl = ttlSeconds;
  }
  // ── Key helpers ─────────────────────────────────────────────────────────
  runKey(runId) {
    return `layerless:${this.ns}:run:${runId}`;
  }
  statusIndexKey(status) {
    return `layerless:${this.ns}:idx:status:${status}`;
  }
  tenantIndexKey(tenantId) {
    return `layerless:${this.ns}:idx:tenant:${tenantId}`;
  }
  // ── get ─────────────────────────────────────────────────────────────────
  async get(runId) {
    const raw = await this.kv.get(this.runKey(runId));
    return raw ?? null;
  }
  // ── set ─────────────────────────────────────────────────────────────────
  async set(runId, checkpoint, expectedVersion) {
    const current = await this.get(runId);
    if (current !== null) {
      if (current.meta.version !== expectedVersion) {
        throw new OptimisticLockError(
          runId,
          expectedVersion,
          current.meta.version
        );
      }
    } else if (expectedVersion !== 0) {
      throw new OptimisticLockError(runId, expectedVersion, 0);
    }
    const setOptions = this.ttl ? { ex: this.ttl } : void 0;
    await this.kv.set(this.runKey(runId), checkpoint, setOptions);
    if (current?.meta.status && current.meta.status !== checkpoint.meta.status) {
      await this.kv.srem(
        this.statusIndexKey(current.meta.status),
        runId
      );
    }
    await this.kv.sadd(this.statusIndexKey(checkpoint.meta.status), runId);
    const tenantId = checkpoint.metadata["tenantId"];
    if (typeof tenantId === "string") {
      await this.kv.sadd(this.tenantIndexKey(tenantId), runId);
    }
  }
  // ── delete ──────────────────────────────────────────────────────────────
  async delete(runId) {
    const current = await this.get(runId);
    if (!current) return;
    await this.kv.del(this.runKey(runId));
    await this.kv.srem(this.statusIndexKey(current.meta.status), runId);
    const tenantId = current.metadata["tenantId"];
    if (typeof tenantId === "string") {
      await this.kv.srem(this.tenantIndexKey(tenantId), runId);
    }
  }
  // ── list ────────────────────────────────────────────────────────────────
  async list(options) {
    const limit = options?.limit ?? 20;
    let runIds;
    if (options?.tenantId) {
      runIds = await this.kv.smembers(
        this.tenantIndexKey(options.tenantId)
      );
    } else if (options?.status) {
      runIds = await this.kv.smembers(this.statusIndexKey(options.status));
    } else {
      const allStatuses = [
        "idle",
        "running",
        "yielded",
        "interrupted",
        "done",
        "error"
      ];
      const sets = await Promise.all(
        allStatuses.map((s) => this.kv.smembers(this.statusIndexKey(s)))
      );
      runIds = [...new Set(sets.flat())];
    }
    const start = options?.cursor ? runIds.indexOf(options.cursor) + 1 : 0;
    const page = runIds.slice(start, start + limit);
    const nextCursor = start + limit < runIds.length ? runIds[start + limit - 1] : void 0;
    const checkpoints = (await Promise.all(page.map((id) => this.get(id)))).filter((c) => c !== null);
    return { checkpoints, ...nextCursor !== void 0 ? { nextCursor } : {} };
  }
};

// src/node/index.ts
var CompiledNode = class {
  constructor(id, def) {
    this.id = id;
    this.def = def;
  }
  id;
  def;
};
function defineNode(id, def) {
  if (!id || id.trim() === "") {
    throw new Error("defineNode: node id must be a non-empty string");
  }
  if (id === "__START__" || id === "__END__") {
    throw new Error(`defineNode: "${id}" is a reserved node id`);
  }
  return new CompiledNode(id, def);
}

// src/graph/index.ts
var START = "__START__";
var END = "__END__";
var CompiledGraph = class {
  constructor(id, schema, store, nodes, edges, tickBudgetMs, maxStepsPerTick, maxTotalSteps, reliability, budget, llm, context, memoryStore, spawnRegistry, tenant, analytics) {
    this.id = id;
    this.schema = schema;
    this.store = store;
    this.nodes = nodes;
    this.edges = edges;
    this.tickBudgetMs = tickBudgetMs;
    this.maxStepsPerTick = maxStepsPerTick;
    this.maxTotalSteps = maxTotalSteps;
    this.reliability = reliability;
    this.budget = budget;
    this.llm = llm;
    this.context = context;
    this.memoryStore = memoryStore;
    this.spawnRegistry = spawnRegistry;
    this.tenant = tenant;
    this.analytics = analytics;
  }
  id;
  schema;
  store;
  nodes;
  edges;
  tickBudgetMs;
  maxStepsPerTick;
  maxTotalSteps;
  reliability;
  budget;
  llm;
  context;
  memoryStore;
  spawnRegistry;
  tenant;
  analytics;
  // ── Edge resolution ──────────────────────────────────────────────────────
  async resolveNextNode(fromId, state) {
    for (const edge of this.edges) {
      if (edge.type === "direct" && edge.from === fromId) return edge.to;
      if (edge.type === "conditional" && edge.from === fromId) return await edge.resolver(state);
    }
    return null;
  }
  /** Returns the parallel fan-out targets for a node, or null if not parallel. */
  getParallelTargets(fromId) {
    const edge = this.edges.find(
      (e) => e.type === "parallel" && e.from === fromId
    );
    return edge?.to ?? null;
  }
  /** Returns the merge target after all listed parallel nodes complete. */
  getMergeTarget(completedNodeIds) {
    for (const edge of this.edges) {
      if (edge.type !== "merge") continue;
      const allDone = edge.from.every((id) => completedNodeIds.includes(id));
      if (allDone) return edge.to;
    }
    return null;
  }
  getEntryNode() {
    const directStart = this.edges.find(
      (e) => e.type === "direct" && e.from === START
    );
    if (directStart) return directStart.to;
    const parallelStart = this.edges.find(
      (e) => e.type === "parallel" && e.from === START
    );
    if (parallelStart) return `__parallel__:${parallelStart.to.join(",")}`;
    return null;
  }
};
var GraphBuilder = class {
  constructor(_config) {
    this._config = _config;
  }
  _config;
  _nodes = /* @__PURE__ */ new Map();
  _edges = [];
  addNode(node) {
    if (this._nodes.has(node.id)) {
      throw new Error(`GraphBuilder: node "${node.id}" already added to graph "${this._config.id}"`);
    }
    this._nodes.set(node.id, node);
    return this;
  }
  addEdge(from, to) {
    this._validateEndpoint(from, "from");
    this._validateEndpoint(to, "to");
    if (from === END) throw new Error("GraphBuilder: END cannot have outgoing edges");
    this._edges.push({ type: "direct", from, to });
    return this;
  }
  addConditionalEdge(from, resolver) {
    if (!this._nodes.has(from) && from !== START) {
      throw new Error(`GraphBuilder: conditional edge source "${from}" not found`);
    }
    this._edges.push({ type: "conditional", from, resolver });
    return this;
  }
  /**
   * Fan-out: run multiple nodes in parallel after `from` completes.
   *
   * @example
   * graph
   *   .addEdge(START, "classify")
   *   .addParallelEdge("classify", ["researcher", "fact_checker"])
   *   .addMergeEdge(["researcher", "fact_checker"], "writer")
   *   .addEdge("writer", END)
   */
  addParallelEdge(from, to) {
    if (from !== START && !this._nodes.has(from)) {
      throw new Error(`GraphBuilder: parallel edge source "${String(from)}" not found`);
    }
    for (const nodeId of to) {
      if (!this._nodes.has(nodeId)) {
        throw new Error(`GraphBuilder: parallel edge target "${nodeId}" not found \u2014 call addNode() first`);
      }
    }
    if (to.length < 2) {
      throw new Error("GraphBuilder: addParallelEdge requires at least 2 target nodes");
    }
    this._edges.push({ type: "parallel", from, to });
    return this;
  }
  /**
   * Fan-in: after ALL listed parallel nodes complete, continue to `to`.
   * The state patches from all parallel nodes are merged before `to` runs.
   */
  addMergeEdge(from, to) {
    for (const nodeId of from) {
      if (!this._nodes.has(nodeId)) {
        throw new Error(`GraphBuilder: merge edge source "${nodeId}" not found`);
      }
    }
    this._validateEndpoint(to, "to");
    this._edges.push({ type: "merge", from, to });
    return this;
  }
  compile(overrides = {}) {
    const cfg = { ...this._config, ...overrides };
    if (!cfg.store) throw new MissingConfigError("store");
    if (!cfg.tickBudgetMs) throw new MissingConfigError("tickBudgetMs");
    if (!cfg.maxTotalSteps) throw new MissingConfigError("maxTotalSteps");
    this._validateGraph();
    this._productionChecklist(cfg);
    return new CompiledGraph(
      cfg.id,
      cfg.state,
      cfg.store,
      new Map(this._nodes),
      [...this._edges],
      cfg.tickBudgetMs,
      cfg.maxStepsPerTick ?? 5,
      cfg.maxTotalSteps,
      cfg.reliability ?? {},
      cfg.budget ?? {},
      cfg.llm,
      cfg.context ?? {},
      cfg.memoryStore,
      cfg.spawnRegistry,
      cfg.tenant,
      cfg.analytics
    );
  }
  _validateEndpoint(id, role) {
    if (id === START || id === END) return;
    if (!this._nodes.has(id)) {
      throw new Error(`GraphBuilder: edge ${role} "${String(id)}" not found \u2014 call addNode() first`);
    }
  }
  _validateGraph() {
    if (this._nodes.size === 0) {
      throw new Error(`GraphBuilder: graph "${this._config.id}" has no nodes`);
    }
    const hasStart = this._edges.some(
      (e) => (e.type === "direct" || e.type === "parallel" || e.type === "conditional") && e.from === START
    );
    if (!hasStart) {
      throw new Error(`GraphBuilder: graph "${this._config.id}" has no edge from START`);
    }
    const reachable = this._getReachableNodes();
    for (const nodeId of reachable) {
      if (nodeId === END) continue;
      const hasOutgoing = this._edges.some((e) => {
        if (e.type === "merge") return e.from.includes(nodeId);
        return e.from === nodeId;
      });
      if (!hasOutgoing) {
        throw new Error(`GraphBuilder: node "${nodeId}" has no outgoing edges`);
      }
    }
    for (const nodeId of this._nodes.keys()) {
      if (!reachable.has(nodeId)) {
        console.warn(`[layerless] Warning: node "${nodeId}" in graph "${this._config.id}" is not reachable from START`);
      }
    }
  }
  _getReachableNodes() {
    const visited = /* @__PURE__ */ new Set();
    const queue = [START];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === END || visited.has(current)) continue;
      if (current !== START) visited.add(current);
      for (const edge of this._edges) {
        if (edge.type === "direct" && edge.from === current) queue.push(edge.to);
        if (edge.type === "parallel" && edge.from === current) edge.to.forEach((n) => queue.push(n));
        if (edge.type === "merge" && edge.from.includes(current)) queue.push(edge.to);
      }
    }
    return visited;
  }
  // ── Production checklist ───────────────────────────────────────────────────
  // Warns about common mistakes that cause silent failures in production.
  // These fire at compile-time so you catch them before deploying.
  _productionChecklist(cfg) {
    const warnings = [];
    const graphId = `[layerless:${cfg.id}]`;
    if (cfg.tickBudgetMs && cfg.tickBudgetMs > 55e3) {
      warnings.push(
        `${graphId} tickBudgetMs=${cfg.tickBudgetMs}ms is dangerously close to Vercel's 60s limit. Set to 50_000 or less to give Layerless time to yield before timeout.`
      );
    }
    if (!cfg.budget?.maxTokensPerRun && !cfg.budget?.maxCostPerRun) {
      warnings.push(
        `${graphId} No token budget set. A runaway agent loop can generate large API bills. Add: budget: { maxCostPerRun: 0.50, onBudgetExceeded: "yield" }`
      );
    }
    const hasAiNodes = [...this._nodes.values()].some((n) => n.def.type === "ai");
    if (hasAiNodes && !cfg.llm) {
      warnings.push(
        `${graphId} Graph has ${[...this._nodes.values()].filter((n) => n.def.type === "ai").length} AI node(s) but no LLM client configured. Add: llm: createLlmClient({ model: "..." })`
      );
    }
    if (hasAiNodes && !cfg.memoryStore) {
      if ((cfg.maxTotalSteps ?? 0) > 10) {
        warnings.push(
          `${graphId} No memoryStore configured. Users will lose conversational context between separate runs. Add: memoryStore: new KVMemoryStore({ kv }) for production.`
        );
      }
    }
    if ((cfg.maxTotalSteps ?? 0) > 50 && !cfg.budget?.maxCostPerRun) {
      warnings.push(
        `${graphId} maxTotalSteps=${cfg.maxTotalSteps} with no cost cap. An infinite loop could generate thousands of API calls. Add a maxCostPerRun limit.`
      );
    }
    if ((cfg.maxTotalSteps ?? 0) > 20 && !cfg.context?.maxHistoryTokens) {
      warnings.push(
        `${graphId} Long-running agent (maxTotalSteps=${cfg.maxTotalSteps}) with no context compression. Message history will grow unbounded. Add: context: { maxHistoryTokens: 60_000 }`
      );
    }
    if (hasAiNodes && !cfg.reliability?.intentReset) {
      warnings.push(
        `${graphId} No intentReset policy. If a user sends a new message while the agent is mid-run, state may be corrupted. Add: reliability: { intentReset: "cancel-and-restart" }`
      );
    }
    if (warnings.length > 0) {
      console.warn("\n[layerless] \u26A0  Production checklist warnings:");
      warnings.forEach((w, i) => console.warn(`  ${i + 1}. ${w}`));
      console.warn("");
    }
  }
};
function defineGraph(config) {
  return new GraphBuilder(config);
}

// src/llm/client.ts
var AnthropicClient = class {
  apiKey;
  baseURL;
  maxRetries;
  constructor(opts = {}) {
    const key = opts.apiKey ?? process.env["ANTHROPIC_API_KEY"];
    if (!key) {
      throw new Error(
        "AnthropicClient: no API key found. Pass apiKey or set ANTHROPIC_API_KEY environment variable."
      );
    }
    this.apiKey = key;
    this.baseURL = opts.baseURL ?? "https://api.anthropic.com";
    this.maxRetries = opts.maxRetries ?? 2;
  }
  async call(options) {
    const tools = options.tools?.map(toolToAnthropic) ?? [];
    const body = {
      model: options.model,
      max_tokens: options.maxTokens ?? 4096,
      system: options.system,
      messages: options.messages.map(messageToAnthropic),
      ...tools.length > 0 && { tools },
      stream: !!options.onToken
    };
    let lastError = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        if (options.onToken) {
          return await this._streamCall(body, options.onToken, options.signal);
        }
        return await this._blockingCall(body, options.signal);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const status = err.status;
        if (status && status >= 400 && status < 500 && status !== 429) break;
        if (attempt < this.maxRetries) {
          await sleep2(500 * 2 ** attempt);
        }
      }
    }
    throw lastError ?? new Error("AnthropicClient: unknown error");
  }
  // ── Streaming call ─────────────────────────────────────────────────────────
  async _streamCall(body, onToken, signal) {
    const res = await this._fetch(body, signal);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let stopReason = "end_turn";
    let inputTokens = 0;
    let outputTokens = 0;
    const toolCalls = [];
    let currentToolCall = null;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") continue;
        let evt;
        try {
          evt = JSON.parse(data);
        } catch {
          continue;
        }
        const type = evt["type"];
        if (type === "message_start") {
          const usage = evt["message"]?.["usage"];
          inputTokens = usage?.["input_tokens"] ?? 0;
        }
        if (type === "content_block_start") {
          const block = evt["content_block"];
          if (block?.["type"] === "tool_use") {
            currentToolCall = {
              id: block["id"],
              name: block["name"],
              inputJson: ""
            };
          }
        }
        if (type === "content_block_delta") {
          const delta = evt["delta"];
          if (delta?.["type"] === "text_delta") {
            const t = delta["text"] ?? "";
            text += t;
            onToken(t);
          }
          if (delta?.["type"] === "input_json_delta" && currentToolCall) {
            currentToolCall.inputJson += delta["partial_json"] ?? "";
          }
        }
        if (type === "content_block_stop" && currentToolCall) {
          let input = {};
          try {
            input = JSON.parse(currentToolCall.inputJson);
          } catch {
          }
          toolCalls.push({ id: currentToolCall.id, name: currentToolCall.name, input });
          currentToolCall = null;
        }
        if (type === "message_delta") {
          const delta = evt["delta"];
          stopReason = delta?.["stop_reason"] ?? "end_turn";
          const usage = evt["usage"];
          outputTokens = usage?.["output_tokens"] ?? 0;
        }
      }
    }
    return {
      text: text || null,
      stopReason,
      toolCalls,
      usage: { inputTokens, outputTokens }
    };
  }
  // ── Blocking call ──────────────────────────────────────────────────────────
  async _blockingCall(body, signal) {
    const res = await this._fetch(body, signal);
    const data = await res.json();
    const content = data["content"] ?? [];
    let text = "";
    const toolCalls = [];
    for (const block of content) {
      const b = block;
      if (b["type"] === "text") text += b["text"];
      if (b["type"] === "tool_use") {
        toolCalls.push({ id: b["id"], name: b["name"], input: b["input"] });
      }
    }
    const usage = data["usage"] ?? {};
    return {
      text: text || null,
      stopReason: data["stop_reason"] ?? "end_turn",
      toolCalls,
      usage: {
        inputTokens: usage["input_tokens"] ?? 0,
        outputTokens: usage["output_tokens"] ?? 0
      }
    };
  }
  async _fetch(body, signal) {
    const res = await fetch(`${this.baseURL}/v1/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify(body),
      signal: signal ?? null
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const msg = err["error"]?.["message"] ?? `HTTP ${res.status}`;
      const error = new Error(`Anthropic API error: ${msg}`);
      error.status = res.status;
      throw error;
    }
    return res;
  }
};
function toolToAnthropic(tool) {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema
  };
}
function messageToAnthropic(msg) {
  if (typeof msg.content === "string") {
    return { role: msg.role, content: msg.content };
  }
  return {
    role: msg.role,
    content: msg.content.map(blockToAnthropic)
  };
}
function blockToAnthropic(block) {
  if (block.type === "text") return { type: "text", text: block.text };
  if (block.type === "tool_use") return { type: "tool_use", id: block.id, name: block.name, input: block.input };
  if (block.type === "tool_result") return { type: "tool_result", tool_use_id: block.tool_use_id, content: block.content };
  return block;
}
function sleep2(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// src/llm/gemini.ts
var GeminiClient = class {
  apiKey;
  baseURL;
  maxRetries;
  constructor(opts = {}) {
    const key = opts.apiKey ?? process.env["GEMINI_API_KEY"] ?? process.env["GOOGLE_API_KEY"];
    if (!key) {
      throw new Error(
        "GeminiClient: no API key found. Pass apiKey or set GEMINI_API_KEY environment variable."
      );
    }
    this.apiKey = key;
    this.baseURL = opts.baseURL ?? "https://generativelanguage.googleapis.com";
    this.maxRetries = opts.maxRetries ?? 2;
  }
  async call(options) {
    let lastError = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        if (options.onToken) {
          return await this._streamCall(options);
        }
        return await this._blockingCall(options);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const status = err.status;
        if (status && status >= 400 && status < 500 && status !== 429) break;
        if (attempt < this.maxRetries) await sleep3(500 * 2 ** attempt);
      }
    }
    throw lastError ?? new Error("GeminiClient: unknown error");
  }
  // ── Blocking call ──────────────────────────────────────────────────────────
  async _blockingCall(options) {
    const body = this._buildRequestBody(options);
    const url = this._buildUrl(options.model, false);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: options.signal ?? null
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const msg = err["error"]?.["message"] ?? `HTTP ${res.status}`;
      const error = new Error(`Gemini API error: ${msg}`);
      error.status = res.status;
      throw error;
    }
    const data = await res.json();
    return this._parseResponse(data);
  }
  // ── Streaming call ─────────────────────────────────────────────────────────
  async _streamCall(options) {
    const body = this._buildRequestBody(options);
    const url = this._buildUrl(options.model, true);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: options.signal ?? null
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const msg = err["error"]?.["message"] ?? `HTTP ${res.status}`;
      const error = new Error(`Gemini API error: ${msg}`);
      error.status = res.status;
      throw error;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    const toolCalls = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let stopReason = "end_turn";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "[" || trimmed === "]" || trimmed === ",") continue;
        let jsonStr = trimmed;
        if (jsonStr.startsWith("data: ")) jsonStr = jsonStr.slice(6);
        let chunk;
        try {
          chunk = JSON.parse(jsonStr);
        } catch {
          continue;
        }
        const parsed = this._parseResponse(chunk);
        if (parsed.text) {
          options.onToken?.(parsed.text);
          fullText += parsed.text;
        }
        toolCalls.push(...parsed.toolCalls);
        inputTokens = parsed.usage.inputTokens || inputTokens;
        outputTokens = parsed.usage.outputTokens || outputTokens;
        stopReason = parsed.stopReason;
      }
    }
    return {
      text: fullText || null,
      stopReason,
      toolCalls,
      usage: { inputTokens, outputTokens }
    };
  }
  // ── Request body builder ───────────────────────────────────────────────────
  _buildRequestBody(options) {
    const contents = [];
    for (const msg of options.messages) {
      const role = msg.role === "assistant" ? "model" : "user";
      if (typeof msg.content === "string") {
        contents.push({ role, parts: [{ text: msg.content }] });
      } else {
        const parts = [];
        for (const block of msg.content) {
          if (block.type === "text") {
            parts.push({ text: block.text });
          } else if (block.type === "tool_use") {
            parts.push({
              functionCall: {
                name: block.name,
                args: block.input
              }
            });
          } else if (block.type === "tool_result") {
            parts.push({
              functionResponse: {
                name: "tool",
                // Gemini needs the original fn name
                response: { content: block.content }
              }
            });
          }
        }
        if (parts.length > 0) contents.push({ role, parts });
      }
    }
    const body = {
      contents,
      systemInstruction: {
        parts: [{ text: options.system }]
      },
      generationConfig: {
        maxOutputTokens: options.maxTokens ?? 4096
      }
    };
    if (options.tools && options.tools.length > 0) {
      body.tools = [{
        functionDeclarations: options.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.inputSchema
        }))
      }];
    }
    return body;
  }
  _buildUrl(model, stream) {
    if (stream) {
      return `${this.baseURL}/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${this.apiKey}`;
    }
    return `${this.baseURL}/v1beta/models/${model}:generateContent?key=${this.apiKey}`;
  }
  // ── Response parser ────────────────────────────────────────────────────────
  _parseResponse(data) {
    const candidate = data.candidates?.[0];
    if (!candidate) {
      return {
        text: null,
        stopReason: "end_turn",
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 }
      };
    }
    let text = "";
    const toolCalls = [];
    for (const part of candidate.content?.parts ?? []) {
      if (part.text) text += part.text;
      if (part.functionCall) {
        toolCalls.push({
          id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: part.functionCall.name,
          input: part.functionCall.args ?? {}
        });
      }
    }
    const finishReason = candidate.finishReason ?? "STOP";
    const stopReason = finishReason === "STOP" ? "end_turn" : finishReason === "MAX_TOKENS" ? "max_tokens" : toolCalls.length > 0 ? "tool_use" : "end_turn";
    const usage = data.usageMetadata ?? {};
    return {
      text: text || null,
      stopReason,
      toolCalls,
      usage: {
        inputTokens: usage.promptTokenCount ?? 0,
        outputTokens: usage.candidatesTokenCount ?? 0
      }
    };
  }
};
function sleep3(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// src/llm/openai.ts
var OpenAIClient = class {
  apiKey;
  baseURL;
  maxRetries;
  orgId;
  constructor(opts = {}) {
    const key = opts.apiKey ?? process.env["OPENAI_API_KEY"];
    if (!key) {
      throw new Error(
        "OpenAIClient: no API key found. Pass apiKey or set OPENAI_API_KEY environment variable."
      );
    }
    this.apiKey = key;
    this.baseURL = opts.baseURL ?? "https://api.openai.com/v1";
    this.maxRetries = opts.maxRetries ?? 2;
    this.orgId = opts.orgId;
  }
  async call(options) {
    let lastError = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        if (options.onToken) return await this._streamCall(options);
        return await this._blockingCall(options);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const status = err.status;
        if (status && status >= 400 && status < 500 && status !== 429) break;
        if (attempt < this.maxRetries) await sleep4(500 * 2 ** attempt);
      }
    }
    throw lastError ?? new Error("OpenAIClient: unknown error");
  }
  // ── Blocking call ──────────────────────────────────────────────────────────
  async _blockingCall(options) {
    const body = this._buildBody(options, false);
    const res = await this._fetch("/chat/completions", body, options.signal);
    const data = await res.json();
    return this._parseResponse(data);
  }
  // ── Streaming call ─────────────────────────────────────────────────────────
  async _streamCall(options) {
    const body = this._buildBody(options, true);
    const res = await this._fetch("/chat/completions", body, options.signal);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    const toolCallAccumulator = /* @__PURE__ */ new Map();
    let inputTokens = 0;
    let outputTokens = 0;
    let stopReason = "end_turn";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data: ")) continue;
        const data = trimmed.slice(6);
        if (data === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) {
          fullText += delta.content;
          options.onToken?.(delta.content);
        }
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCallAccumulator.has(idx)) {
              toolCallAccumulator.set(idx, { id: tc.id ?? "", name: tc.function?.name ?? "", args: "" });
            }
            const acc = toolCallAccumulator.get(idx);
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name = tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
          }
        }
        const finishReason = chunk.choices?.[0]?.finish_reason;
        if (finishReason) {
          stopReason = finishReason === "stop" ? "end_turn" : finishReason === "tool_calls" ? "tool_use" : finishReason === "length" ? "max_tokens" : "end_turn";
        }
        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? 0;
          outputTokens = chunk.usage.completion_tokens ?? 0;
        }
      }
    }
    const toolCalls = [];
    for (const [, acc] of toolCallAccumulator) {
      let input = {};
      try {
        input = JSON.parse(acc.args);
      } catch {
      }
      toolCalls.push({ id: acc.id, name: acc.name, input });
    }
    return {
      text: fullText || null,
      stopReason,
      toolCalls,
      usage: { inputTokens, outputTokens }
    };
  }
  // ── Request body ───────────────────────────────────────────────────────────
  _buildBody(options, stream) {
    const systemMsg = { role: "system", content: options.system };
    const msgs = [systemMsg];
    for (const msg of options.messages) {
      if (typeof msg.content === "string") {
        msgs.push({ role: msg.role, content: msg.content });
        continue;
      }
      const parts = [];
      for (const block of msg.content) {
        if (block.type === "text") {
          parts.push({ type: "text", text: block.text });
        } else if (block.type === "tool_use") {
          msgs.push({
            role: "assistant",
            tool_calls: [{
              id: block.id,
              type: "function",
              function: { name: block.name, arguments: JSON.stringify(block.input) }
            }]
          });
          parts.length = 0;
          break;
        } else if (block.type === "tool_result") {
          msgs.push({
            role: "tool",
            tool_call_id: block.tool_use_id,
            content: block.content
          });
          parts.length = 0;
          break;
        }
      }
      if (parts.length > 0) {
        msgs.push({ role: msg.role, content: parts });
      }
    }
    const body = {
      model: options.model,
      messages: msgs,
      max_tokens: options.maxTokens ?? 4096,
      stream
    };
    if (stream) {
      body["stream_options"] = { include_usage: true };
    }
    if (options.tools && options.tools.length > 0) {
      body["tools"] = options.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema
        }
      }));
    }
    return body;
  }
  // ── Response parser ────────────────────────────────────────────────────────
  _parseResponse(data) {
    const choice = data.choices?.[0];
    const message = choice?.message;
    const text = message?.content ?? null;
    const toolCalls = (message?.tool_calls ?? []).map((tc) => {
      let input = {};
      try {
        input = JSON.parse(tc.function.arguments);
      } catch {
      }
      return { id: tc.id, name: tc.function.name, input };
    });
    const finishReason = choice?.finish_reason ?? "stop";
    const stopReason = finishReason === "stop" ? "end_turn" : finishReason === "tool_calls" ? "tool_use" : finishReason === "length" ? "max_tokens" : "end_turn";
    return {
      text,
      stopReason,
      toolCalls,
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0
      }
    };
  }
  // ── Fetch ──────────────────────────────────────────────────────────────────
  async _fetch(path, body, signal) {
    const headers = {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${this.apiKey}`
    };
    if (this.orgId) headers["OpenAI-Organization"] = this.orgId;
    const res = await fetch(`${this.baseURL}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: signal ?? null
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const msg = err["error"]?.["message"] ?? `HTTP ${res.status}`;
      const error = new Error(`OpenAI API error: ${msg}`);
      error.status = res.status;
      throw error;
    }
    return res;
  }
};
function sleep4(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// src/llm/index.ts
function createLlmClient(opts = {}) {
  const provider = opts.provider ?? detectProvider(opts.model);
  switch (provider) {
    case "anthropic": {
      const o = {};
      if (opts.apiKey) o.apiKey = opts.apiKey;
      if (opts.baseURL) o.baseURL = opts.baseURL;
      return new AnthropicClient(o);
    }
    case "gemini": {
      const o = {};
      if (opts.apiKey) o.apiKey = opts.apiKey;
      if (opts.baseURL) o.baseURL = opts.baseURL;
      return new GeminiClient(o);
    }
    case "openai": {
      const o = {};
      if (opts.apiKey) o.apiKey = opts.apiKey;
      if (opts.baseURL) o.baseURL = opts.baseURL;
      return new OpenAIClient(o);
    }
  }
}
function detectProvider(model) {
  if (model) {
    if (model.startsWith("claude-")) return "anthropic";
    if (model.startsWith("gemini-")) return "gemini";
    if (model.startsWith("gpt-") || /^o\d/.test(model)) return "openai";
  }
  if (process.env["ANTHROPIC_API_KEY"]) return "anthropic";
  if (process.env["GEMINI_API_KEY"] || process.env["GOOGLE_API_KEY"]) return "gemini";
  if (process.env["OPENAI_API_KEY"]) return "openai";
  throw new Error(
    "createLlmClient: could not detect provider.\n\nEither:\n  1. Pass a model name:    createLlmClient({ model: 'gemini-2.0-flash' })\n  2. Pass a provider:      createLlmClient({ provider: 'gemini' })\n  3. Set an env variable:  GEMINI_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY\n"
  );
}

// src/contracts/index.ts
async function checkContracts(nodeId, contracts, state, ctx, when, currentCostUsd) {
  const violations = [];
  const policy = contracts.onViolation ?? "interrupt";
  const clauses = when === "pre" ? [...contracts.pre ?? [], ...contracts.invariants ?? []] : when === "post" ? [...contracts.post ?? [], ...contracts.invariants ?? []] : contracts.invariants ?? [];
  if (when === "pre" && contracts.maxCostUsd !== void 0 && currentCostUsd !== void 0) {
    if (currentCostUsd >= contracts.maxCostUsd) {
      violations.push({
        nodeId,
        runId: ctx.runId,
        when: "cost",
        message: `Node cost ceiling exceeded: $${currentCostUsd.toFixed(5)} >= $${contracts.maxCostUsd}`,
        severity: "error",
        policy,
        state,
        at: Date.now()
      });
    }
  }
  for (const clause of clauses) {
    const severity = clause.severity ?? "error";
    let passed2;
    try {
      passed2 = await clause.check(state, ctx);
    } catch (err) {
      violations.push({
        nodeId,
        runId: ctx.runId,
        when,
        message: `Contract check threw: ${err.message}`,
        severity: "error",
        policy,
        state,
        at: Date.now()
      });
      continue;
    }
    if (!passed2) {
      violations.push({
        nodeId,
        runId: ctx.runId,
        when,
        message: clause.message,
        severity,
        policy,
        state,
        at: Date.now()
      });
    }
  }
  const hasErrors = violations.some((v) => v.severity === "error");
  const passed = violations.length === 0;
  const action = passed ? "pass" : hasErrors ? policy : "log";
  for (const v of violations) {
    const icon = v.severity === "error" ? "\u2717" : "\u26A0";
    const when_ = v.when === "pre" ? "PRE" : v.when === "post" ? "POST" : v.when.toUpperCase();
    console.warn(
      `[layerless:contracts] ${icon} [${when_}] node="${v.nodeId}" policy="${v.policy}": ${v.message}`
    );
  }
  return { passed, violations, action };
}
function aggregateEvalResults(violations, totalRuns) {
  const byNode = /* @__PURE__ */ new Map();
  for (const v of violations) {
    if (!byNode.has(v.nodeId)) byNode.set(v.nodeId, []);
    byNode.get(v.nodeId).push(v);
  }
  return [...byNode.entries()].map(([nodeId, nodeViolations]) => {
    const clauseStats = {};
    for (const v of nodeViolations) {
      if (!clauseStats[v.message]) {
        clauseStats[v.message] = { passed: totalRuns, total: totalRuns, rate: 1 };
      }
      clauseStats[v.message].passed--;
    }
    for (const stat of Object.values(clauseStats)) {
      stat.rate = stat.passed / stat.total;
    }
    return {
      nodeId,
      totalRuns,
      violations: nodeViolations,
      passRate: (totalRuns - nodeViolations.length) / totalRuns,
      clauseStats
    };
  });
}

// src/rag/index.ts
var SupabaseVectorAdapter = class {
  constructor(opts) {
    this.opts = opts;
  }
  opts;
  async search(query, topK, filter) {
    const embedding = await this.opts.embeddingFn(query);
    const rpcFn = this.opts.rpcFn ?? "match_documents";
    const { data, error } = await this.opts.supabase.rpc(rpcFn, {
      query_embedding: embedding,
      match_count: topK,
      ...filter && { filter }
    });
    if (error) throw new Error(`SupabaseVectorAdapter.search: ${JSON.stringify(error)}`);
    return (data ?? []).map((row) => ({
      content: String(row[this.opts.contentCol ?? "content"] ?? ""),
      score: Number(row["similarity"] ?? row["score"] ?? 0),
      metadata: row["metadata"] ?? {}
    }));
  }
};
var PineconeAdapter = class {
  constructor(opts) {
    this.opts = opts;
  }
  opts;
  async search(query, topK, filter) {
    const vector = await this.opts.embeddingFn(query);
    const results = await this.opts.index.query({
      vector,
      topK,
      includeMetadata: true,
      ...filter && { filter }
    });
    const contentField = this.opts.contentField ?? "content";
    return (results.matches ?? []).map((m) => ({
      content: String(m.metadata?.[contentField] ?? m.id),
      score: m.score,
      metadata: m.metadata ?? {}
    }));
  }
};
async function executeRagNode(def, state, ctx) {
  const queryFn = def.queryFrom ?? ((s) => {
    const msgs = s["messages"];
    if (Array.isArray(msgs)) {
      return String(msgs.at(-1)?.content ?? "");
    }
    return "";
  });
  const query = queryFn(state);
  if (!query.trim()) {
    console.warn(`[layerless:rag] node "${ctx.runId}" \u2014 empty query, skipping retrieval`);
    return { patch: {}, results: [], queryUsed: query };
  }
  const topK = def.topK ?? 5;
  const filter = def.filter?.(state, ctx);
  const results = await def.vectorStore.search(query, topK, filter);
  const minScore = def.minScore ?? 0.5;
  const filtered = results.filter((r) => r.score >= minScore);
  const formatFn = def.format ?? ((rs) => rs.map((r, i) => `[${i + 1}] ${r.content}`).join("\n\n---\n\n"));
  const contextText = formatFn(filtered);
  const storeAs = def.storeAs ?? "context";
  const patch = { [storeAs]: contextText };
  return { patch, results: filtered, queryUsed: query };
}
function defaultRagFormatter(results) {
  if (results.length === 0) return "No relevant context found.";
  return results.map((r, i) => `[Source ${i + 1}] (relevance: ${(r.score * 100).toFixed(0)}%)
${r.content}`).join("\n\n---\n\n");
}

// src/runner/executor.ts
async function executeNode(nodeId, graph, state, ctx, budget) {
  const node = graph.nodes.get(nodeId);
  if (!node) throw new Error(`executeNode: node "${nodeId}" not found in graph`);
  const startMs = Date.now();
  const events = [];
  if (node.def.type === "deterministic") {
    const def = node.def;
    const contracts = def.contracts;
    if (contracts) {
      const preResult = await checkContracts(nodeId, contracts, state, ctx, "pre");
      if (!preResult.passed && preResult.action !== "log") {
        if (preResult.action === "skip") {
          events.push({ type: "node:done", runId: ctx.runId, nodeId, durationMs: 0, statePatch: {} });
          return { patch: {}, events, interrupted: false, contractViolations: preResult.violations };
        }
        if (preResult.action === "interrupt" || preResult.action === "throw") {
          const msg = preResult.violations.map((v) => v.message).join("; ");
          if (preResult.action === "throw") throw new Error(`Contract violation: ${msg}`);
          return { patch: {}, events, interrupted: true, contractViolations: preResult.violations };
        }
      }
    }
    const patch = await def.execute(state, ctx);
    if (contracts) {
      const postState = { ...state, ...patch };
      const postResult = await checkContracts(nodeId, contracts, postState, ctx, "post");
      if (!postResult.passed && postResult.action === "throw") {
        throw new Error(`Post-condition violation: ${postResult.violations.map((v) => v.message).join("; ")}`);
      }
    }
    events.push({ type: "node:done", runId: ctx.runId, nodeId, durationMs: Date.now() - startMs, statePatch: patch });
    return { patch, events, interrupted: false };
  }
  if (node.def.type === "interrupt") {
    const def = node.def;
    await def.onInterrupt?.(state, ctx);
    events.push({ type: "node:done", runId: ctx.runId, nodeId, durationMs: Date.now() - startMs, statePatch: {} });
    return { patch: {}, events, interrupted: true };
  }
  if (node.def.type === "ai") {
    const def = node.def;
    let prepPatch = {};
    if (def.prepare) prepPatch = await def.prepare(state, ctx);
    const workingState = { ...state, ...prepPatch };
    const result = await runToolLoop(def, workingState, ctx, budget, nodeId, events, graph);
    let completePatch = {};
    if (def.onComplete) completePatch = await def.onComplete(result, workingState, ctx);
    const finalPatch = { ...prepPatch, ...completePatch };
    events.push({ type: "node:done", runId: ctx.runId, nodeId, durationMs: Date.now() - startMs, statePatch: finalPatch });
    return { patch: finalPatch, events, interrupted: false, usage: result.usage };
  }
  if (node.def.type === "rag") {
    const def = node.def;
    const { patch, results, queryUsed } = await executeRagNode(def, state, ctx);
    events.push({
      type: "node:done",
      runId: ctx.runId,
      nodeId,
      durationMs: Date.now() - startMs,
      statePatch: patch,
      // @ts-ignore — extra field for dev server display
      ragResults: results.length,
      ragQuery: queryUsed
    });
    return { patch, events, interrupted: false };
  }
  throw new Error(`executeNode: unknown node type "${node.def.type}"`);
}
async function runToolLoop(def, state, ctx, budget, nodeId, events, graph) {
  const maxSteps = def.maxStepsPerTick ?? graph.maxStepsPerTick;
  const llm = graph.llm;
  const toolResults = [];
  let stepsUsed = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let finalText = null;
  let yielded = false;
  const stateMessages = state["messages"];
  const workingMessages = Array.isArray(stateMessages) ? [...stateMessages] : [];
  const system = typeof def.system === "function" ? def.system(state) : def.system;
  if (!llm) {
    events.push({ type: "token", runId: ctx.runId, nodeId, delta: "[no LLM client configured]" });
    return {
      text: "[no LLM client configured \u2014 set graph.llm = new AnthropicClient()]",
      toolResults: [],
      stepsUsed: 0,
      yielded: false,
      usage: { inputTokens: 0, outputTokens: 0 }
    };
  }
  while (stepsUsed < maxSteps) {
    if (budget.exceeded(maxSteps)) {
      yielded = true;
      break;
    }
    const response = await llm.call({
      model: def.model,
      system,
      messages: workingMessages,
      ...def.tools && def.tools.length > 0 && { tools: def.tools },
      onToken: (delta) => {
        events.push({ type: "token", runId: ctx.runId, nodeId, delta });
      },
      signal: ctx.signal
    });
    stepsUsed++;
    totalInput += response.usage.inputTokens;
    totalOutput += response.usage.outputTokens;
    if (response.text) finalText = response.text;
    workingMessages.push({ role: "assistant", content: buildAssistantContent(response) });
    if (response.stopReason === "end_turn" || response.toolCalls.length === 0) break;
    const toolResultBlocks = [];
    for (const call of response.toolCalls) {
      const tool = (def.tools ?? []).find((t) => t.name === call.name);
      const toolStart = Date.now();
      if (!tool) {
        const msg = `Tool "${call.name}" not found`;
        toolResults.push({ toolName: call.name, input: call.input, output: null, durationMs: 0, error: msg });
        toolResultBlocks.push({ type: "tool_result", tool_use_id: call.id, content: `Error: ${msg}` });
        continue;
      }
      const retryPolicy = tool.retry ?? graph.reliability.toolRetry;
      const { output, error } = await executeToolWithRetry(tool, call.input, ctx, retryPolicy);
      toolResults.push({
        toolName: call.name,
        input: call.input,
        output,
        durationMs: Date.now() - toolStart,
        ...error !== void 0 && { error }
      });
      toolResultBlocks.push({ type: "tool_result", tool_use_id: call.id, content: error ? `Error: ${error}` : JSON.stringify(output) });
    }
    workingMessages.push({ role: "user", content: toolResultBlocks });
  }
  if (stepsUsed >= maxSteps) yielded = true;
  return { text: finalText, toolResults, stepsUsed, yielded, usage: { inputTokens: totalInput, outputTokens: totalOutput } };
}
async function executeToolWithRetry(tool, input, ctx, retry) {
  const attempts = retry?.attempts ?? 1;
  const backoffMs = retry?.backoffMs ?? 500;
  for (let i = 0; i < attempts; i++) {
    try {
      return { output: await tool.handler(input, ctx) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (i === attempts - 1) return { output: null, error: msg };
      await new Promise((r) => setTimeout(r, backoffMs * (i + 1)));
    }
  }
  return { output: null, error: "max retries exceeded" };
}
function buildAssistantContent(response) {
  const blocks = [];
  if (response.text) blocks.push({ type: "text", text: response.text });
  for (const call of response.toolCalls) {
    blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
  }
  if (blocks.length === 1 && blocks[0]?.type === "text") return blocks[0].text;
  return blocks;
}

// src/runner/tick-budget.ts
var TickBudget = class {
  _startMs;
  _budgetMs;
  _controller;
  /** Steps taken within this tick (resets each invocation). */
  _stepsThisTick = 0;
  constructor(budgetMs) {
    this._startMs = Date.now();
    this._budgetMs = budgetMs;
    this._controller = new AbortController();
  }
  // ── Accessors ─────────────────────────────────────────────────────────────
  get signal() {
    return this._controller.signal;
  }
  get elapsedMs() {
    return Date.now() - this._startMs;
  }
  get remainingMs() {
    return Math.max(0, this._budgetMs - this.elapsedMs);
  }
  get stepsThisTick() {
    return this._stepsThisTick;
  }
  // ── Budget checks ─────────────────────────────────────────────────────────
  /**
   * Returns true when we should yield — either the wall-clock budget is
   * exhausted or we've taken too many steps within this tick.
   */
  exceeded(maxStepsPerTick) {
    return this.elapsedMs >= this._budgetMs || this._stepsThisTick >= maxStepsPerTick;
  }
  /**
   * Signal the AbortController so any in-progress async work can clean up.
   * Called by the runner just before yielding.
   */
  abort() {
    this._controller.abort();
  }
  /** Increment step counter — called after each node execution. */
  recordStep() {
    this._stepsThisTick++;
  }
  /** Percentage of budget consumed — useful for logging + dev server. */
  usagePercent() {
    return Math.min(100, Math.round(this.elapsedMs / this._budgetMs * 100));
  }
};

// src/context/token-budget.ts
var PRICING = {
  // Gemini
  "gemini-2.5-flash-preview-04-17": { inputPer1M: 0.15, outputPer1M: 0.6 },
  "gemini-2.5-pro-preview-03-25": { inputPer1M: 1.25, outputPer1M: 10 },
  "gemini-1.5-flash": { inputPer1M: 0.075, outputPer1M: 0.3 },
  "gemini-1.5-pro": { inputPer1M: 1.25, outputPer1M: 5 },
  "gemini-2.0-flash-lite": { inputPer1M: 0.075, outputPer1M: 0.3 },
  // Anthropic
  "claude-sonnet-4-20250514": { inputPer1M: 3, outputPer1M: 15 },
  "claude-opus-4-20250514": { inputPer1M: 15, outputPer1M: 75 },
  "claude-haiku-4-5-20251001": { inputPer1M: 0.8, outputPer1M: 4 },
  // OpenAI
  "gpt-4o": { inputPer1M: 2.5, outputPer1M: 10 },
  "gpt-4o-mini": { inputPer1M: 0.15, outputPer1M: 0.6 },
  "o3-mini": { inputPer1M: 1.1, outputPer1M: 4.4 }
};
var DEFAULT_PRICING = { inputPer1M: 1, outputPer1M: 4 };
function getPricing(model) {
  if (PRICING[model]) return PRICING[model];
  for (const [key, price] of Object.entries(PRICING)) {
    if (model.startsWith(key) || key.startsWith(model)) return price;
  }
  return DEFAULT_PRICING;
}
function estimateCost(model, inputTokens, outputTokens) {
  const p = getPricing(model);
  return inputTokens / 1e6 * p.inputPer1M + outputTokens / 1e6 * p.outputPer1M;
}
var TokenBudget = class {
  _config;
  _totalInput = 0;
  _totalOutput = 0;
  _totalCost = 0;
  _nodeUsages = [];
  constructor(config) {
    this._config = config;
  }
  // ── Record ─────────────────────────────────────────────────────────────────
  record(nodeId, model, inputTokens, outputTokens, stepCount = 1) {
    const cost = estimateCost(model, inputTokens, outputTokens);
    this._totalInput += inputTokens;
    this._totalOutput += outputTokens;
    this._totalCost += cost;
    this._nodeUsages.push({
      nodeId,
      model,
      inputTokens,
      outputTokens,
      estimatedCostUsd: cost,
      stepCount,
      recordedAt: Date.now()
    });
  }
  // ── Read ───────────────────────────────────────────────────────────────────
  get totalInputTokens() {
    return this._totalInput;
  }
  get totalOutputTokens() {
    return this._totalOutput;
  }
  get totalTokens() {
    return this._totalInput + this._totalOutput;
  }
  get estimatedCostUsd() {
    return this._totalCost;
  }
  get nodeUsages() {
    return [...this._nodeUsages];
  }
  /** Formatted cost string e.g. "$0.0023" */
  get costString() {
    return `$${this._totalCost.toFixed(4)}`;
  }
  // ── Limit checks ───────────────────────────────────────────────────────────
  /**
   * Check if any budget limit is exceeded.
   * Returns the reason if exceeded, null if within budget.
   */
  checkLimits() {
    const cfg = this._config;
    if (cfg.maxTokensPerRun && this.totalTokens >= cfg.maxTokensPerRun) {
      return {
        type: "tokens",
        limit: cfg.maxTokensPerRun,
        current: this.totalTokens,
        message: `Token limit reached: ${this.totalTokens} / ${cfg.maxTokensPerRun}`
      };
    }
    if (cfg.maxCostPerRun && this._totalCost >= cfg.maxCostPerRun) {
      return {
        type: "cost",
        limit: cfg.maxCostPerRun,
        current: this._totalCost,
        message: `Cost limit reached: ${this.costString} / $${cfg.maxCostPerRun}`
      };
    }
    return null;
  }
  /**
   * Returns true if we're approaching a limit (within 20%).
   * Useful for deciding when to start compressing context.
   */
  isApproachingLimit() {
    const cfg = this._config;
    if (cfg.maxTokensPerRun) {
      if (this.totalTokens >= cfg.maxTokensPerRun * 0.8) return true;
    }
    if (cfg.maxCostPerRun) {
      if (this._totalCost >= cfg.maxCostPerRun * 0.8) return true;
    }
    return false;
  }
  // ── Snapshot ───────────────────────────────────────────────────────────────
  snapshot() {
    return {
      totalInputTokens: this._totalInput,
      totalOutputTokens: this._totalOutput,
      totalTokens: this.totalTokens,
      estimatedCostUsd: this._totalCost,
      costString: this.costString,
      nodeBreakdown: this.nodeUsages,
      limits: {
        ...this._config.maxTokensPerRun !== void 0 && { maxTokensPerRun: this._config.maxTokensPerRun },
        ...this._config.maxCostPerRun !== void 0 && { maxCostPerRun: this._config.maxCostPerRun }
      }
    };
  }
};

// src/memory/manager.ts
var MemoryManager = class {
  constructor(store, agentId) {
    this.store = store;
    this.agentId = agentId;
  }
  store;
  agentId;
  // ── Write ─────────────────────────────────────────────────────────────────
  /**
   * Store a memory.
   *
   * @example
   * await ctx.memory.remember("user_name", "Ganesh", {
   *   scope:   "user",
   *   scopeId: userId,
   * })
   */
  async remember(key, value, options) {
    await this.store.set({
      key,
      value,
      scope: options.scope,
      ...options.scopeId !== void 0 && { scopeId: options.scopeId },
      ...options.ttlMs !== void 0 && { ttlMs: options.ttlMs }
    });
  }
  /**
   * Append to a list memory (e.g. conversation history, fact list).
   * Creates the list if it doesn't exist.
   */
  async append(key, item, options) {
    const existing = await this.recall(key, options);
    const list = Array.isArray(existing) ? existing : [];
    const updated = [...list, item];
    const trimmed = options.maxItems ? updated.slice(-options.maxItems) : updated;
    await this.remember(key, trimmed, options);
  }
  /**
   * Forget a memory.
   */
  async forget(key, options) {
    await this.store.delete(key, options.scope, options.scopeId);
  }
  // ── Read ──────────────────────────────────────────────────────────────────
  /**
   * Retrieve a memory value. Returns null if not found.
   *
   * @example
   * const name = await ctx.memory.recall("user_name", {
   *   scope: "user", scopeId: userId,
   * })
   */
  async recall(key, options) {
    const entry = await this.store.get(key, options.scope, options.scopeId);
    return entry?.value ?? null;
  }
  /**
   * Retrieve multiple memories at once.
   */
  async recallAll(keys, options) {
    const results = await Promise.all(
      keys.map(async (k) => [k, await this.recall(k, options)])
    );
    return Object.fromEntries(results);
  }
  /**
   * List all memories in a scope.
   */
  async list(options) {
    return await this.store.list(options.scope, options.scopeId, options.limit);
  }
  /**
   * Search memories by text.
   *
   * @example
   * const relevant = await ctx.memory.search("quantum", {
   *   scope: "agent",
   * })
   */
  async search(query, options) {
    return await this.store.search(query, options.scope, options.scopeId, options.limit);
  }
  // ── Convenience: conversation history ────────────────────────────────────
  /**
   * Load the conversation history for a user/thread.
   * Returns an empty array if no history exists.
   */
  async loadHistory(options) {
    const history = await this.recall("__conversation_history__", options);
    if (!Array.isArray(history)) return [];
    const messages = history;
    return options.maxMessages ? messages.slice(-options.maxMessages) : messages;
  }
  /**
   * Save a message to conversation history.
   * Automatically trims to maxMessages (default: 100).
   */
  async saveMessage(message, options) {
    await this.append("__conversation_history__", message, {
      ...options,
      maxItems: options.maxMessages ?? 100
    });
  }
  /**
   * Clear conversation history for a user/thread.
   */
  async clearHistory(options) {
    await this.forget("__conversation_history__", options);
  }
  // ── Agent-scoped convenience ───────────────────────────────────────────────
  /** Remember something globally for this agent (all users see it). */
  async agentRemember(key, value, ttlMs) {
    await this.remember(key, value, {
      scope: "agent",
      ...ttlMs !== void 0 && { ttlMs }
    });
  }
  /** Recall a global agent memory. */
  async agentRecall(key) {
    return await this.recall(key, { scope: "agent" });
  }
  /** The agent ID this manager is scoped to. */
  get id() {
    return this.agentId;
  }
};

// src/memory/store.ts
var MemoryMemoryStore = class {
  _store = /* @__PURE__ */ new Map();
  _key(key, scope, scopeId) {
    return `${scope}:${scopeId ?? "__global__"}:${key}`;
  }
  async set(entry) {
    const k = this._key(entry.key, entry.scope, entry.scopeId);
    const existing = this._store.get(k);
    const now = Date.now();
    this._store.set(k, {
      ...entry,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    });
  }
  async get(key, scope, scopeId) {
    const entry = this._store.get(this._key(key, scope, scopeId));
    if (!entry) return null;
    if (entry.ttlMs && Date.now() - entry.createdAt > entry.ttlMs) {
      this._store.delete(this._key(key, scope, scopeId));
      return null;
    }
    return entry;
  }
  async delete(key, scope, scopeId) {
    this._store.delete(this._key(key, scope, scopeId));
  }
  async list(scope, scopeId, limit = 50) {
    const prefix = `${scope}:${scopeId ?? "__global__"}:`;
    const now = Date.now();
    return [...this._store.entries()].filter(([k, v]) => k.startsWith(prefix) && !(v.ttlMs && now - v.createdAt > v.ttlMs)).map(([, v]) => v).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }
  async search(query, scope, scopeId, limit = 10) {
    const all = await this.list(scope, scopeId, 1e3);
    const lower = query.toLowerCase();
    return all.filter((e) => JSON.stringify(e.value).toLowerCase().includes(lower)).slice(0, limit);
  }
  /** Test helper — clear all memories. */
  clear() {
    this._store.clear();
  }
  size() {
    return this._store.size;
  }
};
var KVMemoryStore = class {
  kv;
  ns;
  constructor({ kv, namespace = "layerless-memory" }) {
    this.kv = kv;
    this.ns = namespace;
  }
  _key(key, scope, scopeId) {
    return `${this.ns}:${scope}:${scopeId ?? "__global__"}:${key}`;
  }
  async set(entry) {
    const k = this._key(entry.key, entry.scope, entry.scopeId);
    const existing = await this.kv.get(k);
    const now = Date.now();
    const full = {
      ...entry,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };
    const opts = entry.ttlMs ? { ex: Math.ceil(entry.ttlMs / 1e3) } : void 0;
    await this.kv.set(k, full, opts);
  }
  async get(key, scope, scopeId) {
    return await this.kv.get(this._key(key, scope, scopeId));
  }
  async delete(key, scope, scopeId) {
    await this.kv.del(this._key(key, scope, scopeId));
  }
  async list(scope, scopeId, limit = 50) {
    const pattern = `${this.ns}:${scope}:${scopeId ?? "__global__"}:*`;
    const keys = await this.kv.keys(pattern);
    const entries = await Promise.all(keys.map((k) => this.kv.get(k)));
    return entries.filter((e) => e !== null).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }
  async search(query, scope, scopeId, limit = 10) {
    const all = await this.list(scope, scopeId, 500);
    const lower = query.toLowerCase();
    return all.filter((e) => JSON.stringify(e.value).toLowerCase().includes(lower)).slice(0, limit);
  }
};

// src/spawn/index.ts
var SpawnRegistry = class {
  _graphs = /* @__PURE__ */ new Map();
  register(name, graph) {
    this._graphs.set(name, graph);
    return this;
  }
  get(name) {
    return this._graphs.get(name) ?? null;
  }
  has(name) {
    return this._graphs.has(name);
  }
  list() {
    return [...this._graphs.keys()];
  }
};
function createSpawnFn(registry, parentStore, parentMem, parentMeta, depth, maxDepth) {
  return async function spawn(agentName, options = {}) {
    if (depth >= maxDepth) {
      throw new Error(
        `ctx.spawn: max spawn depth (${maxDepth}) reached. Cannot spawn "${agentName}" from depth ${depth}.`
      );
    }
    if (!registry) {
      throw new Error(
        `ctx.spawn: no SpawnRegistry configured on this graph. Add a spawnRegistry to defineGraph({ ..., spawnRegistry })`
      );
    }
    const subGraph = registry.get(agentName);
    if (!subGraph) {
      throw new Error(
        `ctx.spawn: agent "${agentName}" not found in registry. Available agents: [${registry.list().join(", ")}]`
      );
    }
    const overriddenGraph = Object.assign(
      Object.create(Object.getPrototypeOf(subGraph)),
      subGraph,
      {
        store: parentStore,
        tickBudgetMs: options.tickBudgetMs ?? 3e4,
        maxTotalSteps: options.maxSteps ?? 10,
        memoryStore: parentMem ?? subGraph.memoryStore
      }
    );
    const runner = new AgentRunner(overriddenGraph);
    const startMs = Date.now();
    const metadata = { ...parentMeta, ...options.metadata, __spawnDepth: depth + 1 };
    let finalResult = {
      state: {},
      runId: makeRunId(),
      totalSteps: 0,
      durationMs: 0,
      estimatedCostUsd: 0,
      status: "error"
    };
    try {
      for await (const event of runner.stream({
        ...options.input !== void 0 && { input: options.input },
        metadata
      })) {
        if (event.type === "done") {
          finalResult = {
            state: event.checkpoint.state,
            runId: event.runId,
            totalSteps: event.totalSteps,
            durationMs: Date.now() - startMs,
            estimatedCostUsd: event.budgetSnapshot?.estimatedCostUsd ?? 0,
            status: "done"
          };
        }
        if (event.type === "yield") {
          finalResult = {
            state: event.checkpoint.state,
            runId: event.runId,
            totalSteps: 0,
            durationMs: Date.now() - startMs,
            estimatedCostUsd: 0,
            status: "yielded"
          };
        }
        if (event.type === "error") {
          throw event.error;
        }
      }
    } catch (err) {
      finalResult.status = "error";
      finalResult.durationMs = Date.now() - startMs;
      throw err;
    }
    console.log(
      `[layerless] spawn("${agentName}") completed \u2014 ${finalResult.totalSteps} steps, ${finalResult.durationMs}ms, $${finalResult.estimatedCostUsd.toFixed(5)}`
    );
    return finalResult;
  };
}

// src/analytics/index.ts
var MemoryAnalyticsStore = class {
  _runs = [];
  _nodes = [];
  async recordRun(run) {
    this._runs.push(run);
  }
  async recordNode(node) {
    this._nodes.push(node);
  }
  async queryRuns(opts) {
    return this._filter(this._runs, opts);
  }
  async queryNodes(opts) {
    let results = this._filter(this._nodes, opts);
    if (opts.nodeId) results = results.filter((n) => n.nodeId === opts.nodeId);
    return results;
  }
  _filter(items, opts) {
    let results = [...items];
    if (opts.graphId) results = results.filter((i) => i.graphId === opts.graphId);
    if (opts.tenantId) results = results.filter((i) => i.tenantId === opts.tenantId);
    if (opts.from) {
      const from = typeof opts.from === "string" ? new Date(opts.from).getTime() : opts.from;
      results = results.filter((i) => (i.startedAt ?? i.recordedAt ?? 0) >= from);
    }
    if (opts.to) {
      const to = typeof opts.to === "string" ? new Date(opts.to).getTime() : opts.to;
      results = results.filter((i) => (i.startedAt ?? i.recordedAt ?? 0) <= to);
    }
    if (opts.limit) results = results.slice(-opts.limit);
    return results;
  }
  /** Dev helper */
  clear() {
    this._runs = [];
    this._nodes = [];
  }
  get runCount() {
    return this._runs.length;
  }
  get nodeCount() {
    return this._nodes.length;
  }
};
var SupabaseAnalyticsStore = class {
  sb;
  runs;
  nodes;
  constructor({ supabase, runsTable = "layerless_runs", nodesTable = "layerless_nodes" }) {
    this.sb = supabase;
    this.runs = runsTable;
    this.nodes = nodesTable;
  }
  async recordRun(run) {
    const { error } = await this.sb.from(this.runs).insert({
      run_id: run.runId,
      graph_id: run.graphId,
      status: run.status,
      started_at: run.startedAt,
      duration_ms: run.durationMs,
      total_steps: run.totalSteps,
      total_ticks: run.totalTicks,
      total_tokens: run.totalTokens,
      estimated_cost: run.estimatedCostUsd,
      tenant_id: run.tenantId,
      error: run.error,
      metadata: run.metadata
    });
    if (error) console.warn("[layerless:analytics] Failed to record run:", error);
  }
  async recordNode(node) {
    const { error } = await this.sb.from(this.nodes).insert({
      run_id: node.runId,
      graph_id: node.graphId,
      node_id: node.nodeId,
      node_type: node.nodeType,
      duration_ms: node.durationMs,
      input_tokens: node.inputTokens,
      output_tokens: node.outputTokens,
      estimated_cost: node.estimatedCostUsd,
      contract_violations: node.contractViolations,
      recorded_at: node.recordedAt
    });
    if (error) console.warn("[layerless:analytics] Failed to record node:", error);
  }
  async queryRuns(opts) {
    const { data } = await this.sb.from(this.runs).select("*").limit(opts.limit ?? 100);
    return (data ?? []).map(rowToRun);
  }
  async queryNodes(opts) {
    const { data } = await this.sb.from(this.nodes).select("*").limit(opts.limit ?? 500);
    return (data ?? []).map(rowToNode);
  }
};
function rowToRun(r) {
  return {
    runId: r["run_id"],
    graphId: r["graph_id"],
    status: r["status"],
    startedAt: r["started_at"],
    durationMs: r["duration_ms"],
    totalSteps: r["total_steps"],
    totalTicks: r["total_ticks"],
    totalTokens: r["total_tokens"],
    estimatedCostUsd: r["estimated_cost"],
    ...r["tenant_id"] ? { tenantId: r["tenant_id"] } : {},
    ...r["error"] ? { error: r["error"] } : {},
    ...r["metadata"] ? { metadata: r["metadata"] } : {}
  };
}
function rowToNode(r) {
  return {
    runId: r["run_id"],
    graphId: r["graph_id"],
    nodeId: r["node_id"],
    nodeType: r["node_type"],
    durationMs: r["duration_ms"],
    inputTokens: r["input_tokens"],
    outputTokens: r["output_tokens"],
    estimatedCostUsd: r["estimated_cost"],
    contractViolations: r["contract_violations"],
    recordedAt: r["recorded_at"]
  };
}
var AnalyticsManager = class {
  constructor(store, graphId) {
    this.store = store;
    this.graphId = graphId;
  }
  store;
  graphId;
  // ── Record ─────────────────────────────────────────────────────────────────
  async recordRun(run) {
    await this.store.recordRun({ ...run, graphId: this.graphId });
  }
  async recordNode(node) {
    await this.store.recordNode({ ...node, graphId: this.graphId });
  }
  // ── Summary ────────────────────────────────────────────────────────────────
  /**
   * High-level summary of agent performance.
   * The single number that tells you if your agent is healthy.
   *
   * @example
   * const stats = await analytics.summary({ from: "2026-04-01" })
   * // {
   * //   totalRuns: 1240,
   * //   successRate: 0.97,
   * //   avgDurationMs: 1850,
   * //   p95DurationMs: 4200,
   * //   avgCostUsd: 0.00031,
   * //   totalCostUsd: 0.38,
   * //   avgTokens: 620,
   * //   errorCount: 37,
   * // }
   */
  async summary(opts = {}) {
    const runs = await this.store.queryRuns({ ...opts, graphId: this.graphId });
    if (runs.length === 0) {
      return {
        totalRuns: 0,
        successRate: 0,
        avgDurationMs: 0,
        p95DurationMs: 0,
        avgCostUsd: 0,
        totalCostUsd: 0,
        avgTokens: 0,
        errorCount: 0
      };
    }
    const durations = runs.map((r) => r.durationMs).sort((a, b) => a - b);
    const p95idx = Math.floor(durations.length * 0.95);
    return {
      totalRuns: runs.length,
      successRate: runs.filter((r) => r.status === "done").length / runs.length,
      avgDurationMs: Math.round(durations.reduce((a, b) => a + b, 0) / durations.length),
      p95DurationMs: durations[p95idx] ?? 0,
      avgCostUsd: runs.reduce((a, r) => a + r.estimatedCostUsd, 0) / runs.length,
      totalCostUsd: runs.reduce((a, r) => a + r.estimatedCostUsd, 0),
      avgTokens: Math.round(runs.reduce((a, r) => a + r.totalTokens, 0) / runs.length),
      errorCount: runs.filter((r) => r.status === "error").length
    };
  }
  /**
   * Per-node breakdown — which nodes are slow? expensive? failing?
   *
   * @example
   * const nodes = await analytics.byNode({ from: "2026-04-01" })
   * // {
   * //   chat:           { runs: 892, avgDurationMs: 1200, avgCostUsd: 0.00028 },
   * //   generate_quote: { runs: 348, avgDurationMs: 45,   avgCostUsd: 0.00001 },
   * // }
   */
  async byNode(opts = {}) {
    const nodes = await this.store.queryNodes({ ...opts, graphId: this.graphId });
    const grouped = /* @__PURE__ */ new Map();
    for (const n of nodes) {
      if (!grouped.has(n.nodeId)) grouped.set(n.nodeId, []);
      grouped.get(n.nodeId).push(n);
    }
    const result = {};
    for (const [nodeId, records] of grouped) {
      const durations = records.map((r) => r.durationMs).sort((a, b) => a - b);
      result[nodeId] = {
        runs: records.length,
        avgDurationMs: Math.round(durations.reduce((a, b) => a + b, 0) / durations.length),
        p95DurationMs: durations[Math.floor(durations.length * 0.95)] ?? 0,
        avgCostUsd: records.reduce((a, r) => a + r.estimatedCostUsd, 0) / records.length,
        totalCostUsd: records.reduce((a, r) => a + r.estimatedCostUsd, 0),
        avgTokens: Math.round(records.reduce((a, r) => a + r.inputTokens + r.outputTokens, 0) / records.length),
        contractViolations: records.reduce((a, r) => a + r.contractViolations, 0)
      };
    }
    return result;
  }
  /**
   * Cost breakdown — how much did each day/node cost?
   */
  async costBreakdown(opts = {}) {
    const runs = await this.store.queryRuns({ ...opts, graphId: this.graphId });
    const nodes = await this.store.queryNodes({ ...opts, graphId: this.graphId });
    const daily = {};
    for (const r of runs) {
      const day = new Date(r.startedAt).toISOString().slice(0, 10);
      daily[day] = (daily[day] ?? 0) + r.estimatedCostUsd;
    }
    const perNode = {};
    for (const n of nodes) {
      perNode[n.nodeId] = (perNode[n.nodeId] ?? 0) + n.estimatedCostUsd;
    }
    return {
      totalUsd: runs.reduce((a, r) => a + r.estimatedCostUsd, 0),
      dailyUsd: daily,
      perNodeUsd: perNode
    };
  }
  /**
   * Recent errors — for debugging production failures.
   * "What went wrong in the last hour?"
   */
  async errors(opts = {}) {
    const runs = await this.store.queryRuns({ ...opts, graphId: this.graphId, limit: opts.limit ?? 20 });
    return runs.filter((r) => r.status === "error").slice(0, opts.limit ?? 20);
  }
};

// src/context/context-manager.ts
function estimateTokens(messages) {
  let chars = 0;
  for (const msg of messages) {
    if (typeof msg.content === "string") {
      chars += msg.content.length;
    } else {
      for (const block of msg.content) {
        if (block.type === "text") chars += block.text.length;
        if (block.type === "tool_result") chars += block.content.length;
      }
    }
  }
  return Math.ceil(chars / 4);
}
var ContextManager = class {
  _config;
  constructor(config = {}) {
    this._config = {
      maxHistoryTokens: config.maxHistoryTokens ?? 6e4,
      strategy: config.strategy ?? "sliding-window",
      windowSize: config.windowSize ?? 20,
      keepFirst: config.keepFirst ?? 1
    };
  }
  /**
   * Check if the message history needs compression.
   */
  needsCompression(messages) {
    return estimateTokens(messages) >= this._config.maxHistoryTokens;
  }
  /**
   * Compress the message history using the configured strategy.
   * Returns the compressed messages + a summary of what was removed.
   */
  async compress(messages, llm, model) {
    const original = messages.length;
    switch (this._config.strategy) {
      case "sliding-window":
        return this._slidingWindow(messages, original);
      case "truncate":
        return this._truncate(messages, original);
      case "summarise":
        if (!llm || !model) {
          console.warn("[layerless] contextPressure: 'summarise' needs an LLM client \u2014 falling back to sliding-window");
          return this._slidingWindow(messages, original);
        }
        return await this._summarise(messages, original, llm, model);
    }
  }
  // ── Strategies ─────────────────────────────────────────────────────────────
  _slidingWindow(messages, original) {
    const keepFirst = this._config.keepFirst;
    const windowSize = this._config.windowSize;
    if (messages.length <= keepFirst + windowSize) {
      return { messages, summary: "No compression needed", removedCount: 0 };
    }
    const head = messages.slice(0, keepFirst);
    const tail = messages.slice(-windowSize);
    const removed = original - head.length - tail.length;
    const notice = {
      role: "user",
      content: `[Context compressed: ${removed} earlier messages were removed to stay within limits. The conversation continues below.]`
    };
    return {
      messages: [...head, notice, ...tail],
      summary: `Sliding window: kept first ${keepFirst} + last ${windowSize} messages`,
      removedCount: removed
    };
  }
  _truncate(messages, original) {
    const keepFirst = this._config.keepFirst;
    let working = [...messages];
    while (working.length > keepFirst + 2 && estimateTokens(working) >= this._config.maxHistoryTokens) {
      working.splice(keepFirst, 1);
    }
    const removed = original - working.length;
    return {
      messages: working,
      summary: `Truncated ${removed} messages from middle`,
      removedCount: removed
    };
  }
  async _summarise(messages, original, llm, model) {
    const keepFirst = this._config.keepFirst;
    const windowSize = Math.floor(this._config.windowSize / 2);
    const head = messages.slice(0, keepFirst);
    const tail = messages.slice(-windowSize);
    const middle = messages.slice(keepFirst, messages.length - windowSize);
    if (middle.length === 0) {
      return { messages, summary: "Nothing to summarise", removedCount: 0 };
    }
    const middleText = middle.map((m) => {
      const role = m.role === "assistant" ? "Assistant" : "User";
      const content = typeof m.content === "string" ? m.content : m.content.map((b) => b.type === "text" ? b.text : `[${b.type}]`).join(" ");
      return `${role}: ${content}`;
    }).join("\n\n");
    let summaryText = "";
    try {
      const response = await llm.call({
        model,
        system: "You are a precise summariser. Summarise the conversation history concisely, preserving all key facts, decisions, and context. Be thorough but brief.",
        messages: [{
          role: "user",
          content: `Please summarise this conversation history:

${middleText}`
        }]
      });
      summaryText = response.text ?? "Summary unavailable";
    } catch {
      return this._slidingWindow(messages, original);
    }
    const summaryMsg = {
      role: "user",
      content: `[Summary of ${middle.length} earlier messages]: ${summaryText}`
    };
    return {
      messages: [...head, summaryMsg, ...tail],
      summary: summaryText,
      removedCount: middle.length
    };
  }
};

// src/runner/index.ts
var AgentRunner = class {
  constructor(graph) {
    this.graph = graph;
  }
  graph;
  // ── stream() ───────────────────────────────────────────────────────────────
  /**
   * Run the agent graph for one serverless tick, yielding stream events.
   *
   * This is an async generator — callers use `for await (const event of ...)`.
   * The generator terminates when the run reaches END, yields, interrupts,
   * or errors — never exceeding tickBudgetMs.
   */
  async *stream(options = {}) {
    const runStartMs = Date.now();
    const budget = new TickBudget(this.graph.tickBudgetMs);
    const tokenBudget = new TokenBudget(this.graph.budget);
    const analyticsManager = this.graph.analytics ? new AnalyticsManager(this.graph.analytics, this.graph.id) : null;
    const contextManager = new ContextManager(this.graph.context);
    let checkpoint = null;
    let lastStoredVersion = 0;
    try {
      checkpoint = await this._loadOrCreate(options);
      lastStoredVersion = checkpoint.meta.version;
      const manager = new StateManager(this.graph.schema, checkpoint);
      let currentNodeId = this._resolveCurrentNode(checkpoint);
      if (!currentNodeId) {
        currentNodeId = this.graph.getEntryNode();
        if (!currentNodeId) {
          throw new Error(`Graph "${this.graph.id}" has no edge from START`);
        }
        manager.__updateMeta({ status: "running", tickCount: 1 });
      } else {
        manager.__updateMeta({
          status: "running",
          tickCount: checkpoint.meta.tickCount + 1
        });
      }
      lastStoredVersion = yield* this._persist(manager, lastStoredVersion);
      const completedParallelNodes = [];
      while (currentNodeId && currentNodeId !== END) {
        if (currentNodeId.startsWith("__parallel__:")) {
          const nodeIds = currentNodeId.slice("__parallel__:".length).split(",");
          yield {
            type: "node:done",
            runId: manager.runId,
            nodeId: `parallel[${nodeIds.join(",")}]`,
            durationMs: 0,
            statePatch: {}
          };
          const parallelStart = Date.now();
          const parallelResults = await Promise.all(
            nodeIds.map(
              (nid) => executeNode(nid, this.graph, manager.current, this._makeContext(manager, budget), budget)
            )
          );
          for (let i = 0; i < parallelResults.length; i++) {
            const res = parallelResults[i];
            const nodeId = nodeIds[i];
            if (Object.keys(res.patch).length > 0) manager.set(res.patch);
            if (res.usage) {
              const nd = this.graph.nodes.get(nodeId);
              const model = nd?.def.type === "ai" ? nd.def.model : "unknown";
              tokenBudget.record(nodeId, model, res.usage.inputTokens, res.usage.outputTokens);
            }
            for (const event of res.events) yield event;
            completedParallelNodes.push(nodeId);
            manager.__updateMeta({ stepCount: manager.stepCount + 1 });
            budget.recordStep();
          }
          console.log(`[layerless] Parallel nodes [${nodeIds.join(", ")}] completed in ${Date.now() - parallelStart}ms`);
          lastStoredVersion = yield* this._persist(manager, lastStoredVersion);
          const mergeTarget = this.graph.getMergeTarget(completedParallelNodes);
          currentNodeId = mergeTarget ?? END;
          continue;
        }
        if (budget.exceeded(this.graph.maxStepsPerTick)) {
          yield* this._yield(manager, currentNodeId, budget, lastStoredVersion, options.onYield);
          return;
        }
        if (manager.stepCount >= this.graph.maxTotalSteps) {
          yield* this._yield(manager, currentNodeId, budget, lastStoredVersion, options.onYield);
          return;
        }
        const parallelTargets = this.graph.getParallelTargets(currentNodeId);
        if (parallelTargets) {
          const ctx2 = this._makeContext(manager, budget);
          const result2 = await executeNode(currentNodeId, this.graph, manager.current, ctx2, budget);
          if (Object.keys(result2.patch).length > 0) manager.set(result2.patch);
          if (result2.usage) {
            const nd = this.graph.nodes.get(currentNodeId);
            const model = nd?.def.type === "ai" ? nd.def.model : "unknown";
            tokenBudget.record(currentNodeId, model, result2.usage.inputTokens, result2.usage.outputTokens);
          }
          manager.__updateMeta({ stepCount: manager.stepCount + 1 });
          budget.recordStep();
          for (const event of result2.events) yield event;
          lastStoredVersion = yield* this._persist(manager, lastStoredVersion);
          currentNodeId = `__parallel__:${parallelTargets.join(",")}`;
          continue;
        }
        const ctx = this._makeContext(manager, budget);
        const result = await executeNode(currentNodeId, this.graph, manager.current, ctx, budget);
        if (Object.keys(result.patch).length > 0) manager.set(result.patch);
        if (result.usage) {
          const nd = this.graph.nodes.get(currentNodeId);
          const model = nd?.def.type === "ai" ? nd.def.model : "unknown";
          tokenBudget.record(currentNodeId, model, result.usage.inputTokens, result.usage.outputTokens);
          const exceeded = tokenBudget.checkLimits();
          if (exceeded) {
            const policy = this.graph.budget.onBudgetExceeded ?? "yield";
            console.warn("[layerless] Budget exceeded:", exceeded.message, "Policy:", policy);
            if (policy === "abort") throw new Error("Budget exceeded: " + exceeded.message);
            yield* this._yield(manager, currentNodeId, budget, lastStoredVersion, options.onYield);
            return;
          }
        }
        const stateMessages = manager.current["messages"];
        if (Array.isArray(stateMessages) && contextManager.needsCompression(stateMessages)) {
          const { messages: compressed, removedCount } = await contextManager.compress(
            stateMessages,
            this.graph.llm,
            this.graph.nodes.get(currentNodeId)?.def.type === "ai" ? this.graph.nodes.get(currentNodeId).def.model : void 0
          );
          if (removedCount > 0) {
            manager.set({ messages: compressed });
          }
        }
        manager.__updateMeta({ stepCount: manager.stepCount + 1 });
        budget.recordStep();
        for (const event of result.events) yield event;
        lastStoredVersion = yield* this._persist(manager, lastStoredVersion);
        if (result.interrupted) {
          manager.__updateMeta({ status: "interrupted" });
          lastStoredVersion = yield* this._persist(manager, lastStoredVersion);
          yield {
            type: "interrupt",
            runId: manager.runId,
            nodeId: currentNodeId,
            checkpoint: manager.__snapshot()
          };
          return;
        }
        const nextId = await this.graph.resolveNextNode(currentNodeId, manager.current);
        currentNodeId = nextId ?? END;
      }
      manager.__updateMeta({ status: "done" });
      lastStoredVersion = yield* this._persist(manager, lastStoredVersion);
      if (analyticsManager) {
        await analyticsManager.recordRun({
          runId: manager.runId,
          status: "done",
          startedAt: runStartMs,
          durationMs: Date.now() - runStartMs,
          totalSteps: manager.stepCount,
          totalTicks: manager.tickCount,
          totalTokens: tokenBudget.totalTokens,
          estimatedCostUsd: tokenBudget.estimatedCostUsd,
          ...manager.__snapshot().metadata?.["tenantId"] ? { tenantId: manager.__snapshot().metadata["tenantId"] } : {}
        }).catch(console.warn);
      }
      const doneEvent = {
        type: "done",
        runId: manager.runId,
        checkpoint: manager.__snapshot(),
        durationMs: Date.now() - runStartMs,
        totalSteps: manager.stepCount,
        totalTicks: manager.tickCount,
        budgetSnapshot: tokenBudget.snapshot()
      };
      yield doneEvent;
      await options.onDone?.(doneEvent);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (checkpoint) {
        try {
          await withRetryOnLock(
            this.graph.store,
            checkpoint.runId,
            (current) => bumpVersion(current, {
              status: "error",
              errorMessage: error.message
            })
          );
        } catch {
        }
      }
      const errorEvent = {
        type: "error",
        runId: checkpoint?.runId ?? makeRunId(),
        error,
        checkpoint
      };
      yield errorEvent;
      await options.onError?.(errorEvent);
    }
  }
  // ── invoke() — non-streaming convenience wrapper ───────────────────────────
  /**
   * Run to completion and return the final checkpoint.
   * Does not stream tokens — use stream() if you need those.
   */
  async invoke(options = {}) {
    let last = null;
    for await (const event of this.stream(options)) {
      if (event.type === "done" || event.type === "yield" || event.type === "interrupt") {
        last = event.checkpoint;
      }
      if (event.type === "error") {
        throw event.error;
      }
    }
    if (!last) throw new Error("AgentRunner.invoke: no checkpoint produced");
    return last;
  }
  // ── getSnapshot() ──────────────────────────────────────────────────────────
  async getSnapshot(runId) {
    const cp = await this.graph.store.get(runId);
    if (!cp) throw new RunNotFoundError(runId);
    return cp;
  }
  // ── Private helpers ───────────────────────────────────────────────────────
  async _loadOrCreate(options) {
    if (options.runId) {
      const existing = await this.graph.store.get(options.runId);
      if (!existing) {
        const cp2 = createInitialCheckpoint(this.graph.schema, {
          runId: options.runId,
          ...options.metadata && { metadata: options.metadata },
          ...options.input && { initialState: options.input }
        });
        await this.graph.store.set(cp2.runId, cp2, 0);
        return cp2;
      }
      if (options.input) {
        const inputMessages = options.input["messages"];
        if (Array.isArray(inputMessages) && inputMessages.length > 0) {
          const existingMessages = existing.state["messages"] ?? [];
          const merged = {
            ...existing,
            meta: { ...existing.meta, status: "running" },
            state: {
              ...existing.state,
              messages: [...existingMessages, ...inputMessages]
            }
          };
          await this.graph.store.set(options.runId, merged, existing.meta.version);
          return merged;
        }
        if (existing.meta.status === "done" || existing.meta.status === "error") {
          return this._handleIntentReset(existing, options);
        }
      }
      return existing;
    }
    const cp = createInitialCheckpoint(this.graph.schema, {
      ...options.metadata && { metadata: options.metadata },
      ...options.input && { initialState: options.input }
    });
    await this.graph.store.set(cp.runId, cp, 0);
    return cp;
  }
  _handleIntentReset(existing, options) {
    const policy = this.graph.reliability.intentReset ?? "cancel-and-restart";
    if (policy === "cancel-and-restart") {
      return createInitialCheckpoint(this.graph.schema, {
        metadata: existing.metadata,
        ...options.input && { initialState: options.input }
      });
    }
    if (policy === "ignore") {
      return existing;
    }
    if (policy === "yield-and-merge") {
      const merged = { ...existing.state, ...options.input };
      return bumpVersion(
        { ...existing, state: merged },
        { status: "idle" }
      );
    }
    if (typeof policy === "function") {
      const decision = policy({ runId: existing.runId, newInput: options.input });
      if (decision === "cancel") {
        return createInitialCheckpoint(this.graph.schema, {
          metadata: existing.metadata,
          ...options.input && { initialState: options.input }
        });
      }
      return existing;
    }
    return existing;
  }
  _resolveCurrentNode(cp) {
    if (cp.meta.status === "idle") return null;
    if (cp.meta.status === "yielded") {
      return cp.metadata["__nextNode"] ?? null;
    }
    return null;
  }
  _makeContext(manager, budget) {
    const memStore = this.graph.memoryStore ?? new MemoryMemoryStore();
    const memManager = new MemoryManager(memStore, this.graph.id);
    const metadata = manager.__snapshot().metadata;
    const depth = typeof metadata["__spawnDepth"] === "number" ? metadata["__spawnDepth"] : 0;
    const spawnFn = createSpawnFn(
      this.graph.spawnRegistry,
      this.graph.store,
      this.graph.memoryStore,
      metadata,
      depth,
      5
      // maxDepth — prevent infinite recursion
    );
    return {
      runId: manager.runId,
      tickCount: manager.tickCount,
      stepCount: manager.stepCount,
      signal: budget.signal,
      metadata,
      memory: memManager,
      spawn: spawnFn
    };
  }
  /** Persist the current checkpoint and emit a CheckpointEvent.
   *  Returns the version now stored (for callers to track). */
  async *_persist(manager, lastStoredVersion) {
    const cp = manager.__takeCheckpoint();
    if (!cp) return lastStoredVersion;
    try {
      await this.graph.store.set(
        cp.runId,
        cp,
        lastStoredVersion
      );
    } catch (err) {
      if (err instanceof OptimisticLockError) {
        console.warn(
          `[layerless] Optimistic lock conflict on run "${cp.runId}" \u2014 tick ${manager.tickCount} lost the race. The winning tick will continue.`
        );
        return lastStoredVersion;
      }
      throw err;
    }
    yield {
      type: "checkpoint",
      runId: cp.runId,
      version: cp.meta.version,
      status: cp.meta.status
    };
    return cp.meta.version;
  }
  /** Yield mid-run — save next node into metadata so we can resume. */
  async *_yield(manager, nextNodeId, budget, lastStoredVersion, onYield) {
    budget.abort();
    manager.__updateMeta({ status: "yielded" });
    const snap = manager.__snapshot();
    const cpWithNext = {
      ...snap,
      metadata: { ...snap.metadata, __nextNode: nextNodeId }
    };
    try {
      await this.graph.store.set(
        cpWithNext.runId,
        cpWithNext,
        lastStoredVersion
      );
    } catch {
    }
    const yieldEvent = {
      type: "yield",
      runId: manager.runId,
      checkpoint: cpWithNext,
      budgetUsedPct: budget.usagePercent(),
      nextNode: nextNodeId
    };
    yield yieldEvent;
    await onYield?.(yieldEvent);
  }
};
function createRunner(graph) {
  return new AgentRunner(graph);
}

// src/tenant/index.ts
var TenantManager = class {
  config;
  // In-memory tracking — in production, use Redis/KV for distributed systems
  _activeCounts = /* @__PURE__ */ new Map();
  _dailyCosts = /* @__PURE__ */ new Map();
  constructor(config) {
    this.config = config;
  }
  /**
   * Get the tenant ID for a run.
   */
  getTenantId(ctx) {
    return this.config.isolationKey(ctx);
  }
  /**
   * Get the budget config for a specific tenant/plan.
   * Merges global budget with plan-specific overrides.
   */
  getBudgetForTenant(ctx, globalBudget) {
    const plan = this.config.getPlan?.(ctx);
    if (!plan || !this.config.plans) return globalBudget;
    const planConfig = this.config.plans[plan];
    if (!planConfig) return globalBudget;
    return {
      ...globalBudget,
      ...planConfig.maxCostPerRun !== void 0 && { maxCostPerRun: planConfig.maxCostPerRun },
      ...planConfig.maxTokensPerRun !== void 0 && { maxTokensPerRun: planConfig.maxTokensPerRun },
      ...planConfig.onBudgetExceeded !== void 0 && { onBudgetExceeded: planConfig.onBudgetExceeded }
    };
  }
  /**
   * Check if a tenant can start a new run.
   * Returns an error message if blocked, null if allowed.
   */
  checkConcurrency(tenantId) {
    const max = this.config.maxConcurrentRuns ?? 20;
    const current = this._activeCounts.get(tenantId) ?? 0;
    if (current >= max) {
      return `Tenant "${tenantId}" has reached the concurrent run limit (${max}). Try again later.`;
    }
    return null;
  }
  /**
   * Check daily cost limit for a tenant.
   */
  checkDailyCost(tenantId, estimatedCost) {
    if (!this.config.maxCostPerDay) return null;
    const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const record = this._dailyCosts.get(tenantId);
    const todayCost = (record?.date === today ? record.cost : 0) + estimatedCost;
    if (todayCost > this.config.maxCostPerDay) {
      return `Tenant "${tenantId}" has exceeded the daily cost limit ($${this.config.maxCostPerDay.toFixed(2)}/day).`;
    }
    return null;
  }
  /** Track an active run starting. */
  incrementActive(tenantId) {
    this._activeCounts.set(tenantId, (this._activeCounts.get(tenantId) ?? 0) + 1);
  }
  /** Track a run completing. */
  decrementActive(tenantId) {
    const current = this._activeCounts.get(tenantId) ?? 0;
    this._activeCounts.set(tenantId, Math.max(0, current - 1));
  }
  /** Record cost for daily tracking. */
  recordCost(tenantId, cost) {
    const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const record = this._dailyCosts.get(tenantId);
    this._dailyCosts.set(tenantId, {
      cost: (record?.date === today ? record.cost : 0) + cost,
      date: today
    });
  }
  /** Get current stats for a tenant (useful for dashboards). */
  getStats(tenantId) {
    const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const costRecord = this._dailyCosts.get(tenantId);
    return {
      tenantId,
      activeRuns: this._activeCounts.get(tenantId) ?? 0,
      todayCostUsd: costRecord?.date === today ? costRecord.cost : 0,
      limits: {
        maxConcurrentRuns: this.config.maxConcurrentRuns ?? 20,
        ...this.config.maxCostPerDay !== void 0 && { maxCostPerDay: this.config.maxCostPerDay }
      }
    };
  }
};
var TenantAwareStore = class {
  constructor(inner, tenantId) {
    this.inner = inner;
    this.tenantId = tenantId;
  }
  inner;
  tenantId;
  _ns(runId) {
    const id = String(runId);
    if (id.startsWith(`${this.tenantId}:`)) return runId;
    return `${this.tenantId}:${id}`;
  }
  async get(runId) {
    return this.inner.get(this._ns(runId));
  }
  async set(runId, checkpoint, expectedVersion) {
    return this.inner.set(this._ns(runId), checkpoint, expectedVersion);
  }
  async delete(runId) {
    return this.inner.delete(this._ns(runId));
  }
  async list(options) {
    return this.inner.list({ ...options, tenantId: this.tenantId });
  }
};

// src/platform/index.ts
function detectPlatform() {
  const env = process.env;
  if (env["VERCEL"]) {
    const region = env["VERCEL_REGION"] ?? env["AWS_REGION"];
    if (env["VERCEL_ENV"] === "production" && region) return "vercel-pro";
    return "vercel-serverless";
  }
  if (env["AWS_LAMBDA_FUNCTION_NAME"]) return "aws-lambda";
  if (env["RAILWAY_ENVIRONMENT"] || env["RAILWAY_PROJECT_ID"]) return "railway";
  if (env["RENDER"]) return "render";
  if (env["FLY_APP_NAME"] || env["FLY_REGION"]) return "fly";
  if (typeof globalThis !== "undefined" && "caches" in globalThis && !("process" in globalThis)) return "cloudflare-workers";
  if (env["NODE_ENV"] === "development" || !env["NODE_ENV"]) return "local";
  return "unknown";
}
function platformBudget() {
  const platform = detectPlatform();
  switch (platform) {
    case "vercel-serverless":
      return 25e3;
    case "vercel-pro":
      return 55e3;
    case "aws-lambda": {
      const timeout = parseInt(process.env["AWS_LAMBDA_FUNCTION_TIMEOUT"] ?? "30");
      return Math.max((timeout - 5) * 1e3, 5e3);
    }
    case "railway":
    case "render":
    case "fly":
    case "local":
      return 3e5;
    // 5 minutes — no serverless timeout
    case "cloudflare-workers":
      return 25e3;
    // Workers have a 30s CPU limit
    default:
      return 25e3;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AgentRunner,
  AnalyticsManager,
  AnthropicClient,
  CompiledGraph,
  CompiledNode,
  ContextManager,
  END,
  GeminiClient,
  GraphBuilder,
  KVMemoryStore,
  MemoryAnalyticsStore,
  MemoryManager,
  MemoryMemoryStore,
  MemoryStore,
  MissingConfigError,
  OpenAIClient,
  OptimisticLockError,
  PineconeAdapter,
  RunNotFoundError,
  START,
  SpawnRegistry,
  StateManager,
  StateSchema,
  SupabaseAnalyticsStore,
  SupabaseVectorAdapter,
  TenantAwareStore,
  TenantManager,
  TickBudget,
  TokenBudget,
  VercelKVStore,
  aggregateEvalResults,
  bumpVersion,
  checkContracts,
  createInitialCheckpoint,
  createLlmClient,
  createRunner,
  createSpawnFn,
  dedupeReducer,
  defaultRagFormatter,
  defineGraph,
  defineNode,
  defineState,
  detectPlatform,
  estimateCost,
  estimateTokens,
  executeRagNode,
  getPricing,
  makeRunId,
  mergeReducer,
  messagesReducer,
  platformBudget,
  replaceReducer,
  withRetryOnLock
});
