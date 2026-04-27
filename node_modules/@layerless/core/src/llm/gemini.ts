// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — GeminiClient
//
// Google Gemini implementation of LlmClient.
// Uses the Gemini REST API directly — no SDK dep, works in Edge + serverless.
//
// Supported models:
//   gemini-2.0-flash          ← fast, cheap, recommended default
//   gemini-2.0-flash-thinking ← reasoning model
//   gemini-1.5-pro            ← large context
//   gemini-1.5-flash          ← fast
//
// @example
//   const llm = new GeminiClient()  // reads GEMINI_API_KEY from env
//   const llm = new GeminiClient({ apiKey: 'AIza...' })
// ─────────────────────────────────────────────────────────────────────────────

import type {
  LlmClient,
  LlmCallOptions,
  LlmResponse,
} from "./client.js";

export interface GeminiClientOptions {
  apiKey?:     string;   // defaults to process.env.GEMINI_API_KEY
  baseURL?:    string;
  maxRetries?: number;
}

export class GeminiClient implements LlmClient {
  private readonly apiKey:     string;
  private readonly baseURL:    string;
  private readonly maxRetries: number;

  constructor(opts: GeminiClientOptions = {}) {
    const key = opts.apiKey
      ?? process.env["GEMINI_API_KEY"]
      ?? process.env["GOOGLE_API_KEY"];

    if (!key) {
      throw new Error(
        "GeminiClient: no API key found. " +
        "Pass apiKey or set GEMINI_API_KEY environment variable.",
      );
    }
    this.apiKey     = key;
    this.baseURL    = opts.baseURL    ?? "https://generativelanguage.googleapis.com";
    this.maxRetries = opts.maxRetries ?? 2;
  }

  async call(options: LlmCallOptions): Promise<LlmResponse> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        if (options.onToken) {
          return await this._streamCall(options);
        }
        return await this._blockingCall(options);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const status = (err as { status?: number }).status;
        if (status && status >= 400 && status < 500 && status !== 429) break;
        if (attempt < this.maxRetries) await sleep(500 * 2 ** attempt);
      }
    }

    throw lastError ?? new Error("GeminiClient: unknown error");
  }

  // ── Blocking call ──────────────────────────────────────────────────────────

  private async _blockingCall(options: LlmCallOptions): Promise<LlmResponse> {
    const body = this._buildRequestBody(options);
    const url  = this._buildUrl(options.model, false);

    const res = await fetch(url, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(body),
      signal:  options.signal ?? null,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as Record<string, unknown>;
      const msg = (err["error"] as Record<string, unknown>)?.["message"] as string
        ?? `HTTP ${res.status}`;
      const error = new Error(`Gemini API error: ${msg}`) as Error & { status: number };
      error.status = res.status;
      throw error;
    }

    const data = await res.json() as GeminiResponse;
    return this._parseResponse(data);
  }

  // ── Streaming call ─────────────────────────────────────────────────────────

  private async _streamCall(options: LlmCallOptions): Promise<LlmResponse> {
    const body = this._buildRequestBody(options);
    const url  = this._buildUrl(options.model, true);

    const res = await fetch(url, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(body),
      signal:  options.signal ?? null,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as Record<string, unknown>;
      const msg = (err["error"] as Record<string, unknown>)?.["message"] as string
        ?? `HTTP ${res.status}`;
      const error = new Error(`Gemini API error: ${msg}`) as Error & { status: number };
      error.status = res.status;
      throw error;
    }

    const reader  = res.body!.getReader();
    const decoder = new TextDecoder();
    let   buffer  = "";
    let   fullText = "";
    const toolCalls: LlmResponse["toolCalls"] = [];
    let   inputTokens  = 0;
    let   outputTokens = 0;
    let   stopReason: LlmResponse["stopReason"] = "end_turn";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Gemini streams newline-delimited JSON objects wrapped in array syntax
      // Each chunk looks like: data: {...}\r\n
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "[" || trimmed === "]" || trimmed === ",") continue;

        let jsonStr = trimmed;
        if (jsonStr.startsWith("data: ")) jsonStr = jsonStr.slice(6);

        let chunk: GeminiResponse;
        try { chunk = JSON.parse(jsonStr); } catch { continue; }

        const parsed = this._parseResponse(chunk);
        if (parsed.text) {
          options.onToken?.(parsed.text);
          fullText += parsed.text;
        }
        toolCalls.push(...parsed.toolCalls);
        inputTokens  = parsed.usage.inputTokens  || inputTokens;
        outputTokens = parsed.usage.outputTokens || outputTokens;
        stopReason   = parsed.stopReason;
      }
    }

    return {
      text:       fullText || null,
      stopReason,
      toolCalls,
      usage: { inputTokens, outputTokens },
    };
  }

  // ── Request body builder ───────────────────────────────────────────────────

  private _buildRequestBody(options: LlmCallOptions): GeminiRequestBody {
    // Convert messages to Gemini's "contents" format
    const contents: GeminiContent[] = [];

    // System instruction goes separately in Gemini
    // We prepend it as a user message if needed, but prefer systemInstruction
    for (const msg of options.messages) {
      const role = msg.role === "assistant" ? "model" : "user";

      if (typeof msg.content === "string") {
        contents.push({ role, parts: [{ text: msg.content }] });
      } else {
        // Handle content blocks
        const parts: GeminiPart[] = [];
        for (const block of msg.content) {
          if (block.type === "text") {
            parts.push({ text: block.text });
          } else if (block.type === "tool_use") {
            parts.push({
              functionCall: {
                name: block.name,
                args: block.input as Record<string, unknown>,
              },
            });
          } else if (block.type === "tool_result") {
            parts.push({
              functionResponse: {
                name:     "tool",   // Gemini needs the original fn name
                response: { content: block.content },
              },
            });
          }
        }
        if (parts.length > 0) contents.push({ role, parts });
      }
    }

    const body: GeminiRequestBody = {
      contents,
      systemInstruction: {
        parts: [{ text: options.system }],
      },
      generationConfig: {
        maxOutputTokens: options.maxTokens ?? 4096,
      },
    };

    // Add tools if provided
    if (options.tools && options.tools.length > 0) {
      body.tools = [{
        functionDeclarations: options.tools.map((t) => ({
          name:        t.name,
          description: t.description,
          parameters:  t.inputSchema,
        })),
      }];
    }

    return body;
  }

  private _buildUrl(model: string, stream: boolean): string {
    if (stream) {
      return `${this.baseURL}/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${this.apiKey}`;
    }
    return `${this.baseURL}/v1beta/models/${model}:generateContent?key=${this.apiKey}`;
  }

  // ── Response parser ────────────────────────────────────────────────────────

  private _parseResponse(data: GeminiResponse): LlmResponse {
    const candidate = data.candidates?.[0];
    if (!candidate) {
      return {
        text:        null,
        stopReason:  "end_turn",
        toolCalls:   [],
        usage:       { inputTokens: 0, outputTokens: 0 },
      };
    }

    let text = "";
    const toolCalls: LlmResponse["toolCalls"] = [];

    for (const part of candidate.content?.parts ?? []) {
      if (part.text)         text += part.text;
      if (part.functionCall) {
        toolCalls.push({
          id:    `call_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name:  part.functionCall.name,
          input: part.functionCall.args ?? {},
        });
      }
    }

    // Map Gemini finish reason → our stop reason
    const finishReason = candidate.finishReason ?? "STOP";
    const stopReason: LlmResponse["stopReason"] =
      finishReason === "STOP"         ? "end_turn"   :
      finishReason === "MAX_TOKENS"   ? "max_tokens" :
      toolCalls.length > 0            ? "tool_use"   :
      "end_turn";

    const usage = data.usageMetadata ?? {};
    return {
      text:       text || null,
      stopReason,
      toolCalls,
      usage: {
        inputTokens:  usage.promptTokenCount      ?? 0,
        outputTokens: usage.candidatesTokenCount  ?? 0,
      },
    };
  }
}

// ── Gemini API types (minimal) ────────────────────────────────────────────────

interface GeminiPart {
  text?:             string;
  functionCall?:     { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiContent {
  role:  string;
  parts: GeminiPart[];
}

interface GeminiRequestBody {
  contents:           GeminiContent[];
  systemInstruction?: { parts: GeminiPart[] };
  generationConfig?:  { maxOutputTokens?: number };
  tools?:             Array<{
    functionDeclarations: Array<{
      name:        string;
      description: string;
      parameters:  unknown;
    }>;
  }>;
}

interface GeminiResponse {
  candidates?: Array<{
    content?:      { parts: GeminiPart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?:     number;
    candidatesTokenCount?: number;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
