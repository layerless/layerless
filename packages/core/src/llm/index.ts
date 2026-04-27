// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — createLlmClient
//
// Smart factory that picks the right provider automatically.
//
// Auto-detection by model name:
//   claude-*        → AnthropicClient (needs ANTHROPIC_API_KEY)
//   gemini-*        → GeminiClient    (needs GEMINI_API_KEY)
//   gpt-* / o1 / o3 → OpenAIClient   (needs OPENAI_API_KEY)
//
// Or pass provider explicitly:
//   createLlmClient({ provider: 'anthropic' })
//   createLlmClient({ provider: 'gemini' })
//   createLlmClient({ provider: 'openai' })
//
// @example — auto from model name
//   const llm = createLlmClient({ model: 'gemini-2.0-flash' })
//
// @example — explicit provider
//   const llm = createLlmClient({ provider: 'openai', apiKey: 'sk-...' })
//
// @example — use in graph
//   const graph = defineGraph({ id: 'agent', state, llm: createLlmClient() })
// ─────────────────────────────────────────────────────────────────────────────

import { AnthropicClient, type AnthropicClientOptions } from "./client.js";
import { GeminiClient,   type GeminiClientOptions }    from "./gemini.js";
import { OpenAIClient,   type OpenAIClientOptions }    from "./openai.js";
import type { LlmClient }                               from "./client.js";

export type Provider = "anthropic" | "gemini" | "openai";

export interface CreateLlmClientOptions {
  /**
   * Explicitly set the provider.
   * If omitted, provider is inferred from `model` or from which API key
   * is present in environment variables.
   */
  provider?: Provider;

  /**
   * Model name — used to auto-detect the provider when `provider` is omitted.
   * e.g. "gemini-2.0-flash", "claude-sonnet-4-20250514", "gpt-4o"
   */
  model?: string;

  /** API key — falls back to environment variables if omitted. */
  apiKey?: string;

  /** Base URL override (useful for OpenAI-compatible APIs like Groq, Together). */
  baseURL?: string;
}

/**
 * Create the right LLM client automatically.
 *
 * Priority order for auto-detection (when provider not specified):
 *   1. Infer from model name
 *   2. Infer from which API key env var is set
 *   3. Throw a helpful error listing what's missing
 */
export function createLlmClient(opts: CreateLlmClientOptions = {}): LlmClient {
  const provider = opts.provider ?? detectProvider(opts.model);

  switch (provider) {
    case "anthropic": {
      const o: AnthropicClientOptions = {};
      if (opts.apiKey)  o.apiKey  = opts.apiKey;
      if (opts.baseURL) o.baseURL = opts.baseURL;
      return new AnthropicClient(o);
    }
    case "gemini": {
      const o: GeminiClientOptions = {};
      if (opts.apiKey)  o.apiKey  = opts.apiKey;
      if (opts.baseURL) o.baseURL = opts.baseURL;
      return new GeminiClient(o);
    }
    case "openai": {
      const o: OpenAIClientOptions = {};
      if (opts.apiKey)  o.apiKey  = opts.apiKey;
      if (opts.baseURL) o.baseURL = opts.baseURL;
      return new OpenAIClient(o);
    }
  }
}

// ── Auto-detect ───────────────────────────────────────────────────────────────

function detectProvider(model?: string): Provider {
  // 1. Infer from model name
  if (model) {
    if (model.startsWith("claude-"))                               return "anthropic";
    if (model.startsWith("gemini-"))                               return "gemini";
    if (model.startsWith("gpt-") || /^o\d/.test(model))           return "openai";
  }

  // 2. Infer from which env var is set
  if (process.env["ANTHROPIC_API_KEY"])                            return "anthropic";
  if (process.env["GEMINI_API_KEY"] || process.env["GOOGLE_API_KEY"]) return "gemini";
  if (process.env["OPENAI_API_KEY"])                               return "openai";

  // 3. Nothing found
  throw new Error(
    "createLlmClient: could not detect provider.\n\n" +
    "Either:\n" +
    "  1. Pass a model name:    createLlmClient({ model: 'gemini-2.0-flash' })\n" +
    "  2. Pass a provider:      createLlmClient({ provider: 'gemini' })\n" +
    "  3. Set an env variable:  GEMINI_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY\n",
  );
}

// ── Re-export all clients for direct use ──────────────────────────────────────
export { AnthropicClient, GeminiClient, OpenAIClient };
export type { LlmClient };
