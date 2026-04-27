// app/api/agent/continue/route.ts
// ─────────────────────────────────────────────────────────────────────────────
// Continuation handler — resumes yielded runs.
// Called by your queue (QStash, Inngest, cron) after a yield event.
//
// POST /api/agent/continue
//   Body: { runId: "run_abc123" }
// ─────────────────────────────────────────────────────────────────────────────

import { createContinuationRoute } from "@layerless/next";
import { agent } from "@/lib/agent";

export const maxDuration = 60;

export const { POST } = createContinuationRoute(agent, {
  onYield: async ({ runId }) => {
    // Still yielding — re-queue again
    await fetch(`${process.env["NEXT_PUBLIC_URL"]}/api/agent/continue`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ runId }),
    });
  },

  onDone: async ({ runId, state }) => {
    console.log(`Run ${runId} finished after continuation.`);
  },
});
