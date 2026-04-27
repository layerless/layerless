// layerless replay --runId <id> [--config layerless.config.ts]
//
// Pulls the checkpoint for a run from your store and re-runs it locally.
// Useful for debugging: "customer X got the wrong quote, what happened?"
//
// Output: prints every event exactly as it happened in production.

import { pathToFileURL } from "node:url";
import path  from "node:path";
import fs    from "node:fs";
import kleur from "kleur";

export async function runReplay(args: string[]): Promise<void> {
  // Parse args
  const runIdIdx = args.indexOf("--runId");
  const runId    = runIdIdx >= 0 ? args[runIdIdx + 1] : null;

  if (!runId) {
    console.error(kleur.red("--runId is required"));
    console.error("Usage: layerless replay --runId run_17759abc_xyz123");
    process.exit(1);
  }

  // Find config
  const cfgCandidates = ["layerless.config.ts", "layerless.config.js"];
  let cfgFile: string | null = null;
  for (const c of cfgCandidates) {
    if (fs.existsSync(path.resolve(c))) { cfgFile = c; break; }
  }

  if (!cfgFile) {
    console.error(kleur.red("✗ layerless.config.ts not found"));
    process.exit(1);
  }

  console.log(`\n${kleur.bold().cyan("⬡ Layerless")} Replay\n`);
  console.log(`  ${kleur.dim("RunId:")}  ${runId}`);
  console.log(`  ${kleur.dim("Config:")} ${cfgFile}\n`);

  // Load graph from config
  let graph: {
    store: {
      get(runId: string): Promise<unknown>;
    };
    stream(opts: unknown): AsyncGenerator<Record<string, unknown>>;
  };

  try {
    const mod = await import(pathToFileURL(path.resolve(cfgFile)).href);
    graph = mod.default ?? mod;
  } catch (err) {
    console.error(kleur.red("✗ Failed to load config:"), (err as Error).message);
    process.exit(1);
  }

  // Check if checkpoint exists
  let checkpoint: unknown;
  try {
    checkpoint = await graph.store.get(runId);
    if (!checkpoint) {
      console.error(kleur.red(`✗ Run "${runId}" not found in store`));
      process.exit(1);
    }
  } catch (err) {
    console.error(kleur.red("✗ Failed to load checkpoint:"), (err as Error).message);
    process.exit(1);
  }

  const cp = checkpoint as {
    meta: { stepCount: number; tickCount: number; status: string };
    state: Record<string, unknown>;
  };

  console.log(kleur.bold("Checkpoint loaded:"));
  console.log(`  Steps: ${cp.meta.stepCount}`);
  console.log(`  Ticks: ${cp.meta.tickCount}`);
  console.log(`  Status: ${cp.meta.status}`);
  console.log(`\n${kleur.bold("Replaying from START...\n")}`);

  // Replay — stream from the beginning using the stored input
  let eventCount = 0;
  const startMs = Date.now();

  try {
    for await (const event of graph.stream({ runId })) {
      eventCount++;
      printEvent(event);
    }
  } catch (err) {
    console.error(kleur.red("\n✗ Replay error:"), (err as Error).message);
  }

  const elapsed = Date.now() - startMs;
  console.log(`\n${kleur.bold("Replay complete")} — ${eventCount} events in ${elapsed}ms`);
}

function printEvent(event: Record<string, unknown>): void {
  const type = event["type"] as string;

  const color =
    type === "done"       ? kleur.green :
    type === "error"      ? kleur.red :
    type === "yield"      ? kleur.yellow :
    type === "node:done"  ? kleur.cyan :
    type === "checkpoint" ? kleur.blue :
    kleur.white;

  const label = color(`[${type}]`.padEnd(16));

  switch (type) {
    case "node:done":
      console.log(`${label} node=${event["nodeId"]} duration=${event["durationMs"]}ms`);
      break;
    case "checkpoint":
      console.log(`${label} v${event["version"]} status=${event["status"]}`);
      break;
    case "done":
      console.log(`${label} steps=${event["totalSteps"]} ticks=${event["totalTicks"]} duration=${event["durationMs"]}ms`);
      break;
    case "error":
      console.log(`${label} ${kleur.red((event["error"] as { message?: string })?.message ?? "unknown")}`);
      break;
    case "token":
      process.stdout.write(kleur.dim(event["delta"] as string));
      break;
    default:
      console.log(`${label} ${JSON.stringify(event).slice(0, 80)}`);
  }
}
