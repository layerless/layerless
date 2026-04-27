#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// @layerless/devserver — CLI
//
// Usage: npx layerless dev [--port 4000]
//
// Looks for layerless.config.ts (or .js) in the current directory,
// imports the default export (a compiled graph or runner), and starts
// the dev server against it.
// ─────────────────────────────────────────────────────────────────────────────

import path      from "node:path";
import fs        from "node:fs";
import { pathToFileURL } from "node:url";
import { DevServer } from "./index.js";
import { createRunner } from "@layerless/core";
import type { CompiledGraph, StateSchemaDef } from "@layerless/core";

// ── Parse args ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const cmd  = args[0];

if (cmd !== "dev") {
  console.log(`
  Usage: layerless <command>

  Commands:
    dev          Start the local dev server

  Options:
    --port <n>   Port to listen on (default: 4000)
    --config <f> Config file path (default: layerless.config.ts)
`);
  process.exit(0);
}

const portFlag  = args.indexOf("--port");
const port      = portFlag !== -1 ? parseInt(args[portFlag + 1] ?? "4000") : 4000;

const cfgFlag   = args.indexOf("--config");
const cfgFile   = cfgFlag !== -1
  ? args[cfgFlag + 1]
  : findConfig();

if (!cfgFile) {
  console.error(`
  ✗ Could not find layerless.config.ts or layerless.config.js

  Create one in your project root that exports a compiled graph:

    // layerless.config.ts
    import { defineGraph, defineState, MemoryStore, START, END } from '@layerless/core'

    const schema = defineState({ message: { type: 'value', default: '' } })
    const graph  = defineGraph({ id: 'my-agent', state: schema })
      .addNode(...)
      .addEdge(START, ...)
      .compile({ store: new MemoryStore(), tickBudgetMs: 45_000, maxTotalSteps: 20 })

    export default graph
`);
  process.exit(1);
}

// ── Load config ───────────────────────────────────────────────────────────────

console.log(`  Loading config from: ${cfgFile}`);

let graphOrRunner: unknown;
try {
  const absPath = path.resolve(cfgFile);
  const fileUrl = pathToFileURL(absPath).href;
  const mod = await import(fileUrl);
  graphOrRunner = mod.default ?? mod;
} catch (err) {
  console.error(`  ✗ Failed to load config: ${err}`);
  console.error(`
  Tip: run with tsx so TypeScript configs work without pre-compilation:
    npx tsx node_modules/@layerless/devserver/dist/cli.js dev
`);
  process.exit(1);
}

// ── Build runner ──────────────────────────────────────────────────────────────

// Accept either a CompiledGraph or an AgentRunner
let runner: ReturnType<typeof createRunner>;
if (graphOrRunner && typeof (graphOrRunner as { stream?: unknown }).stream === "function") {
  // Already an AgentRunner
  runner = graphOrRunner as ReturnType<typeof createRunner>;
} else {
  // Assume CompiledGraph — wrap in a runner
  runner = createRunner(graphOrRunner as CompiledGraph<StateSchemaDef>);
}

// ── Start server ──────────────────────────────────────────────────────────────

const server = new DevServer({ runner, port });
await server.start();

// Keep alive
process.on("SIGINT",  async () => { await server.stop(); process.exit(0); });
process.on("SIGTERM", async () => { await server.stop(); process.exit(0); });

// ── Helpers ───────────────────────────────────────────────────────────────────

function findConfig(): string | null {
  const candidates = [
    "layerless.config.ts",
    "layerless.config.js",
    "layerless.config.mjs",
  ];
  for (const f of candidates) {
    if (fs.existsSync(path.resolve(process.cwd(), f))) return f;
  }
  return null;
}
