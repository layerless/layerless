// @layerless/core — public API

// ── Types ─────────────────────────────────────────────────────────────────────
export type { RunId, RunStatus, AgentCheckpoint, AgentStore, AnyField, AnyValueField, InternalField, ValueField, StateSchemaDef, UserState, InferState, Reducer } from "./types/index.js";
export { StateSchema, makeRunId, bumpVersion, OptimisticLockError, RunNotFoundError, MissingConfigError } from "./types/index.js";

// ── State ─────────────────────────────────────────────────────────────────────
export { defineState, StateManager, createInitialCheckpoint, messagesReducer, dedupeReducer, replaceReducer, mergeReducer } from "./state/index.js";

// ── Store ─────────────────────────────────────────────────────────────────────
export { MemoryStore, withRetryOnLock } from "./store/index.js";
export { VercelKVStore } from "./store/vercel-kv.js";
export type { VercelKVStoreOptions } from "./store/vercel-kv.js";

// ── Node ──────────────────────────────────────────────────────────────────────
export type { NodeContext, NodeDef, DeterministicNodeDef, AiNodeDef, InterruptNodeDef, AiNodeResult, ToolCallResult, ToolDef, SupportedModel } from "./node/index.js";
export { CompiledNode, defineNode } from "./node/index.js";

// ── Graph ─────────────────────────────────────────────────────────────────────
export type { NodeId, Edge, DirectEdge, ConditionalEdge, ParallelEdge, MergeEdge, GraphConfig, ReliabilityConfig, BudgetConfig, IntentResetPolicy, ContextPressurePolicy } from "./graph/index.js";
export { CompiledGraph, GraphBuilder, defineGraph, START, END } from "./graph/index.js";

// ── LLM — all three providers + auto-detect factory ──────────────────────────
export type { LlmClient, LlmMessage, LlmCallOptions, LlmResponse, LlmContentBlock } from "./llm/client.js";
export { AnthropicClient } from "./llm/client.js";
export { GeminiClient }    from "./llm/gemini.js";
export type { GeminiClientOptions } from "./llm/gemini.js";
export { OpenAIClient }    from "./llm/openai.js";
export type { OpenAIClientOptions } from "./llm/openai.js";
export { createLlmClient } from "./llm/index.js";
export type { CreateLlmClientOptions, Provider } from "./llm/index.js";

// ── Runner ────────────────────────────────────────────────────────────────────
export type { StreamOptions } from "./runner/index.js";
export type { StreamEvent, TokenEvent, NodeDoneEvent, NodeSkippedEvent, YieldEvent, InterruptEvent, DoneEvent, ErrorEvent, CheckpointEvent } from "./runner/events.js";
export { AgentRunner, createRunner } from "./runner/index.js";
export { TickBudget } from "./runner/tick-budget.js";

// ── Context ───────────────────────────────────────────────────────────────────
export { TokenBudget, estimateCost, getPricing, ContextManager, estimateTokens } from "./context/index.js";
export type { NodeUsage, BudgetSnapshot, BudgetExceededReason, ContextConfig } from "./context/index.js";

// ── Memory ────────────────────────────────────────────────────────────────────
export { MemoryMemoryStore, KVMemoryStore, MemoryManager } from "./memory/index.js";
export type { AgentMemoryStore, MemoryEntry, MemoryScope, KVMemoryStoreOptions, RememberOptions, RecallOptions } from "./memory/index.js";

// ── Spawn ─────────────────────────────────────────────────────────────────────
export { SpawnRegistry, createSpawnFn } from "./spawn/index.js";
export type { SpawnOptions, SpawnResult, SpawnFn } from "./spawn/index.js";

// ── Tenant ────────────────────────────────────────────────────────────────────
export { TenantManager, TenantAwareStore } from "./tenant/index.js";
export type { TenantConfig, TenantPlan, TenantStats } from "./tenant/index.js";

// ── Contracts ─────────────────────────────────────────────────────────────────
export { checkContracts, aggregateEvalResults } from "./contracts/index.js";
export type { NodeContracts, ContractClause, ContractViolation, ContractResult, ContractViolationPolicy, EvalReport } from "./contracts/index.js";

// ── Analytics ─────────────────────────────────────────────────────────────────
export { MemoryAnalyticsStore, SupabaseAnalyticsStore, AnalyticsManager } from "./analytics/index.js";
export type { AnalyticsStore, RunRecord, NodeRecord, QueryOptions, AnalyticsSummary, NodeStats, CostBreakdown } from "./analytics/index.js";

// ── RAG ───────────────────────────────────────────────────────────────────────
export { SupabaseVectorAdapter, PineconeAdapter, executeRagNode, defaultRagFormatter } from "./rag/index.js";
export type { VectorStore, VectorSearchResult, RagNodeDef } from "./rag/index.js";

// ── Platform helpers ──────────────────────────────────────────────────────────
export { platformBudget, detectPlatform } from "./platform/index.js";
export type { Platform } from "./platform/index.js";
