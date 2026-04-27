// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — ContextManager
//
// Manages the message history passed to each LLM call.
// When messages grow too long, it compresses them to stay within limits.
//
// Compression strategies:
//   sliding-window  — keep the last N messages (fast, lossy)
//   summarise       — call the LLM to summarise old messages (slow, lossless)
//   truncate        — drop oldest messages until under limit (fastest, lossiest)
// ─────────────────────────────────────────────────────────────────────────────

import type { LlmMessage } from "../llm/client.js";
import type { LlmClient }  from "../llm/client.js";

// ── Context config ────────────────────────────────────────────────────────────

export interface ContextConfig {
  /**
   * Max tokens in the message history before compression kicks in.
   * A rough estimate: 1 token ≈ 4 chars of text.
   * @default 60_000
   */
  maxHistoryTokens?: number;

  /**
   * Compression strategy.
   * @default 'sliding-window'
   */
  strategy?: "sliding-window" | "summarise" | "truncate";

  /**
   * Number of recent messages to keep when using sliding-window.
   * @default 20
   */
  windowSize?: number;

  /**
   * Always keep the first N messages (e.g. to preserve system context).
   * @default 1
   */
  keepFirst?: number;
}

// ── Token estimation ──────────────────────────────────────────────────────────

/**
 * Rough token count from message content.
 * ~4 chars = 1 token — good enough for budget decisions.
 */
export function estimateTokens(messages: LlmMessage[]): number {
  let chars = 0;
  for (const msg of messages) {
    if (typeof msg.content === "string") {
      chars += msg.content.length;
    } else {
      for (const block of msg.content) {
        if (block.type === "text")        chars += block.text.length;
        if (block.type === "tool_result") chars += block.content.length;
      }
    }
  }
  return Math.ceil(chars / 4);
}

// ── ContextManager ────────────────────────────────────────────────────────────

export class ContextManager {
  private readonly _config: Required<ContextConfig>;

  constructor(config: ContextConfig = {}) {
    this._config = {
      maxHistoryTokens: config.maxHistoryTokens ?? 60_000,
      strategy:         config.strategy         ?? "sliding-window",
      windowSize:       config.windowSize        ?? 20,
      keepFirst:        config.keepFirst         ?? 1,
    };
  }

  /**
   * Check if the message history needs compression.
   */
  needsCompression(messages: LlmMessage[]): boolean {
    return estimateTokens(messages) >= this._config.maxHistoryTokens;
  }

  /**
   * Compress the message history using the configured strategy.
   * Returns the compressed messages + a summary of what was removed.
   */
  async compress(
    messages: LlmMessage[],
    llm?:     LlmClient,
    model?:   string,
  ): Promise<{ messages: LlmMessage[]; summary: string; removedCount: number }> {
    const original = messages.length;

    switch (this._config.strategy) {
      case "sliding-window":
        return this._slidingWindow(messages, original);

      case "truncate":
        return this._truncate(messages, original);

      case "summarise":
        if (!llm || !model) {
          // Fall back to sliding-window if no LLM available
          console.warn("[layerless] contextPressure: 'summarise' needs an LLM client — falling back to sliding-window");
          return this._slidingWindow(messages, original);
        }
        return await this._summarise(messages, original, llm, model);
    }
  }

  // ── Strategies ─────────────────────────────────────────────────────────────

  private _slidingWindow(
    messages: LlmMessage[],
    original: number,
  ): { messages: LlmMessage[]; summary: string; removedCount: number } {
    const keepFirst  = this._config.keepFirst;
    const windowSize = this._config.windowSize;

    if (messages.length <= keepFirst + windowSize) {
      return { messages, summary: "No compression needed", removedCount: 0 };
    }

    const head    = messages.slice(0, keepFirst);
    const tail    = messages.slice(-windowSize);
    const removed = original - head.length - tail.length;

    // Insert a system note so the LLM knows context was compressed
    const notice: LlmMessage = {
      role:    "user",
      content: `[Context compressed: ${removed} earlier messages were removed to stay within limits. The conversation continues below.]`,
    };

    return {
      messages:     [...head, notice, ...tail],
      summary:      `Sliding window: kept first ${keepFirst} + last ${windowSize} messages`,
      removedCount: removed,
    };
  }

  private _truncate(
    messages: LlmMessage[],
    original: number,
  ): { messages: LlmMessage[]; summary: string; removedCount: number } {
    const keepFirst = this._config.keepFirst;
    let   working   = [...messages];

    // Drop messages from just after keepFirst until under limit
    while (
      working.length > keepFirst + 2 &&
      estimateTokens(working) >= this._config.maxHistoryTokens
    ) {
      working.splice(keepFirst, 1);
    }

    const removed = original - working.length;
    return {
      messages:     working,
      summary:      `Truncated ${removed} messages from middle`,
      removedCount: removed,
    };
  }

  private async _summarise(
    messages: LlmMessage[],
    original: number,
    llm:      LlmClient,
    model:    string,
  ): Promise<{ messages: LlmMessage[]; summary: string; removedCount: number }> {
    const keepFirst  = this._config.keepFirst;
    const windowSize = Math.floor(this._config.windowSize / 2);

    // Split: head (preserved) | middle (to summarise) | tail (preserved)
    const head   = messages.slice(0, keepFirst);
    const tail   = messages.slice(-windowSize);
    const middle = messages.slice(keepFirst, messages.length - windowSize);

    if (middle.length === 0) {
      return { messages, summary: "Nothing to summarise", removedCount: 0 };
    }

    // Format middle messages for the summarisation prompt
    const middleText = middle.map((m) => {
      const role    = m.role === "assistant" ? "Assistant" : "User";
      const content = typeof m.content === "string"
        ? m.content
        : m.content.map((b) => b.type === "text" ? b.text : `[${b.type}]`).join(" ");
      return `${role}: ${content}`;
    }).join("\n\n");

    // Call the LLM to summarise
    let summaryText = "";
    try {
      const response = await llm.call({
        model,
        system: "You are a precise summariser. Summarise the conversation history concisely, preserving all key facts, decisions, and context. Be thorough but brief.",
        messages: [{
          role:    "user",
          content: `Please summarise this conversation history:\n\n${middleText}`,
        }],
      });
      summaryText = response.text ?? "Summary unavailable";
    } catch {
      // If summarisation fails, fall back to sliding window
      return this._slidingWindow(messages, original);
    }

    // Replace middle with the summary
    const summaryMsg: LlmMessage = {
      role:    "user",
      content: `[Summary of ${middle.length} earlier messages]: ${summaryText}`,
    };

    return {
      messages:     [...head, summaryMsg, ...tail],
      summary:      summaryText,
      removedCount: middle.length,
    };
  }
}
