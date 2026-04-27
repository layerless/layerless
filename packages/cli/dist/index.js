#!/usr/bin/env node
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/commands/init.ts
var import_node_path = __toESM(require("path"));
var import_node_fs = __toESM(require("fs"));
var import_kleur = __toESM(require("kleur"));
function parseArgs(args2) {
  const opts = {};
  for (let i = 0; i < args2.length; i++) {
    if (args2[i] === "--db" && args2[i + 1]) opts.db = args2[++i];
    if (args2[i] === "--table" && args2[i + 1]) opts.table = args2[++i];
    if (args2[i] === "--out" && args2[i + 1]) opts.out = args2[++i];
    if (args2[i] === "--router" && args2[i + 1]) opts.router = args2[++i];
    if (args2[i] === "--force") opts.force = true;
  }
  if (!opts.db) throw new Error("--db <connection-url> is required");
  if (!opts.table) throw new Error("--table <table-name> is required");
  return opts;
}
async function introspect(db, table, dbType) {
  let columns = [];
  let sample = [];
  if (dbType === "postgres") {
    const { Client } = await import("pg");
    const client = new Client({ connectionString: db });
    await client.connect();
    try {
      const colRes = await client.query(
        `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
         WHERE table_name = $1 ORDER BY ordinal_position`,
        [table]
      );
      if (!colRes.rows.length) throw new Error(`Table "${table}" not found`);
      columns = colRes.rows.map((r) => ({ name: r.column_name, type: r.data_type, nullable: r.is_nullable === "YES" }));
      const s = await client.query(`SELECT * FROM "${table}" WHERE data IS NOT NULL LIMIT 5`);
      sample = s.rows;
    } finally {
      await client.end();
    }
  } else {
    const mysql = await import("mysql2/promise");
    const conn = await mysql.createConnection(db);
    try {
      const [rows] = await conn.execute(
        `SELECT COLUMN_NAME as column_name, DATA_TYPE as data_type, IS_NULLABLE as is_nullable
         FROM information_schema.COLUMNS WHERE TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
        [table]
      );
      columns = rows.map((r) => ({ name: r["column_name"], type: r["data_type"], nullable: r["is_nullable"] === "YES" }));
      const [sampleRows] = await conn.execute(`SELECT * FROM \`${table}\` LIMIT 5`);
      sample = sampleRows;
    } finally {
      await conn.end();
    }
  }
  return analyzeTable(columns, sample, dbType);
}
function analyzeTable(columns, sample, dbType) {
  var _a;
  let jsonCol = "";
  for (const col of columns) {
    const t = col.type.toLowerCase();
    if (t === "jsonb" || t === "json") {
      jsonCol = col.name;
      break;
    }
    if ((t === "text" || t === "longtext") && !jsonCol) {
      for (const row of sample) {
        const v = row[col.name];
        if (typeof v === "object" && v !== null) {
          jsonCol = col.name;
          break;
        }
      }
    }
  }
  const idCols = columns.filter((c) => c.name.includes("session") || c.name.includes("tenant") || c.name.includes("user") || c.name.includes("thread") || c.name === "id" || c.type.includes("uuid")).map((c) => c.name).slice(0, 3);
  const tsCols = columns.filter((c) => c.type.includes("timestamp") || c.type.includes("datetime") || c.name.includes("_at") || c.name.includes("_time")).map((c) => c.name);
  const statusCol = ((_a = columns.find((c) => c.name === "status" || c.name === "state")) == null ? void 0 : _a.name) ?? null;
  const fields = inferFields(jsonCol, sample);
  return { columns, jsonCol, idCols, tsCols, statusCol, fields, sample, dbType };
}
function inferFields(jsonCol, sample) {
  var _a;
  const blob = (_a = sample.find((r) => {
    const v = r[jsonCol];
    return v && typeof v === "object" && Object.keys(v).length > 0;
  })) == null ? void 0 : _a[jsonCol];
  if (!blob) return [];
  return Object.entries(blob).map(([key, val]) => {
    const isMessages = isMessageArray(val);
    const mappedName = isMessages ? "messages" : key;
    let tsType = "unknown";
    let defVal = "undefined as unknown";
    let reducer;
    if (val === null) {
      tsType = "null";
      defVal = "null";
    } else if (typeof val === "string") {
      tsType = "string";
      defVal = '""';
    } else if (typeof val === "number") {
      tsType = "number";
      defVal = "0";
    } else if (typeof val === "boolean") {
      tsType = "boolean";
      defVal = "false";
    } else if (isMessages) {
      tsType = 'Array<{ role: "user" | "assistant"; content: string }>';
      defVal = "[]";
      reducer = "messagesReducer";
    } else if (Array.isArray(val)) {
      tsType = "unknown[]";
      defVal = "[]";
    } else if (typeof val === "object") {
      tsType = generateInlineType(val);
      defVal = "{}";
    }
    return {
      name: key,
      mappedName,
      tsType,
      defaultVal: defVal,
      reducer,
      isMessages,
      sample: val
    };
  });
}
function isMessageArray(val) {
  if (!Array.isArray(val) || val.length === 0) return false;
  const first = val[0];
  return typeof first === "object" && ("role" in first || "content" in first || "message" in first);
}
function generateInlineType(obj) {
  const entries = Object.entries(obj).slice(0, 8).map(([k, v]) => {
    const t = v === null ? "unknown" : typeof v === "string" ? "string" : typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : Array.isArray(v) ? "unknown[]" : "Record<string, unknown>";
    return `  ${k}?: ${t}`;
  });
  return `{
${entries.join(";\n")};
  [key: string]: unknown
}`;
}
function pascal(s) {
  return s.split(/[_\-\s]/).map((p) => {
    var _a;
    return (((_a = p[0]) == null ? void 0 : _a.toUpperCase()) ?? "") + p.slice(1);
  }).join("");
}
function generateStore(table, analysis) {
  const { idCols, tsCols, statusCol, jsonCol, fields } = analysis;
  const runIdCol1 = idCols.find((c) => c.includes("session") || c.includes("thread") || c.includes("room")) ?? idCols[0] ?? "id";
  const runIdCol2 = idCols.find((c) => c.includes("tenant") || c.includes("org") || c.includes("workspace"));
  const updatedAt = tsCols.find((c) => c.includes("updated") || c.includes("modified")) ?? "updated_at";
  const msgField = fields.find((f) => f.isMessages);
  const dbMsgKey = (msgField == null ? void 0 : msgField.name) ?? "history";
  const makeRunId = runIdCol2 ? `static makeRunId(${runIdCol1}: string, ${runIdCol2}: string): RunId {
    return \`\${${runIdCol1}}::\${${runIdCol2}}\` as RunId;
  }
  static parseRunId(runId: RunId): { ${runIdCol1}: string; ${runIdCol2}: string } {
    const parts = String(runId).split("::");
    if (!parts[0] || !parts[1]) throw new Error(\`Invalid RunId: "\${runId}"\`);
    return { ${runIdCol1}: parts[0]!, ${runIdCol2}: parts[1]! };
  }` : `static makeRunId(id: string): RunId {
    return id as RunId;
  }
  static parseRunId(runId: RunId): { ${runIdCol1}: string } {
    return { ${runIdCol1}: String(runId) };
  }`;
  const whereFilter = runIdCol2 ? `.eq("${runIdCol1}", parsed.${runIdCol1}).eq("${runIdCol2}", parsed.${runIdCol2})` : `.eq("${runIdCol1}", parsed.${runIdCol1})`;
  const upsertConflict = runIdCol2 ? `${runIdCol1},${runIdCol2}` : runIdCol1;
  const stateToDb = fields.map((f) => {
    if (f.isMessages) {
      return `      ${f.name}: state["messages"] ?? [],   // messages \u2192 ${f.name}`;
    }
    return `      ${f.name}: state["${f.mappedName}"] ?? ${f.defaultVal},`;
  }).join("\n");
  const dbToState = fields.map((f) => {
    if (f.isMessages) {
      return `      messages: dbData["${f.name}"] ?? [],   // ${f.name} \u2192 messages`;
    }
    return `      ${f.mappedName}: dbData["${f.name}"] ?? ${f.defaultVal},`;
  }).join("\n");
  return `// \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// Auto-generated by: npx @layerless/cli init --db <url> --table ${table}
// Generated: ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}
//
// Drop-in AgentStore for your existing \`${table}\` table.
// Zero schema changes. Zero migrations.
// \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

import type { AgentStore, AgentCheckpoint, RunId, RunStatus } from "@layerless/core";

interface SupabaseClient { from(table: string): any; }

export interface ${pascal(table)}StoreOptions {
  supabase:    SupabaseClient;
  table?:      string;
  ttlSeconds?: number;
}

export class ${pascal(table)}Store implements AgentStore {
  private readonly sb:    SupabaseClient;
  private readonly table: string;
  private readonly ttl:   number;

  constructor({ supabase, table = "${table}", ttlSeconds = 86_400 }: ${pascal(table)}StoreOptions) {
    this.sb = supabase; this.table = table; this.ttl = ttlSeconds;
  }

  ${makeRunId}

  async get(runId: RunId): Promise<AgentCheckpoint | null> {
    const parsed = ${pascal(table)}Store.parseRunId(runId);
    const { data, error } = await this.sb.from(this.table).select("*")${whereFilter}.maybeSingle();
    if (error) { console.error("[${pascal(table)}Store.get]", error); throw new Error(JSON.stringify(error)); }
    if (!data)  return null;
    return this._toCheckpoint(data as Record<string, unknown>, runId);
  }

  async set(runId: RunId, checkpoint: AgentCheckpoint, _expectedVersion: number): Promise<void> {
    const parsed  = ${pascal(table)}Store.parseRunId(runId);
    const state   = checkpoint.state as Record<string, unknown>;
    const dbData  = {
${stateToDb}
    };

    const now = new Date().toISOString();
    const row: Record<string, unknown> = {
      ...parsed,
      ${jsonCol}:    dbData,
      ${updatedAt}:  now,
      last_activity: now,
      expires_at:    new Date(Date.now() + this.ttl * 1000).toISOString(),
      ${statusCol ? `${statusCol}: "active",` : ""}
    };

    // Set customer_id / user_id if present
    const customer = state["customer"] as Record<string, unknown> | null;
    if (customer?.id) row["customer_id"] = customer.id;

    const { error } = await this.sb.from(this.table).upsert(row, { onConflict: "${upsertConflict}" });
    if (error) { console.error("[${pascal(table)}Store.set]", error); throw new Error(JSON.stringify(error)); }

    const msgCount = (state["messages"] as unknown[] ?? []).length;
    console.log(\`[layerless] \u2705 Session saved: \${String(runId).split("::")[0]} | \${msgCount} msgs\`);
  }

  async delete(runId: RunId): Promise<void> {
    const parsed = ${pascal(table)}Store.parseRunId(runId);
    await this.sb.from(this.table).update({ ${updatedAt}: new Date().toISOString() })${whereFilter};
  }

  async list(opts?: { tenantId?: string; status?: RunStatus; limit?: number }): Promise<{ checkpoints: AgentCheckpoint[] }> {
    let q = this.sb.from(this.table).select("*");
    if (opts?.tenantId) q = q.eq("${runIdCol2 ?? runIdCol1}", opts.tenantId);
    const { data } = await q.limit(opts?.limit ?? 50);
    const rows = (data ?? []) as Record<string, unknown>[];
    return { checkpoints: rows.map((r) => {
      const rid = ${runIdCol2 ? `${pascal(table)}Store.makeRunId(r["${runIdCol1}"] as string, r["${runIdCol2}"] as string)` : `${pascal(table)}Store.makeRunId(r["${runIdCol1}"] as string)`};
      return this._toCheckpoint(r, rid);
    })};
  }

  private _toCheckpoint(row: Record<string, unknown>, runId: RunId): AgentCheckpoint {
    const dbData  = (row["${jsonCol}"] as Record<string, unknown>) ?? {};
    const updAt   = row["${updatedAt}"] ? new Date(row["${updatedAt}"] as string).getTime() : Date.now();
    const state = {
${dbToState}
      response: "",
    };
    return {
      runId, state,
      meta: {
        version: 0, stepCount: (state.messages as unknown[]).length,
        tickCount: 1, status: row["${statusCol ?? "status"}"] === "completed" ? "done" : "running",
        createdAt: updAt, updatedAt: updAt,
      },
      metadata: { ${idCols.map((c) => `${c}: row["${c}"]`).join(", ")} },
    };
  }
}
`;
}
function generateState(table, fields) {
  const stateFields = fields.map((f) => {
    const reducerLine = f.reducer ? `
    reducer: ${f.reducer} as any,` : "";
    const comment = f.isMessages ? `  // \u2190 renamed from "${f.name}" in DB \u2014 Layerless AI executor reads "messages"` : `  // \u2190 from ${table}.data.${f.name}`;
    return `
  ${f.mappedName}: { ${comment}
    type:    "value" as const,
    default: ${f.defaultVal} as ${f.tsType},${reducerLine}
  },`;
  }).join("\n");
  return `// Auto-generated by: npx @layerless/cli init --table ${table}
// Review types and adjust as needed.

import { defineState${fields.some((f) => f.reducer) ? ", messagesReducer" : ""} } from "@layerless/core";

export const ${pascal(table)}State = defineState({${stateFields}
});

export type ${pascal(table)}StateType = typeof ${pascal(table)}State;
`;
}
function generateRoute(table, analysis, router) {
  const { idCols } = analysis;
  const runIdCol1 = idCols.find((c) => c.includes("session") || c.includes("thread")) ?? idCols[0] ?? "id";
  const runIdCol2 = idCols.find((c) => c.includes("tenant") || c.includes("org"));
  const makeRunId = runIdCol2 ? `${pascal(table)}Store.makeRunId(${runIdCol1}, ${runIdCol2})` : `${pascal(table)}Store.makeRunId(${runIdCol1})`;
  const bodyDestructure = runIdCol2 ? `const { message, ${runIdCol1}, ${runIdCol2} } = req.body;` : `const { message, ${runIdCol1} } = req.body;`;
  const requiredCheck = runIdCol2 ? `if (!message || !${runIdCol1} || !${runIdCol2})` : `if (!message || !${runIdCol1})`;
  const metadataFields = idCols.map((c) => `${c}`).join(", ");
  if (router === "app") {
    return `// app/api/chat-layerless/route.ts
// Auto-generated by: npx @layerless/cli init --table ${table} --router app

import { createClient }           from "@supabase/supabase-js";
import { createInitialCheckpoint } from "@layerless/core";
import { ${pascal(table)}Store }   from "../../layerless/${table}-store";
import { ${pascal(table)}State }   from "../../layerless/${table}-state";
import { createAgent }             from "../../layerless/${table}-agent";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const { runner: agent, store } = createAgent(supabase);

export async function POST(req: Request) {
  const body = await req.json();
  const { message, ${runIdCol1}${runIdCol2 ? `, ${runIdCol2}` : ""} } = body;

  if (!message || !${runIdCol1}) {
    return Response.json({ error: "message and ${runIdCol1} are required" }, { status: 400 });
  }

  try {
    const runId  = ${makeRunId};
    const userMsg = { role: "user" as const, content: message };
    const existing = await store.get(runId);

    if (!existing) {
      const initial = createInitialCheckpoint(${pascal(table)}State, {
        runId, metadata: { ${metadataFields} },
        initialState: { messages: [userMsg] },
      });
      await store.set(runId, initial, 0);
    } else {
      const updated = {
        ...existing,
        state: { ...existing.state, messages: [...((existing.state.messages as unknown[]) ?? []), userMsg] },
      };
      await store.set(runId, updated, existing.meta.version);
    }

    const done = await agent.invoke({ runId, metadata: { ${metadataFields} } });
    return Response.json({
      message:  done.state.response,
      context:  done.state.context,
      customer: done.state.customer,
      messages: done.state.messages,
      _debug:   { tokens: done.budgetSnapshot?.totalTokens, cost: done.budgetSnapshot?.costString },
    });
  } catch (err) {
    console.error("[layerless] Error:", err);
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
`;
  }
  return `// pages/api/chat-layerless.js
// Auto-generated by: npx @layerless/cli init --table ${table}
// Drop this into pages/api/ alongside your existing chat route.

import { createClient }            from "@supabase/supabase-js";
import { createInitialCheckpoint } from "@layerless/core";
import { ${pascal(table)}Store }   from "../../layerless/${table}-store";
import { ${pascal(table)}State }   from "../../layerless/${table}-state";
import { createAgent }             from "../../layerless/${table}-agent";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
);

const { runner: agent, store } = createAgent(supabase);

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  ${bodyDestructure}

  ${requiredCheck} {
    return res.status(400).json({ error: "message and ${runIdCol1}${runIdCol2 ? ` and ${runIdCol2}` : ""} are required" });
  }

  try {
    const runId   = ${makeRunId};
    const userMsg = { role: "user", content: message };
    const existing = await store.get(runId);

    if (!existing) {
      // New session \u2014 create initial checkpoint
      const initial = createInitialCheckpoint(${pascal(table)}State, {
        runId,
        metadata:     { ${metadataFields} },
        initialState: { messages: [userMsg] },
      });
      await store.set(runId, initial, 0);
    } else {
      // Existing session \u2014 append user message
      const updated = {
        ...existing,
        state: {
          ...existing.state,
          messages: [...(existing.state.messages ?? []), userMsg],
        },
      };
      await store.set(runId, updated, existing.meta.version);
    }

    const done = await agent.invoke({
      runId,
      metadata: { ${metadataFields} },
    });

    return res.status(200).json({
      message:  done.state.response,
      context:  done.state.context,
      customer: done.state.customer,
      messages: done.state.messages,
      _debug: {
        tokens: done.budgetSnapshot?.totalTokens,
        cost:   done.budgetSnapshot?.costString,
        steps:  done.meta.stepCount,
      },
    });
  } catch (err) {
    console.error("[layerless] Error:", err);
    return res.status(500).json({
      error:   "Agent error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };
`;
}
function generateAgentTemplate(table, fields) {
  return `// layerless/${table}-agent.ts
// Auto-generated by: npx @layerless/cli init --table ${table}
//
// This is your agent definition. Customize the nodes to match your business logic.
// The store and state are already wired \u2014 just add your node logic.

import { defineGraph, defineNode, createRunner, createLlmClient, START, END } from "@layerless/core";
import { ${pascal(table)}State } from "./${table}-state";
import { ${pascal(table)}Store } from "./${table}-store";

export function createAgent(supabase: Parameters<typeof ${pascal(table)}Store>[0]["supabase"]) {
  const store = new ${pascal(table)}Store({ supabase });

  // \u2500\u2500 Add your nodes here \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

  const mainNode = defineNode<typeof ${pascal(table)}State.__def>("main", {
    type:   "ai",
    model:  process.env.LLM_MODEL ?? "gemini-2.5-flash-preview-04-17",
    system: "You are a helpful assistant.",
    onComplete: async (result) => ({
      response: result.text ?? "",
      messages: [{ role: "assistant" as const, content: result.text ?? "" }],
    }),
  });

  // \u2500\u2500 Wire the graph \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

  const graph = defineGraph({
    id:    "${table}-agent",
    state: ${pascal(table)}State,
    llm:   createLlmClient(),   // reads GEMINI_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY
    context: { maxHistoryTokens: 40_000, strategy: "sliding-window", windowSize: 20 },
    budget:  { maxCostPerRun: 0.10, onBudgetExceeded: "yield" },
  })
    .addNode(mainNode)
    .addEdge(START, "main")
    .addEdge("main", END)
    .compile({
      store,
      tickBudgetMs:  25_000,
      maxTotalSteps: 20,
      reliability:   { intentReset: "cancel-and-restart" },
    });

  return { runner: createRunner(graph), store };
}
`;
}
async function runInit(args2) {
  let opts;
  try {
    opts = parseArgs(args2);
  } catch (err) {
    console.error(import_kleur.default.red(err.message));
    console.error("\nUsage: layerless init --db <url> --table <name>");
    process.exit(1);
  }
  const dbType = opts.db.startsWith("mysql") ? "mysql" : "postgres";
  const outDir = import_node_path.default.resolve(opts.out ?? "./layerless");
  const router = opts.router ?? detectRouter();
  console.log(`
${import_kleur.default.bold().cyan("\u2B21 Layerless")} Schema Auto-Adapter
`);
  console.log(`  ${import_kleur.default.dim("Database:")} ${opts.db.replace(/:[^@]+@/, ":****@")}`);
  console.log(`  ${import_kleur.default.dim("Table:")}    ${opts.table}`);
  console.log(`  ${import_kleur.default.dim("Router:")}   Next.js ${router} router`);
  console.log(`  ${import_kleur.default.dim("Output:")}   ${outDir}
`);
  process.stdout.write(`  ${import_kleur.default.cyan("1/4")} Connecting and reading schema...`);
  let analysis;
  try {
    analysis = await introspect(opts.db, opts.table, dbType);
    console.log(import_kleur.default.green(" \u2713"));
  } catch (err) {
    console.log(import_kleur.default.red(" \u2717"));
    console.error(`
${import_kleur.default.red("Error:")} ${err.message}
`);
    process.exit(1);
  }
  process.stdout.write(`  ${import_kleur.default.cyan("2/4")} Analyzing JSON blob structure...`);
  const { jsonCol, idCols, fields } = analysis;
  if (!jsonCol) {
    console.log(import_kleur.default.yellow(" \u26A0  No JSON column found"));
    process.exit(1);
  }
  console.log(import_kleur.default.green(" \u2713"));
  console.log(`    ${import_kleur.default.dim("\u2192")} State column:  ${import_kleur.default.bold(jsonCol)}`);
  console.log(`    ${import_kleur.default.dim("\u2192")} ID columns:    ${idCols.join(", ")}`);
  console.log(`    ${import_kleur.default.dim("\u2192")} Fields found:  ${fields.map((f) => f.name).join(", ")}`);
  const msgField = fields.find((f) => f.isMessages);
  if (msgField) {
    console.log(`    ${import_kleur.default.dim("\u2192")} ${import_kleur.default.yellow(`"${msgField.name}"`)} detected as message history \u2192 mapped to ${import_kleur.default.bold('"messages"')}`);
  }
  process.stdout.write(`  ${import_kleur.default.cyan("3/4")} Generating files...`);
  import_node_fs.default.mkdirSync(outDir, { recursive: true });
  const storeFile = generateStore(opts.table, analysis);
  const stateFile = generateState(opts.table, fields);
  const routeFile = generateRoute(opts.table, analysis, router);
  const agentFile = generateAgentTemplate(opts.table, fields);
  const storePath = import_node_path.default.join(outDir, `${opts.table}-store.ts`);
  const statePath = import_node_path.default.join(outDir, `${opts.table}-state.ts`);
  const agentPath = import_node_path.default.join(outDir, `${opts.table}-agent.ts`);
  const routeDir = router === "app" ? import_node_path.default.resolve("./app/api/chat-layerless") : import_node_path.default.resolve("./pages/api");
  const routeName = router === "app" ? "route.ts" : "chat-layerless.js";
  const routePath = import_node_path.default.join(routeDir, routeName);
  import_node_fs.default.writeFileSync(storePath, storeFile, "utf8");
  import_node_fs.default.writeFileSync(statePath, stateFile, "utf8");
  import_node_fs.default.writeFileSync(agentPath, agentFile, "utf8");
  if (!import_node_fs.default.existsSync(routeDir)) import_node_fs.default.mkdirSync(routeDir, { recursive: true });
  if (!import_node_fs.default.existsSync(routePath) || opts.force) {
    import_node_fs.default.writeFileSync(routePath, routeFile, "utf8");
  }
  console.log(import_kleur.default.green(" \u2713"));
  process.stdout.write(`  ${import_kleur.default.cyan("4/4")} Checking @layerless/core...`);
  const hasCore = import_node_fs.default.existsSync(import_node_path.default.resolve("./node_modules/@layerless/core"));
  console.log(hasCore ? import_kleur.default.green(" \u2713 already installed") : import_kleur.default.yellow(" \u26A0  not installed"));
  console.log(`
${import_kleur.default.bold().green("\u2713 Done!")} Generated ${import_kleur.default.bold("4 files")}:

  ${import_kleur.default.cyan(import_node_path.default.relative(process.cwd(), storePath))}
    \u2192 AgentStore adapter \u2014 reads/writes your existing ${opts.table} table

  ${import_kleur.default.cyan(import_node_path.default.relative(process.cwd(), statePath))}
    \u2192 State definition \u2014 matches your JSON blob exactly
    ${msgField ? import_kleur.default.dim(`  (${msgField.name} \u2192 messages, auto-detected)`) : ""}

  ${import_kleur.default.cyan(import_node_path.default.relative(process.cwd(), agentPath))}
    \u2192 Agent template \u2014 customize nodes for your business logic

  ${import_kleur.default.cyan(import_node_path.default.relative(process.cwd(), routePath))}
    \u2192 Drop-in route handler \u2014 zero saveSession() calls

${hasCore ? "" : import_kleur.default.yellow("  \u26A0  Install core first:\n  npm install @layerless/core\n")}
${import_kleur.default.bold("Next steps:")}

  1. ${import_kleur.default.dim(`Customize layerless/${opts.table}-agent.ts`)} with your business logic
  2. ${import_kleur.default.dim("Set your LLM key:")} ${import_kleur.default.cyan("$env:GEMINI_API_KEY = 'AIza...'")}
  3. ${import_kleur.default.dim("Test the new route:")} ${import_kleur.default.cyan(`curl -X POST /api/chat-layerless -d '{"message": "Hello", "${idCols[0]}": "test-001"}'`)}
  4. Compare with your existing route \u2014 responses should match
  5. When ready, rename to your main route

${import_kleur.default.dim("Zero schema changes. Zero migrations. Your table stays exactly as it is.")}
`);
}
function detectRouter() {
  if (import_node_fs.default.existsSync(import_node_path.default.resolve("./app"))) return "app";
  if (import_node_fs.default.existsSync(import_node_path.default.resolve("./pages"))) return "pages";
  return "pages";
}

// src/commands/dev.ts
var import_node_url = require("url");
var import_node_path2 = __toESM(require("path"));
var import_node_fs2 = __toESM(require("fs"));
var import_kleur2 = __toESM(require("kleur"));
async function runDev(args2) {
  const cfgCandidates = ["layerless.config.ts", "layerless.config.js"];
  let cfgFile = null;
  for (const c of cfgCandidates) {
    if (import_node_fs2.default.existsSync(import_node_path2.default.resolve(c))) {
      cfgFile = c;
      break;
    }
  }
  if (!cfgFile) {
    console.error(import_kleur2.default.red("\u2717 Could not find layerless.config.ts or layerless.config.js"));
    console.error(`
  Create one in your project root that exports a compiled graph:

  ${import_kleur2.default.dim("// layerless.config.ts")}
  ${import_kleur2.default.dim("import { defineGraph, defineState, MemoryStore, START, END } from '@layerless/core'")}
  ${import_kleur2.default.dim("const schema = defineState({ message: { type: 'value', default: '' } })")}
  ${import_kleur2.default.dim("const graph  = defineGraph({ id: 'my-agent', state: schema })")}
  ${import_kleur2.default.dim("  .addNode(...).addEdge(START, ...).compile({ store: new MemoryStore(), tickBudgetMs: 45_000, maxTotalSteps: 20 })")}
  ${import_kleur2.default.dim("export default graph")}
`);
    process.exit(1);
  }
  console.log(`  Loading config from: ${import_kleur2.default.cyan(cfgFile)}`);
  let graph;
  try {
    const mod = await import((0, import_node_url.pathToFileURL)(import_node_path2.default.resolve(cfgFile)).href);
    graph = mod.default ?? mod;
  } catch (err) {
    console.error(import_kleur2.default.red("\u2717 Failed to load config:"), err.message);
    console.error(`  Tip: run with tsx so TypeScript configs work:
    npx tsx node_modules/@layerless/devserver/dist/cli.js dev`);
    process.exit(1);
  }
  const candidates = [
    import_node_path2.default.resolve("packages/devserver/src/index.ts"),
    import_node_path2.default.resolve("node_modules/@layerless/devserver/dist/index.js")
  ];
  for (const p of candidates) {
    if (import_node_fs2.default.existsSync(p)) {
      const mod = await import((0, import_node_url.pathToFileURL)(p).href);
      const DevServer = mod.DevServer;
      const port = parseInt(args2.find((a, i) => args2[i - 1] === "--port") ?? "4000");
      new DevServer({ runner: graph, port }).start();
      return;
    }
  }
  console.error(import_kleur2.default.red("\u2717 Dev server not found. Run: npm install @layerless/devserver"));
  process.exit(1);
}

// src/commands/replay.ts
var import_node_url2 = require("url");
var import_node_path3 = __toESM(require("path"));
var import_node_fs3 = __toESM(require("fs"));
var import_kleur3 = __toESM(require("kleur"));
async function runReplay(args2) {
  const runIdIdx = args2.indexOf("--runId");
  const runId = runIdIdx >= 0 ? args2[runIdIdx + 1] : null;
  if (!runId) {
    console.error(import_kleur3.default.red("--runId is required"));
    console.error("Usage: layerless replay --runId run_17759abc_xyz123");
    process.exit(1);
  }
  const cfgCandidates = ["layerless.config.ts", "layerless.config.js"];
  let cfgFile = null;
  for (const c of cfgCandidates) {
    if (import_node_fs3.default.existsSync(import_node_path3.default.resolve(c))) {
      cfgFile = c;
      break;
    }
  }
  if (!cfgFile) {
    console.error(import_kleur3.default.red("\u2717 layerless.config.ts not found"));
    process.exit(1);
  }
  console.log(`
${import_kleur3.default.bold().cyan("\u2B21 Layerless")} Replay
`);
  console.log(`  ${import_kleur3.default.dim("RunId:")}  ${runId}`);
  console.log(`  ${import_kleur3.default.dim("Config:")} ${cfgFile}
`);
  let graph;
  try {
    const mod = await import((0, import_node_url2.pathToFileURL)(import_node_path3.default.resolve(cfgFile)).href);
    graph = mod.default ?? mod;
  } catch (err) {
    console.error(import_kleur3.default.red("\u2717 Failed to load config:"), err.message);
    process.exit(1);
  }
  const checkpoint = await graph.store.get(runId);
  if (!checkpoint) {
    console.error(import_kleur3.default.red(`\u2717 Run "${runId}" not found in store`));
    process.exit(1);
  }
  const cp = checkpoint;
  console.log(`${import_kleur3.default.bold("Checkpoint:")} steps=${cp.meta.stepCount} status=${cp.meta.status}`);
  console.log(`
${import_kleur3.default.bold("Replaying...\n")}`);
  let eventCount = 0;
  const startMs = Date.now();
  for await (const event of graph.stream({ runId })) {
    eventCount++;
    const type = event["type"];
    const color = type === "done" ? import_kleur3.default.green : type === "error" ? import_kleur3.default.red : type === "node:done" ? import_kleur3.default.cyan : import_kleur3.default.white;
    if (type === "token") {
      process.stdout.write(import_kleur3.default.dim(event["delta"]));
      continue;
    }
    if (type === "node:done") {
      console.log(`${color("[node:done]".padEnd(14))} ${event["nodeId"]} ${event["durationMs"]}ms`);
      continue;
    }
    if (type === "done") {
      console.log(`
${color("[done]".padEnd(14))} steps=${event["totalSteps"]} ticks=${event["totalTicks"]} ${event["durationMs"]}ms`);
      continue;
    }
    console.log(`${color(`[${type}]`.padEnd(14))} ${JSON.stringify(event).slice(0, 80)}`);
  }
  console.log(`
${import_kleur3.default.bold("Complete")} \u2014 ${eventCount} events in ${Date.now() - startMs}ms`);
}

// src/index.ts
var import_kleur4 = __toESM(require("kleur"));
var args = process.argv.slice(2);
var command = args[0];
async function main() {
  switch (command) {
    case "init":
      await runInit(args.slice(1));
      break;
    case "dev":
      await runDev(args.slice(1));
      break;
    case "replay":
      await runReplay(args.slice(1));
      break;
    case "--version":
    case "-v":
      console.log("@layerless/cli v1.2.0");
      break;
    default:
      console.log(`
${import_kleur4.default.bold().cyan("\u2B21 Layerless")} \u2014 The serverless-native agent framework

${import_kleur4.default.bold("Usage:")}
  ${import_kleur4.default.cyan("layerless init")}    --db <url> --table <n>   Auto-generate store adapter
  ${import_kleur4.default.cyan("layerless dev")}                              Start local dev server
  ${import_kleur4.default.cyan("layerless replay")}  --runId <id>             Replay a production run

${import_kleur4.default.bold("Examples:")}
  layerless init --db postgres://user:pass@host/mydb --table sessions
  layerless init --db postgres://... --table sessions --router app
  layerless dev
  layerless replay --runId run_17759abc_xyz123
`);
  }
}
main().catch((err) => {
  console.error(import_kleur4.default.red("Error:"), err.message);
  process.exit(1);
});
