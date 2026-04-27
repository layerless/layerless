// ─────────────────────────────────────────────────────────────────────────────
// @layerless/next
//
// Next.js App Router helpers for Layerless agents.
//
// What this gives you:
//
//   createAgentRoute(agent, opts)
//     → Returns a POST handler for app/api/agent/route.ts
//     → Handles start, resume, streaming, yield callbacks
//
//   createContinuationRoute(agent)
//     → Returns a POST handler for app/api/agent/continue/route.ts
//     → Called by your queue/cron to resume yielded runs
//
//   streamToResponse(stream)
//     → Converts an AgentRunner async generator → Next.js StreamingResponse
//
//   useAgentStream(url, input)    [React hook — client component]
//     → Subscribes to agent events via SSE
//     → Returns { events, status, state, isRunning }
//
// Usage in app/api/agent/route.ts:
//
//   import { createAgentRoute } from '@layerless/next'
//   import { agent } from '@/lib/agent'
//
//   export const maxDuration = 60
//   export const { POST } = createAgentRoute(agent)
//
// ─────────────────────────────────────────────────────────────────────────────

import type {
  AgentRunner,
  StateSchemaDef,
  StreamEvent,
  UserState,
  RunId,
} from "@layerless/core";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AgentRouteOptions<D extends StateSchemaDef> {
  /**
   * Called when the agent yields — use this to enqueue a continuation.
   * If not provided, yielded runs must be resumed manually.
   *
   * @example using QStash
   *   onYield: async ({ runId }) => {
   *     await qstash.publishJSON({
   *       url: `${process.env.NEXT_PUBLIC_URL}/api/agent/continue`,
   *       body: { runId },
   *     })
   *   }
   */
  onYield?: (payload: { runId: string }) => void | Promise<void>;

  /**
   * Called when the run completes successfully.
   */
  onDone?: (payload: { runId: string; state: Record<string, unknown> }) => void | Promise<void>;

  /**
   * Stream tokens to the client as Server-Sent Events.
   * @default true
   */
  stream?: boolean;

  /**
   * Max execution duration hint (seconds) — set this equal to your
   * Vercel/platform function timeout. Layerless yields 5s before this.
   * @default 60
   */
  maxDuration?: number;
}

export interface AgentRouteRequest {
  /** Omit to start a new run. Pass to resume an existing one. */
  runId?:    string;
  /** Initial input — only used when starting a new run. */
  input?:    Record<string, unknown>;
  /** Consumer metadata attached to the run. */
  metadata?: Record<string, unknown>;
}

export interface AgentRouteResponse {
  runId:   string;
  status:  string;
  events?: StreamEvent[];
}

// ── createAgentRoute ──────────────────────────────────────────────────────────

/**
 * Create a Next.js App Router POST handler for an agent.
 *
 * @example
 * // app/api/agent/route.ts
 * import { createAgentRoute } from '@layerless/next'
 * import { agent } from '@/lib/agent'
 *
 * export const maxDuration = 60
 * export const { POST } = createAgentRoute(agent, {
 *   onYield: async ({ runId }) => {
 *     await fetch('/api/agent/continue', {
 *       method: 'POST',
 *       body: JSON.stringify({ runId }),
 *     })
 *   },
 * })
 */
export function createAgentRoute<D extends StateSchemaDef>(
  agent:   AgentRunner<D>,
  options: AgentRouteOptions<D> = {},
): { POST: (req: Request) => Promise<Response> } {
  return {
    POST: async (req: Request): Promise<Response> => {
      let body: AgentRouteRequest = {};
      try {
        body = await req.json();
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }

      const { runId, input, metadata } = body;
      const shouldStream = options.stream ?? true;

      try {
        if (shouldStream) {
          return createStreamingResponse(agent, {
            runId:    runId as RunId | undefined,
            input:    input as Partial<UserState<D>> | undefined,
            metadata: metadata,
            onYield:  options.onYield
              ? async (evt) => { await options.onYield!({ runId: evt.runId }); }
              : undefined,
            onDone: options.onDone
              ? async (evt) => {
                  await options.onDone!({
                    runId: evt.runId,
                    state: evt.checkpoint.state as Record<string, unknown>,
                  });
                }
              : undefined,
          });
        }

        // Non-streaming — collect all events and return JSON
        const events: StreamEvent[] = [];
        for await (const event of agent.stream({
          runId:    runId as RunId | undefined,
          input:    input as Partial<UserState<D>> | undefined,
          metadata: metadata,
          onYield:  options.onYield
            ? async (evt) => { await options.onYield!({ runId: evt.runId }); }
            : undefined,
        })) {
          events.push(event);
        }

        const lastEvent = events.at(-1);
        const status = lastEvent?.type ?? "unknown";
        const responseRunId = (lastEvent as { runId?: string })?.runId ?? runId ?? "unknown";

        return Response.json({ runId: responseRunId, status, events });

      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return Response.json({ error: message }, { status: 500 });
      }
    },
  };
}

// ── createContinuationRoute ───────────────────────────────────────────────────

/**
 * Create a POST handler for resuming yielded runs.
 * Call this from your queue worker / cron / webhook.
 *
 * @example
 * // app/api/agent/continue/route.ts
 * import { createContinuationRoute } from '@layerless/next'
 * import { agent } from '@/lib/agent'
 *
 * export const maxDuration = 60
 * export const { POST } = createContinuationRoute(agent)
 */
export function createContinuationRoute<D extends StateSchemaDef>(
  agent:   AgentRunner<D>,
  options: Pick<AgentRouteOptions<D>, "onYield" | "onDone"> = {},
): { POST: (req: Request) => Promise<Response> } {
  return {
    POST: async (req: Request): Promise<Response> => {
      let body: { runId?: string } = {};
      try { body = await req.json(); } catch {}

      if (!body.runId) {
        return Response.json({ error: "runId is required" }, { status: 400 });
      }

      try {
        const events: StreamEvent[] = [];
        for await (const event of agent.stream({
          runId:   body.runId as RunId,
          onYield: options.onYield
            ? async (evt) => { await options.onYield!({ runId: evt.runId }); }
            : undefined,
          onDone: options.onDone
            ? async (evt) => {
                await options.onDone!({
                  runId: evt.runId,
                  state: evt.checkpoint.state as Record<string, unknown>,
                });
              }
            : undefined,
        })) {
          events.push(event);
        }

        const last = events.at(-1);
        return Response.json({
          runId:  body.runId,
          status: last?.type ?? "unknown",
          events,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return Response.json({ error: message }, { status: 500 });
      }
    },
  };
}

// ── streamToResponse ──────────────────────────────────────────────────────────

/**
 * Convert an AgentRunner stream to a Next.js Server-Sent Events Response.
 * Each event is emitted as `data: <json>\n\n`.
 *
 * @example
 * export async function POST(req: Request) {
 *   const { input } = await req.json()
 *   return streamToResponse(agent.stream({ input }))
 * }
 */
export function streamToResponse<D extends StateSchemaDef>(
  agentStream: AsyncGenerator<StreamEvent>,
): Response {
  const encoder = new TextEncoder();

  const readable = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of agentStream) {
          // Skip token events in the SSE stream to reduce noise
          // — clients can opt into them via a query param in a future version
          if (event.type === "token") continue;

          const data = `data: ${JSON.stringify(event, (_, val) =>
            val instanceof Error
              ? { message: val.message }
              : val
          )}\n\n`;

          controller.enqueue(encoder.encode(data));
        }
      } catch (err) {
        const errData = `data: ${JSON.stringify({
          type:  "error",
          error: { message: err instanceof Error ? err.message : String(err) },
        })}\n\n`;
        controller.enqueue(encoder.encode(errData));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type":  "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection":    "keep-alive",
      "X-Accel-Buffering": "no", // disable nginx buffering
    },
  });
}

// ── Internal: createStreamingResponse ────────────────────────────────────────

function createStreamingResponse<D extends StateSchemaDef>(
  agent:   AgentRunner<D>,
  options: {
    runId?:    RunId;
    input?:    Partial<UserState<D>>;
    metadata?: Record<string, unknown>;
    onYield?:  (evt: { runId: RunId; nextNode: string; budgetUsedPct: number; checkpoint: unknown }) => void | Promise<void>;
    onDone?:   (evt: { runId: RunId; checkpoint: unknown; totalSteps: number; totalTicks: number }) => void | Promise<void>;
  },
): Response {
  return streamToResponse(agent.stream(options));
}

// ── getRunId ──────────────────────────────────────────────────────────────────

/**
 * Extract runId from a request — checks body, query params, and headers.
 * Useful for building custom route handlers.
 */
export async function getRunId(req: Request): Promise<string | null> {
  // Check query params first (?runId=...)
  const url    = new URL(req.url);
  const fromQS = url.searchParams.get("runId");
  if (fromQS) return fromQS;

  // Check header
  const fromHeader = req.headers.get("x-layerless-run-id");
  if (fromHeader) return fromHeader;

  // Check body
  try {
    const body = await req.clone().json() as Record<string, unknown>;
    if (typeof body["runId"] === "string") return body["runId"];
  } catch {}

  return null;
}

// ── Example exports (type-only, for docs) ─────────────────────────────────────

export type { StreamEvent, AgentRunner };
