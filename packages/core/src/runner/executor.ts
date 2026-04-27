// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — NodeExecutor (v0.5 — real LLM calls)
// ─────────────────────────────────────────────────────────────────────────────

import type { StateSchemaDef, UserState } from "../types/index.js";
import type {
  AiNodeDef, AiNodeResult, DeterministicNodeDef,
  InterruptNodeDef, NodeContext, ToolCallResult, ToolDef,
} from "../node/index.js";
import type { CompiledGraph } from "../graph/index.js";
import type { StreamEvent }   from "./events.js";
import type { TickBudget }    from "./tick-budget.js";
import type { LlmMessage }    from "../llm/client.js";
import { checkContracts } from "../contracts/index.js";
import { executeRagNode } from "../rag/index.js";
import type { RagNodeDef } from "../rag/index.js";
import type { NodeContracts } from "../contracts/index.js";

export type NodeExecutionResult<D extends StateSchemaDef> = {
  patch:               Partial<UserState<D>>;
  events:              StreamEvent[];
  interrupted:         boolean;
  usage?:              { inputTokens: number; outputTokens: number };
  contractViolations?: import("../contracts/index.js").ContractViolation[];
};

export async function executeNode<D extends StateSchemaDef>(
  nodeId: string,
  graph:  CompiledGraph<D>,
  state:  Readonly<UserState<D>>,
  ctx:    NodeContext,
  budget: TickBudget,
): Promise<NodeExecutionResult<D>> {
  const node = graph.nodes.get(nodeId);
  if (!node) throw new Error(`executeNode: node "${nodeId}" not found in graph`);

  const startMs = Date.now();
  const events: StreamEvent[] = [];

  if (node.def.type === "deterministic") {
    const def       = node.def as DeterministicNodeDef<D>;
    const contracts = def.contracts as NodeContracts<D> | undefined;

    // PRE-conditions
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

    // POST-conditions
    if (contracts) {
      const postState = { ...state, ...patch };
      const postResult = await checkContracts(nodeId, contracts, postState as UserState<D>, ctx, "post");
      if (!postResult.passed && postResult.action === "throw") {
        throw new Error(`Post-condition violation: ${postResult.violations.map((v) => v.message).join("; ")}`);
      }
    }

    events.push({ type: "node:done", runId: ctx.runId, nodeId, durationMs: Date.now() - startMs, statePatch: patch as Record<string, unknown> });
    return { patch, events, interrupted: false };
  }

  if (node.def.type === "interrupt") {
    const def = node.def as InterruptNodeDef<D>;
    await def.onInterrupt?.(state, ctx);
    events.push({ type: "node:done", runId: ctx.runId, nodeId, durationMs: Date.now() - startMs, statePatch: {} });
    return { patch: {}, events, interrupted: true };
  }

  if (node.def.type === "ai") {
    const def = node.def as AiNodeDef<D>;

    let prepPatch: Partial<UserState<D>> = {};
    if (def.prepare) prepPatch = await def.prepare(state, ctx);
    const workingState = { ...state, ...prepPatch };

    const result = await runToolLoop(def, workingState, ctx, budget, nodeId, events, graph);

    let completePatch: Partial<UserState<D>> = {};
    if (def.onComplete) completePatch = await def.onComplete(result, workingState, ctx);

    const finalPatch = { ...prepPatch, ...completePatch } as Partial<UserState<D>>;
    events.push({ type: "node:done", runId: ctx.runId, nodeId, durationMs: Date.now() - startMs, statePatch: finalPatch as Record<string, unknown> });
    return { patch: finalPatch, events, interrupted: false, usage: result.usage };
  }

  // ── RAG node ──────────────────────────────────────────────────────────────
  if (node.def.type === "rag") {
    const def  = node.def as RagNodeDef<D>;
    const { patch, results, queryUsed } = await executeRagNode(def, state, ctx);

    events.push({
      type:       "node:done",
      runId:      ctx.runId,
      nodeId,
      durationMs: Date.now() - startMs,
      statePatch: patch as Record<string, unknown>,
      // @ts-ignore — extra field for dev server display
      ragResults: results.length,
      ragQuery:   queryUsed,
    });
    return { patch, events, interrupted: false };
  }

  throw new Error(`executeNode: unknown node type "${(node.def as { type: string }).type}"`);
}

async function runToolLoop<D extends StateSchemaDef>(
  def:    AiNodeDef<D>,
  state:  Readonly<UserState<D>>,
  ctx:    NodeContext,
  budget: TickBudget,
  nodeId: string,
  events: StreamEvent[],
  graph:  CompiledGraph<D>,
): Promise<AiNodeResult> {
  const maxSteps    = def.maxStepsPerTick ?? graph.maxStepsPerTick;
  const llm         = graph.llm;
  const toolResults: ToolCallResult[] = [];
  let   stepsUsed   = 0;
  let   totalInput  = 0;
  let   totalOutput = 0;
  let   finalText: string | null = null;
  let   yielded     = false;

  const stateMessages = (state as Record<string, unknown>)["messages"];
  const workingMessages: LlmMessage[] = Array.isArray(stateMessages)
    ? [...(stateMessages as LlmMessage[])]
    : [];

  const system = typeof def.system === "function" ? def.system(state) : def.system;

  if (!llm) {
    events.push({ type: "token", runId: ctx.runId, nodeId, delta: "[no LLM client configured]" });
    return {
      text:        "[no LLM client configured — set graph.llm = new AnthropicClient()]",
      toolResults: [],
      stepsUsed:   0,
      yielded:     false,
      usage:       { inputTokens: 0, outputTokens: 0 },
    };
  }

  while (stepsUsed < maxSteps) {
    if (budget.exceeded(maxSteps)) { yielded = true; break; }

    const response = await llm.call({
      model:    def.model,
      system,
      messages: workingMessages,
      ...(def.tools && def.tools.length > 0 && { tools: def.tools }),
      onToken:  (delta) => { events.push({ type: "token", runId: ctx.runId, nodeId, delta }); },
      signal:   ctx.signal,
    });

    stepsUsed++;
    totalInput  += response.usage.inputTokens;
    totalOutput += response.usage.outputTokens;
    if (response.text) finalText = response.text;

    workingMessages.push({ role: "assistant", content: buildAssistantContent(response) });

    if (response.stopReason === "end_turn" || response.toolCalls.length === 0) break;

    const toolResultBlocks: Array<{ type: "tool_result"; tool_use_id: string; content: string }> = [];
    for (const call of response.toolCalls) {
      const tool     = (def.tools ?? []).find((t) => t.name === call.name);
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
        toolName:   call.name,
        input:      call.input,
        output,
        durationMs: Date.now() - toolStart,
        ...(error !== undefined && { error }),
      });
      toolResultBlocks.push({ type: "tool_result", tool_use_id: call.id, content: error ? `Error: ${error}` : JSON.stringify(output) });
    }
    workingMessages.push({ role: "user", content: toolResultBlocks });
  }

  if (stepsUsed >= maxSteps) yielded = true;
  return { text: finalText, toolResults, stepsUsed, yielded, usage: { inputTokens: totalInput, outputTokens: totalOutput } };
}

async function executeToolWithRetry(
  tool:   ToolDef,
  input:  unknown,
  ctx:    NodeContext,
  retry?: { attempts: number; backoffMs?: number },
): Promise<{ output: unknown; error?: string }> {
  const attempts  = retry?.attempts ?? 1;
  const backoffMs = retry?.backoffMs ?? 500;
  for (let i = 0; i < attempts; i++) {
    try { return { output: await tool.handler(input, ctx) }; }
    catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (i === attempts - 1) return { output: null, error: msg };
      await new Promise((r) => setTimeout(r, backoffMs * (i + 1)));
    }
  }
  return { output: null, error: "max retries exceeded" };
}

function buildAssistantContent(
  response: { text: string | null; toolCalls: Array<{ id: string; name: string; input: unknown }> },
): string | import("../llm/client.js").LlmContentBlock[] {
  const blocks: import("../llm/client.js").LlmContentBlock[] = [];
  if (response.text) blocks.push({ type: "text", text: response.text });
  for (const call of response.toolCalls) {
    blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
  }
  if (blocks.length === 1 && blocks[0]?.type === "text") return blocks[0].text;
  return blocks;
}
