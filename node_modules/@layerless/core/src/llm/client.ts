// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — LLM client
//
// Model-agnostic interface so the executor never knows which provider it's
// talking to. Ships with:
//   - AnthropicClient  (claude-* models)
//   - OpenAIClient     (gpt-* models)       [stub — v0.6]
//
// The client is passed into the graph config and flows down to every ai node.
// ─────────────────────────────────────────────────────────────────────────────

import type { ToolDef, NodeContext } from "../node/index.js";
import type { AiNodeResult, ToolCallResult } from "../node/index.js";

// ── Message types ─────────────────────────────────────────────────────────────

export interface LlmMessage {
  role:    "user" | "assistant";
  content: string | LlmContentBlock[];
}

export type LlmContentBlock =
  | { type: "text";       text: string }
  | { type: "tool_use";   id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string };

// ── LLM client interface ──────────────────────────────────────────────────────

export interface LlmCallOptions {
  model:         string;
  system:        string;
  messages:      LlmMessage[];
  tools?:        ToolDef[];
  maxTokens?:    number;
  /** Called for each streamed text delta */
  onToken?:      (delta: string) => void;
  /** AbortSignal — fires when tick budget is about to expire */
  signal?:       AbortSignal;
}

export interface LlmResponse {
  text:        string | null;
  stopReason:  "end_turn" | "tool_use" | "max_tokens" | "stop_sequence";
  toolCalls:   Array<{ id: string; name: string; input: unknown }>;
  usage:       { inputTokens: number; outputTokens: number };
}

export interface LlmClient {
  call(options: LlmCallOptions): Promise<LlmResponse>;
}

// ── Anthropic client ──────────────────────────────────────────────────────────

export interface AnthropicClientOptions {
  apiKey?:    string;   // defaults to process.env.ANTHROPIC_API_KEY
  baseURL?:   string;
  maxRetries?: number;
}

/**
 * Anthropic client for claude-* models.
 * Uses the raw fetch API — no SDK dependency, works in Edge + serverless.
 *
 * @example
 * const llm = new AnthropicClient()  // reads ANTHROPIC_API_KEY from env
 *
 * const graph = defineGraph({ ..., llm })
 */
export class AnthropicClient implements LlmClient {
  private readonly apiKey:     string;
  private readonly baseURL:    string;
  private readonly maxRetries: number;

  constructor(opts: AnthropicClientOptions = {}) {
    const key = opts.apiKey ?? process.env["ANTHROPIC_API_KEY"];
    if (!key) {
      throw new Error(
        "AnthropicClient: no API key found. " +
        "Pass apiKey or set ANTHROPIC_API_KEY environment variable.",
      );
    }
    this.apiKey     = key;
    this.baseURL    = opts.baseURL    ?? "https://api.anthropic.com";
    this.maxRetries = opts.maxRetries ?? 2;
  }

  async call(options: LlmCallOptions): Promise<LlmResponse> {
    const tools = options.tools?.map(toolToAnthropic) ?? [];

    const body = {
      model:      options.model,
      max_tokens: options.maxTokens ?? 4096,
      system:     options.system,
      messages:   options.messages.map(messageToAnthropic),
      ...(tools.length > 0 && { tools }),
      stream:     !!options.onToken,
    };

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        if (options.onToken) {
          return await this._streamCall(body, options.onToken, options.signal);
        }
        return await this._blockingCall(body, options.signal);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        // Retry on 529 (overloaded) and 500 — not on 4xx
        const status = (err as { status?: number }).status;
        if (status && status >= 400 && status < 500 && status !== 429) break;
        if (attempt < this.maxRetries) {
          await sleep(500 * 2 ** attempt); // 500ms, 1000ms
        }
      }
    }

    throw lastError ?? new Error("AnthropicClient: unknown error");
  }

  // ── Streaming call ─────────────────────────────────────────────────────────

  private async _streamCall(
    body:    Record<string, unknown>,
    onToken: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse> {
    const res = await this._fetch(body, signal);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    let text        = "";
    let stopReason: LlmResponse["stopReason"] = "end_turn";
    let inputTokens  = 0;
    let outputTokens = 0;
    const toolCalls: LlmResponse["toolCalls"] = [];
    let currentToolCall: { id: string; name: string; inputJson: string } | null = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") continue;

        let evt: Record<string, unknown>;
        try { evt = JSON.parse(data); } catch { continue; }

        const type = evt["type"] as string;

        if (type === "message_start") {
          const usage = (evt["message"] as Record<string, unknown>)?.["usage"] as Record<string, number> | undefined;
          inputTokens = usage?.["input_tokens"] ?? 0;
        }
        if (type === "content_block_start") {
          const block = evt["content_block"] as Record<string, unknown>;
          if (block?.["type"] === "tool_use") {
            currentToolCall = {
              id:        block["id"] as string,
              name:      block["name"] as string,
              inputJson: "",
            };
          }
        }
        if (type === "content_block_delta") {
          const delta = evt["delta"] as Record<string, unknown>;
          if (delta?.["type"] === "text_delta") {
            const t = (delta["text"] as string) ?? "";
            text += t;
            onToken(t);
          }
          if (delta?.["type"] === "input_json_delta" && currentToolCall) {
            currentToolCall.inputJson += (delta["partial_json"] as string) ?? "";
          }
        }
        if (type === "content_block_stop" && currentToolCall) {
          let input: unknown = {};
          try { input = JSON.parse(currentToolCall.inputJson); } catch {}
          toolCalls.push({ id: currentToolCall.id, name: currentToolCall.name, input });
          currentToolCall = null;
        }
        if (type === "message_delta") {
          const delta = evt["delta"] as Record<string, unknown>;
          stopReason = (delta?.["stop_reason"] as LlmResponse["stopReason"]) ?? "end_turn";
          const usage = evt["usage"] as Record<string, number> | undefined;
          outputTokens = usage?.["output_tokens"] ?? 0;
        }
      }
    }

    return {
      text:       text || null,
      stopReason,
      toolCalls,
      usage: { inputTokens, outputTokens },
    };
  }

  // ── Blocking call ──────────────────────────────────────────────────────────

  private async _blockingCall(
    body:    Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<LlmResponse> {
    const res  = await this._fetch(body, signal);
    const data = await res.json() as Record<string, unknown>;

    const content = (data["content"] as unknown[]) ?? [];
    let text = "";
    const toolCalls: LlmResponse["toolCalls"] = [];

    for (const block of content) {
      const b = block as Record<string, unknown>;
      if (b["type"] === "text")     text += b["text"] as string;
      if (b["type"] === "tool_use") {
        toolCalls.push({ id: b["id"] as string, name: b["name"] as string, input: b["input"] });
      }
    }

    const usage = (data["usage"] as Record<string, number>) ?? {};
    return {
      text:       text || null,
      stopReason: (data["stop_reason"] as LlmResponse["stopReason"]) ?? "end_turn",
      toolCalls,
      usage: {
        inputTokens:  usage["input_tokens"]  ?? 0,
        outputTokens: usage["output_tokens"] ?? 0,
      },
    };
  }

  private async _fetch(
    body:    Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const res = await fetch(`${this.baseURL}/v1/messages`, {
      method:  "POST",
      headers: {
        "Content-Type":      "application/json",
        "x-api-key":         this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body:   JSON.stringify(body),
      signal: signal ?? null,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as Record<string, unknown>;
      const msg = (err["error"] as Record<string, unknown>)?.["message"] as string
        ?? `HTTP ${res.status}`;
      const error = new Error(`Anthropic API error: ${msg}`) as Error & { status: number };
      error.status = res.status;
      throw error;
    }

    return res;
  }
}

// ── Converters ────────────────────────────────────────────────────────────────

function toolToAnthropic(tool: ToolDef): Record<string, unknown> {
  return {
    name:         tool.name,
    description:  tool.description,
    input_schema: tool.inputSchema,
  };
}

function messageToAnthropic(msg: LlmMessage): Record<string, unknown> {
  if (typeof msg.content === "string") {
    return { role: msg.role, content: msg.content };
  }
  return {
    role:    msg.role,
    content: msg.content.map(blockToAnthropic),
  };
}

function blockToAnthropic(block: LlmContentBlock): Record<string, unknown> {
  if (block.type === "text")        return { type: "text", text: block.text };
  if (block.type === "tool_use")    return { type: "tool_use", id: block.id, name: block.name, input: block.input };
  if (block.type === "tool_result") return { type: "tool_result", tool_use_id: block.tool_use_id, content: block.content };
  return block;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Re-export ─────────────────────────────────────────────────────────────────
export type { AiNodeResult, ToolCallResult };
