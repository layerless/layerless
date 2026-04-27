// app/api/agent/route.ts
// ─────────────────────────────────────────────────────────────────────────────
// Main agent endpoint.
//
// POST /api/agent
//   Body: { input?: { messages: [...] } }          → starts a new run
//   Body: { runId: "run_abc", input?: {...} }       → resumes a run
//
// Returns: Server-Sent Events stream of agent events
// ─────────────────────────────────────────────────────────────────────────────

import { createAgentRoute } from "@layerless/next";
import { agent } from "@/lib/agent";

// Tell Vercel this function can run for up to 60 seconds
export const maxDuration = 60;

export const { POST } = createAgentRoute(agent, {
  // When the agent hits the tick budget and yields mid-run,
  // this callback re-queues the run for continuation.
  onYield: async ({ runId }) => {
    // Option A: Self-ping (simple, works on Vercel)
    await fetch(`${process.env["NEXT_PUBLIC_URL"]}/api/agent/continue`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ runId }),
    });

    // Option B: QStash (recommended for production)
    // await qstash.publishJSON({
    //   url:  `${process.env.NEXT_PUBLIC_URL}/api/agent/continue`,
    //   body: { runId },
    // })
  },

  onDone: async ({ runId, state }) => {
    // Persist the final result to your DB
    console.log(`Run ${runId} completed. Result length: ${String(state["result"] ?? "").length}`);
  },
});
