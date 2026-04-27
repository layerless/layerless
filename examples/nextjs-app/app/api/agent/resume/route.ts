// app/api/agent/resume/route.ts
// ─────────────────────────────────────────────────────────────────────────────
// Human-in-the-loop resume endpoint.
// Called after a human approves/rejects an interrupted run.
//
// POST /api/agent/resume
//   Body: { runId: "run_abc", approved: true, notes: "Looks good" }
// ─────────────────────────────────────────────────────────────────────────────

import { streamToResponse } from "@layerless/next";
import { agent } from "@/lib/agent";

export const maxDuration = 60;

export async function POST(req: Request) {
  const { runId, approved, notes } = await req.json() as {
    runId:    string;
    approved: boolean;
    notes?:   string;
  };

  if (!runId) {
    return Response.json({ error: "runId required" }, { status: 400 });
  }

  // Resume the interrupted run with human feedback injected into state
  return streamToResponse(
    agent.stream({
      runId: runId as import("@layerless/core").RunId,
      input: {
        // Inject the human decision into the messages so the LLM sees it
        messages: [{
          role:    "user",
          content: approved
            ? `Human approved. ${notes ? `Notes: ${notes}` : "Continue."}`
            : `Human rejected. ${notes ? `Reason: ${notes}` : "Please revise."}`,
        }],
      },
    }),
  );
}
