#!/usr/bin/env node
import { runInit }   from "./commands/init.js";
import { runDev }    from "./commands/dev.js";
import { runReplay } from "./commands/replay.js";
import kleur         from "kleur";

const args    = process.argv.slice(2);
const command = args[0];

async function main() {
  switch (command) {
    case "init":   await runInit(args.slice(1));   break;
    case "dev":    await runDev(args.slice(1));    break;
    case "replay": await runReplay(args.slice(1)); break;
    case "--version": case "-v":
      console.log("@layerless/cli v1.2.0");
      break;
    default:
      console.log(`
${kleur.bold().cyan("⬡ Layerless")} — The serverless-native agent framework

${kleur.bold("Usage:")}
  ${kleur.cyan("layerless init")}    --db <url> --table <n>   Auto-generate store adapter
  ${kleur.cyan("layerless dev")}                              Start local dev server
  ${kleur.cyan("layerless replay")}  --runId <id>             Replay a production run

${kleur.bold("Examples:")}
  layerless init --db postgres://user:pass@host/mydb --table sessions
  layerless init --db postgres://... --table sessions --router app
  layerless dev
  layerless replay --runId run_17759abc_xyz123
`);
  }
}

main().catch((err) => {
  console.error(kleur.red("Error:"), err.message);
  process.exit(1);
});
