import { pathToFileURL } from "node:url";
import path  from "node:path";
import fs    from "node:fs";
import kleur from "kleur";

export async function runReplay(args: string[]): Promise<void> {
  const runIdIdx = args.indexOf("--runId");
  const runId    = runIdIdx >= 0 ? args[runIdIdx + 1] : null;

  if (!runId) {
    console.error(kleur.red("--runId is required"));
    console.error("Usage: layerless replay --runId run_17759abc_xyz123");
    process.exit(1);
  }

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

  let graph: { store: { get(id: string): Promise<unknown> }; stream(o: unknown): AsyncGenerator<Record<string, unknown>> };
  try {
    const mod = await import(pathToFileURL(path.resolve(cfgFile)).href);
    graph = mod.default ?? mod;
  } catch (err) {
    console.error(kleur.red("✗ Failed to load config:"), (err as Error).message);
    process.exit(1);
  }

  const checkpoint = await graph.store.get(runId);
  if (!checkpoint) {
    console.error(kleur.red(`✗ Run "${runId}" not found in store`));
    process.exit(1);
  }

  const cp = checkpoint as { meta: { stepCount: number; status: string } };
  console.log(`${kleur.bold("Checkpoint:")} steps=${cp.meta.stepCount} status=${cp.meta.status}`);
  console.log(`\n${kleur.bold("Replaying...\n")}`);

  let eventCount = 0;
  const startMs  = Date.now();

  for await (const event of graph.stream({ runId })) {
    eventCount++;
    const type  = event["type"] as string;
    const color = type === "done" ? kleur.green : type === "error" ? kleur.red : type === "node:done" ? kleur.cyan : kleur.white;

    if (type === "token") { process.stdout.write(kleur.dim(event["delta"] as string)); continue; }
    if (type === "node:done") { console.log(`${color("[node:done]".padEnd(14))} ${event["nodeId"]} ${event["durationMs"]}ms`); continue; }
    if (type === "done")      { console.log(`\n${color("[done]".padEnd(14))} steps=${event["totalSteps"]} ticks=${event["totalTicks"]} ${event["durationMs"]}ms`); continue; }
    console.log(`${color(`[${type}]`.padEnd(14))} ${JSON.stringify(event).slice(0, 80)}`);
  }

  console.log(`\n${kleur.bold("Complete")} — ${eventCount} events in ${Date.now() - startMs}ms`);
}
