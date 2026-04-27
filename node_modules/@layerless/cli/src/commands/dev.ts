import { pathToFileURL } from "node:url";
import path from "node:path";
import fs   from "node:fs";
import kleur from "kleur";

export async function runDev(args: string[]): Promise<void> {
  const cfgCandidates = ["layerless.config.ts", "layerless.config.js"];
  let cfgFile: string | null = null;
  for (const c of cfgCandidates) {
    if (fs.existsSync(path.resolve(c))) { cfgFile = c; break; }
  }

  if (!cfgFile) {
    console.error(kleur.red("✗ Could not find layerless.config.ts or layerless.config.js"));
    console.error(`
  Create one in your project root that exports a compiled graph:

  ${kleur.dim("// layerless.config.ts")}
  ${kleur.dim("import { defineGraph, defineState, MemoryStore, START, END } from '@layerless/core'")}
  ${kleur.dim("const schema = defineState({ message: { type: 'value', default: '' } })")}
  ${kleur.dim("const graph  = defineGraph({ id: 'my-agent', state: schema })")}
  ${kleur.dim("  .addNode(...).addEdge(START, ...).compile({ store: new MemoryStore(), tickBudgetMs: 45_000, maxTotalSteps: 20 })")}
  ${kleur.dim("export default graph")}
`);
    process.exit(1);
  }

  console.log(`  Loading config from: ${kleur.cyan(cfgFile)}`);

  let graph: unknown;
  try {
    const mod = await import(pathToFileURL(path.resolve(cfgFile)).href);
    graph = mod.default ?? mod;
  } catch (err) {
    console.error(kleur.red("✗ Failed to load config:"), (err as Error).message);
    console.error(`  Tip: run with tsx so TypeScript configs work:\n    npx tsx node_modules/@layerless/devserver/dist/cli.js dev`);
    process.exit(1);
  }

  // Try to load devserver
  const candidates = [
    path.resolve("packages/devserver/src/index.ts"),
    path.resolve("node_modules/@layerless/devserver/dist/index.js"),
  ];

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const mod = await import(pathToFileURL(p).href);
      const DevServer = mod.DevServer;
      const port = parseInt(args.find((a, i) => args[i-1] === "--port") ?? "4000");
      new DevServer({ runner: graph, port }).start();
      return;
    }
  }

  console.error(kleur.red("✗ Dev server not found. Run: npm install @layerless/devserver"));
  process.exit(1);
}
