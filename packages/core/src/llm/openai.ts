// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — OpenAIClient
//
// OpenAI implementation of LlmClient.
// Works with gpt-4o, gpt-4o-mini, o1, o3-mini, and any OpenAI-compatible API.
//
// @example
//   const llm = new OpenAIClient()                    // reads OPENAI_API_KEY
//   const llm = new OpenAIClient({ apiKey: 'sk-...' })
//   // OpenAI-compatible (Groq, Together, etc.)
//   const llm = new OpenAIClient({ baseURL: 'https://api.groq.com/openai' })
// ─────────────────────────────────────────────────────────────────────────────

import type {
  LlmClient,
  LlmCallOptions,
  LlmResponse,
} from "./client.js";

export interface OpenAIClientOptions {
  apiKey?:     string;   // defaults to process.env.OPENAI_API_KEY
  baseURL?:    string;   // defaults to https://api.openai.com/v1
  maxRetries?: number;
  /** Organisation ID — optional */
  orgId?:      string;
}

export class OpenAIClient implements LlmClient {
  private readonly apiKey:     string;
  private readonly baseURL:    string;
  private readonly maxRetries: number;
  private readonly orgId:      string | undefined;

  constructor(opts: OpenAIClientOptions = {}) {
    const key = opts.apiKey ?? process.env["OPENAI_API_KEY"];
    if (!key) {
      throw new Error(
        "OpenAIClient: no API key found. " +
        "Pass apiKey or set OPENAI_API_KEY environment variable.",
      );
    }
    this.apiKey     = key;
    this.baseURL    = opts.baseURL    ?? "https://api.openai.com/v1";
    this.maxRetries = opts.maxRetries ?? 2;
    this.orgId      = opts.orgId;
  }

  async call(options: LlmCallOptions): Promise<LlmResponse> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        if (options.onToken) return await this._streamCall(options);
        return await this._blockingCall(options);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const status = (err as { status?: number }).status;
        if (status && status >= 400 && status < 500 && status !== 429) break;
        if (attempt < this.maxRetries) await sleep(500 * 2 ** attempt);
      }
    }

    throw lastError ?? new Error("OpenAIClient: unknown error");
  }

  // ── Blocking call ──────────────────────────────────────────────────────────

  private async _blockingCall(options: LlmCallOptions): Promise<LlmResponse> {
    const body = this._buildBody(options, false);
    const res  = await this._fetch("/chat/completions", body, options.signal);
    const data = await res.json() as OpenAIResponse;
    return this._parseResponse(data);
  }

  // ── Streaming call ─────────────────────────────────────────────────────────

  private async _streamCall(options: LlmCallOptions): Promise<LlmResponse> {
    const body = this._buildBody(options, true);
    const res  = await this._fetch("/chat/completions", body, options.signal);

    const reader  = res.body!.getReader();
    const decoder = new TextDecoder();
    let   buffer  = "";
    let   fullText = "";
    const toolCallAccumulator = new Map<number, { id: string; name: string; args: string }>();
    let   inputTokens  = 0;
    let   outputTokens = 0;
    let   stopReason: LlmResponse["stopReason"] = "end_turn";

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

        let chunk: OpenAIStreamChunk;
        try { chunk = JSON.parse(data); } catch { continue; }

        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;

        if (delta.content) {
          fullText += delta.content;
          options.onToken?.(delta.content);
        }

        // Accumulate tool call fragments
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCallAccumulator.has(idx)) {
              toolCallAccumulator.set(idx, { id: tc.id ?? "", name: tc.function?.name ?? "", args: "" });
            }
            const acc = toolCallAccumulator.get(idx)!;
            if (tc.id)                  acc.id    = tc.id;
            if (tc.function?.name)      acc.name  = tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
          }
        }

        const finishReason = chunk.choices?.[0]?.finish_reason;
        if (finishReason) {
          stopReason =
            finishReason === "stop"       ? "end_turn"  :
            finishReason === "tool_calls" ? "tool_use"  :
            finishReason === "length"     ? "max_tokens":
            "end_turn";
        }

        if (chunk.usage) {
          inputTokens  = chunk.usage.prompt_tokens     ?? 0;
          outputTokens = chunk.usage.completion_tokens ?? 0;
        }
      }
    }

    // Finalise tool calls
    const toolCalls: LlmResponse["toolCalls"] = [];
    for (const [, acc] of toolCallAccumulator) {
      let input: unknown = {};
      try { input = JSON.parse(acc.args); } catch {}
      toolCalls.push({ id: acc.id, name: acc.name, input });
    }

    return {
      text:       fullText || null,
      stopReason,
      toolCalls,
      usage: { inputTokens, outputTokens },
    };
  }

  // ── Request body ───────────────────────────────────────────────────────────

  private _buildBody(
    options: LlmCallOptions,
    stream:  boolean,
  ): Record<string, unknown> {
    // Convert Layerless messages → OpenAI format
    const systemMsg = { role: "system", content: options.system };
    const msgs: unknown[] = [systemMsg];

    for (const msg of options.messages) {
      if (typeof msg.content === "string") {
        msgs.push({ role: msg.role, content: msg.content });
        continue;
      }
      // Multi-part content blocks
      const parts: unknown[] = [];
      for (const block of msg.content) {
        if (block.type === "text") {
          parts.push({ type: "text", text: block.text });
        } else if (block.type === "tool_use") {
          // Assistant turn with tool call
          msgs.push({
            role:       "assistant",
            tool_calls: [{
              id:       block.id,
              type:     "function",
              function: { name: block.name, arguments: JSON.stringify(block.input) },
            }],
          });
          parts.length = 0; // clear — we already pushed
          break;
        } else if (block.type === "tool_result") {
          msgs.push({
            role:         "tool",
            tool_call_id: block.tool_use_id,
            content:      block.content,
          });
          parts.length = 0;
          break;
        }
      }
      if (parts.length > 0) {
        msgs.push({ role: msg.role, content: parts });
      }
    }

    const body: Record<string, unknown> = {
      model:      options.model,
      messages:   msgs,
      max_tokens: options.maxTokens ?? 4096,
      stream,
    };

    if (stream) {
      body["stream_options"] = { include_usage: true };
    }

    if (options.tools && options.tools.length > 0) {
      body["tools"] = options.tools.map((t) => ({
        type:     "function",
        function: {
          name:        t.name,
          description: t.description,
          parameters:  t.inputSchema,
        },
      }));
    }

    return body;
  }

  // ── Response parser ────────────────────────────────────────────────────────

  private _parseResponse(data: OpenAIResponse): LlmResponse {
    const choice  = data.choices?.[0];
    const message = choice?.message;
    const text    = message?.content ?? null;

    const toolCalls: LlmResponse["toolCalls"] = (message?.tool_calls ?? []).map((tc) => {
      let input: unknown = {};
      try { input = JSON.parse(tc.function.arguments); } catch {}
      return { id: tc.id, name: tc.function.name, input };
    });

    const finishReason = choice?.finish_reason ?? "stop";
    const stopReason: LlmResponse["stopReason"] =
      finishReason === "stop"       ? "end_turn"  :
      finishReason === "tool_calls" ? "tool_use"  :
      finishReason === "length"     ? "max_tokens":
      "end_turn";

    return {
      text,
      stopReason,
      toolCalls,
      usage: {
        inputTokens:  data.usage?.prompt_tokens     ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      },
    };
  }

  // ── Fetch ──────────────────────────────────────────────────────────────────

  private async _fetch(
    path:    string,
    body:    Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type":  "application/json",
      "Authorization": `Bearer ${this.apiKey}`,
    };
    if (this.orgId) headers["OpenAI-Organization"] = this.orgId;

    const res = await fetch(`${this.baseURL}${path}`, {
      method:  "POST",
      headers,
      body:    JSON.stringify(body),
      signal:  signal ?? null,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as Record<string, unknown>;
      const msg = (err["error"] as Record<string, unknown>)?.["message"] as string
        ?? `HTTP ${res.status}`;
      const error = new Error(`OpenAI API error: ${msg}`) as Error & { status: number };
      error.status = res.status;
      throw error;
    }

    return res;
  }
}

// ── OpenAI API types (minimal) ────────────────────────────────────────────────

interface OpenAIResponse {
  choices?: Array<{
    message?: {
      content?:    string | null;
      tool_calls?: Array<{
        id:       string;
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?:     number;
    completion_tokens?: number;
  };
}

interface OpenAIStreamChunk {
  choices?: Array<{
    delta?: {
      content?:    string;
      tool_calls?: Array<{
        index?:    number;
        id?:       string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?:     number;
    completion_tokens?: number;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
