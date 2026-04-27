// ─────────────────────────────────────────────────────────────────────────────
// @layerless/cli — init command
//
// Usage:
//   npx @layerless/cli init --db postgres://user:pass@host/db --table sessions
//   npx @layerless/cli init --db mysql://user:pass@host/db --table chat_sessions
//
// What it does:
//   1. Connects to your real database
//   2. Reads the table schema
//   3. Samples real rows — understands your JSON blob shape
//   4. Detects message arrays → maps to Layerless "messages" field automatically
//   5. Generates:
//      - layerless/<table>-store.ts    (AgentStore adapter)
//      - layerless/<table>-state.ts    (defineState matching your schema)
//      - pages/api/chat-layerless.js   (drop-in route handler)
//   6. Zero schema changes required
// ─────────────────────────────────────────────────────────────────────────────

import path  from "node:path";
import fs    from "node:fs";
import kleur from "kleur";

// ── Types ─────────────────────────────────────────────────────────────────────

interface InitOptions {
  db:       string;
  table:    string;
  out?:     string;
  router?:  "pages" | "app";
  force?:   boolean;
}

interface ColumnInfo {
  name:     string;
  type:     string;
  nullable: boolean;
}

interface DetectedField {
  name:       string;          // original DB field name
  mappedName: string;          // Layerless state field name
  tsType:     string;          // TypeScript type
  defaultVal: string;          // default value expression
  reducer?:   string;          // optional reducer
  isMessages: boolean;         // is this a message history field?
  sample:     unknown;
}

interface TableAnalysis {
  columns:     ColumnInfo[];
  jsonCol:     string;
  idCols:      string[];
  tsCols:      string[];
  statusCol:   string | null;
  fields:      DetectedField[];
  sample:      Record<string, unknown>[];
  dbType:      "postgres" | "mysql";
}

// ── Arg parsing ───────────────────────────────────────────────────────────────

function parseArgs(args: string[]): InitOptions {
  const opts: Partial<InitOptions> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--db"     && args[i+1]) opts.db     = args[++i]!;
    if (args[i] === "--table"  && args[i+1]) opts.table  = args[++i]!;
    if (args[i] === "--out"    && args[i+1]) opts.out    = args[++i]!;
    if (args[i] === "--router" && args[i+1]) opts.router = args[++i] as "pages" | "app";
    if (args[i] === "--force")               opts.force  = true;
  }
  if (!opts.db)    throw new Error("--db <connection-url> is required");
  if (!opts.table) throw new Error("--table <table-name> is required");
  return opts as InitOptions;
}

// ── DB introspection ──────────────────────────────────────────────────────────

async function introspect(db: string, table: string, dbType: "postgres" | "mysql"): Promise<TableAnalysis> {
  let columns: ColumnInfo[] = [];
  let sample:  Record<string, unknown>[] = [];

  if (dbType === "postgres") {
    const { Client } = await import("pg");
    const client = new Client({ connectionString: db });
    await client.connect();
    try {
      const colRes = await client.query<{ column_name: string; data_type: string; is_nullable: string }>(
        `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
         WHERE table_name = $1 ORDER BY ordinal_position`, [table],
      );
      if (!colRes.rows.length) throw new Error(`Table "${table}" not found`);
      columns = colRes.rows.map((r) => ({ name: r.column_name, type: r.data_type, nullable: r.is_nullable === "YES" }));
      const s = await client.query(`SELECT * FROM "${table}" WHERE data IS NOT NULL LIMIT 5`);
      sample  = s.rows;
    } finally {
      await client.end();
    }
  } else {
    const mysql = await import("mysql2/promise");
    const conn  = await mysql.createConnection(db);
    try {
      const [rows] = await conn.execute<mysql.RowDataPacket[]>(
        `SELECT COLUMN_NAME as column_name, DATA_TYPE as data_type, IS_NULLABLE as is_nullable
         FROM information_schema.COLUMNS WHERE TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [table],
      );
      columns = rows.map((r) => ({ name: r["column_name"] as string, type: r["data_type"] as string, nullable: r["is_nullable"] === "YES" }));
      const [sampleRows] = await conn.execute<mysql.RowDataPacket[]>(`SELECT * FROM \`${table}\` LIMIT 5`);
      sample = sampleRows as Record<string, unknown>[];
    } finally {
      await conn.end();
    }
  }

  return analyzeTable(columns, sample, dbType);
}

function analyzeTable(
  columns: ColumnInfo[],
  sample:  Record<string, unknown>[],
  dbType:  "postgres" | "mysql",
): TableAnalysis {
  // Find JSON column (contains the state blob)
  let jsonCol = "";
  for (const col of columns) {
    const t = col.type.toLowerCase();
    if (t === "jsonb" || t === "json") { jsonCol = col.name; break; }
    // Check if text column contains JSON
    if ((t === "text" || t === "longtext") && !jsonCol) {
      for (const row of sample) {
        const v = row[col.name];
        if (typeof v === "object" && v !== null) { jsonCol = col.name; break; }
      }
    }
  }

  // ID columns (session_id, tenant_id, user_id, etc.)
  const idCols = columns
    .filter((c) => c.name.includes("session") || c.name.includes("tenant") ||
                   c.name.includes("user") || c.name.includes("thread") ||
                   c.name === "id" || c.type.includes("uuid"))
    .map((c) => c.name)
    .slice(0, 3);

  // Timestamp columns
  const tsCols = columns
    .filter((c) => c.type.includes("timestamp") || c.type.includes("datetime") ||
                   c.name.includes("_at") || c.name.includes("_time"))
    .map((c) => c.name);

  // Status column
  const statusCol = columns.find((c) => c.name === "status" || c.name === "state")?.name ?? null;

  // Infer fields from JSON blob
  const fields = inferFields(jsonCol, sample);

  return { columns, jsonCol, idCols, tsCols, statusCol, fields, sample, dbType };
}

// ── Smart field inference ─────────────────────────────────────────────────────

function inferFields(jsonCol: string, sample: Record<string, unknown>[]): DetectedField[] {
  // Find a row with actual JSON data
  const blob = sample.find((r) => {
    const v = r[jsonCol];
    return v && typeof v === "object" && Object.keys(v as object).length > 0;
  })?.[jsonCol] as Record<string, unknown> | undefined;

  if (!blob) return [];

  return Object.entries(blob).map(([key, val]): DetectedField => {
    // Smart detection: is this a message history array?
    const isMessages = isMessageArray(val);

    // Map field name
    const mappedName = isMessages ? "messages" : key;

    // Infer TypeScript type and default
    let tsType   = "unknown";
    let defVal   = "undefined as unknown";
    let reducer: string | undefined;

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
      tsType  = 'Array<{ role: "user" | "assistant"; content: string }>';
      defVal  = "[]";
      reducer = "messagesReducer";
    } else if (Array.isArray(val)) {
      tsType = "unknown[]";
      defVal = "[]";
    } else if (typeof val === "object") {
      // Generate an interface from the sample object
      tsType = generateInlineType(val as Record<string, unknown>);
      defVal = "{}";
    }

    return {
      name:       key,
      mappedName,
      tsType,
      defaultVal: defVal,
      reducer,
      isMessages,
      sample:     val,
    };
  });
}

function isMessageArray(val: unknown): boolean {
  if (!Array.isArray(val) || val.length === 0) return false;
  const first = val[0] as Record<string, unknown>;
  return typeof first === "object" &&
    ("role" in first || "content" in first || "message" in first);
}

function generateInlineType(obj: Record<string, unknown>): string {
  const entries = Object.entries(obj).slice(0, 8).map(([k, v]) => {
    const t = v === null ? "unknown" :
              typeof v === "string"  ? "string"  :
              typeof v === "number"  ? "number"  :
              typeof v === "boolean" ? "boolean" :
              Array.isArray(v)       ? "unknown[]" :
              "Record<string, unknown>";
    return `  ${k}?: ${t}`;
  });
  return `{\n${entries.join(";\n")};\n  [key: string]: unknown\n}`;
}

// ── Code generation ───────────────────────────────────────────────────────────

function pascal(s: string): string {
  return s.split(/[_\-\s]/).map((p) => (p[0]?.toUpperCase() ?? "") + p.slice(1)).join("");
}

function generateStore(table: string, analysis: TableAnalysis): string {
  const { idCols, tsCols, statusCol, jsonCol, fields } = analysis;

  const runIdCol1 = idCols.find((c) => c.includes("session") || c.includes("thread") || c.includes("room")) ?? idCols[0] ?? "id";
  const runIdCol2 = idCols.find((c) => c.includes("tenant") || c.includes("org")   || c.includes("workspace"));
  const updatedAt = tsCols.find((c) => c.includes("updated") || c.includes("modified")) ?? "updated_at";

  // Find the messages field mapping
  const msgField = fields.find((f) => f.isMessages);
  const dbMsgKey = msgField?.name ?? "history";  // what the DB calls it

  const makeRunId = runIdCol2
    ? `static makeRunId(${runIdCol1}: string, ${runIdCol2}: string): RunId {
    return \`\${${runIdCol1}}::\${${runIdCol2}}\` as RunId;
  }
  static parseRunId(runId: RunId): { ${runIdCol1}: string; ${runIdCol2}: string } {
    const parts = String(runId).split("::");
    if (!parts[0] || !parts[1]) throw new Error(\`Invalid RunId: "\${runId}"\`);
    return { ${runIdCol1}: parts[0]!, ${runIdCol2}: parts[1]! };
  }`
    : `static makeRunId(id: string): RunId {
    return id as RunId;
  }
  static parseRunId(runId: RunId): { ${runIdCol1}: string } {
    return { ${runIdCol1}: String(runId) };
  }`;

  const whereFilter = runIdCol2
    ? `.eq("${runIdCol1}", parsed.${runIdCol1}).eq("${runIdCol2}", parsed.${runIdCol2})`
    : `.eq("${runIdCol1}", parsed.${runIdCol1})`;

  const upsertConflict = runIdCol2 ? `${runIdCol1},${runIdCol2}` : runIdCol1;

  // Build the state→DB mapping
  const stateToDb = fields.map((f) => {
    if (f.isMessages) {
      return `      ${f.name}: state["messages"] ?? [],   // messages → ${f.name}`;
    }
    return `      ${f.name}: state["${f.mappedName}"] ?? ${f.defaultVal},`;
  }).join("\n");

  // Build the DB→state mapping
  const dbToState = fields.map((f) => {
    if (f.isMessages) {
      return `      messages: dbData["${f.name}"] ?? [],   // ${f.name} → messages`;
    }
    return `      ${f.mappedName}: dbData["${f.name}"] ?? ${f.defaultVal},`;
  }).join("\n");

  return `// ─────────────────────────────────────────────────────────────────────────────
// Auto-generated by: npx @layerless/cli init --db <url> --table ${table}
// Generated: ${new Date().toISOString().slice(0, 10)}
//
// Drop-in AgentStore for your existing \`${table}\` table.
// Zero schema changes. Zero migrations.
// ─────────────────────────────────────────────────────────────────────────────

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
    console.log(\`[layerless] ✅ Session saved: \${String(runId).split("::")[0]} | \${msgCount} msgs\`);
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
      const rid = ${runIdCol2
        ? `${pascal(table)}Store.makeRunId(r["${runIdCol1}"] as string, r["${runIdCol2}"] as string)`
        : `${pascal(table)}Store.makeRunId(r["${runIdCol1}"] as string)`};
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

function generateState(table: string, fields: DetectedField[]): string {
  const stateFields = fields.map((f) => {
    const reducerLine = f.reducer ? `\n    reducer: ${f.reducer} as any,` : "";
    const comment = f.isMessages
      ? `  // ← renamed from "${f.name}" in DB — Layerless AI executor reads "messages"`
      : `  // ← from ${table}.data.${f.name}`;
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

function generateRoute(table: string, analysis: TableAnalysis, router: "pages" | "app"): string {
  const { idCols } = analysis;
  const runIdCol1 = idCols.find((c) => c.includes("session") || c.includes("thread")) ?? idCols[0] ?? "id";
  const runIdCol2 = idCols.find((c) => c.includes("tenant") || c.includes("org"));

  const makeRunId = runIdCol2
    ? `${pascal(table)}Store.makeRunId(${runIdCol1}, ${runIdCol2})`
    : `${pascal(table)}Store.makeRunId(${runIdCol1})`;

  const bodyDestructure = runIdCol2
    ? `const { message, ${runIdCol1}, ${runIdCol2} } = req.body;`
    : `const { message, ${runIdCol1} } = req.body;`;

  const requiredCheck = runIdCol2
    ? `if (!message || !${runIdCol1} || !${runIdCol2})`
    : `if (!message || !${runIdCol1})`;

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

  // Pages router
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
      // New session — create initial checkpoint
      const initial = createInitialCheckpoint(${pascal(table)}State, {
        runId,
        metadata:     { ${metadataFields} },
        initialState: { messages: [userMsg] },
      });
      await store.set(runId, initial, 0);
    } else {
      // Existing session — append user message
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

function generateAgentTemplate(table: string, fields: DetectedField[]): string {
  return `// layerless/${table}-agent.ts
// Auto-generated by: npx @layerless/cli init --table ${table}
//
// This is your agent definition. Customize the nodes to match your business logic.
// The store and state are already wired — just add your node logic.

import { defineGraph, defineNode, createRunner, createLlmClient, START, END } from "@layerless/core";
import { ${pascal(table)}State } from "./${table}-state";
import { ${pascal(table)}Store } from "./${table}-store";

export function createAgent(supabase: Parameters<typeof ${pascal(table)}Store>[0]["supabase"]) {
  const store = new ${pascal(table)}Store({ supabase });

  // ── Add your nodes here ──────────────────────────────────────────────────

  const mainNode = defineNode<typeof ${pascal(table)}State.__def>("main", {
    type:   "ai",
    model:  process.env.LLM_MODEL ?? "gemini-2.5-flash-preview-04-17",
    system: "You are a helpful assistant.",
    onComplete: async (result) => ({
      response: result.text ?? "",
      messages: [{ role: "assistant" as const, content: result.text ?? "" }],
    }),
  });

  // ── Wire the graph ───────────────────────────────────────────────────────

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

// ── Main ──────────────────────────────────────────────────────────────────────

export async function runInit(args: string[]): Promise<void> {
  let opts: InitOptions;
  try {
    opts = parseArgs(args);
  } catch (err) {
    console.error(kleur.red((err as Error).message));
    console.error("\nUsage: layerless init --db <url> --table <name>");
    process.exit(1);
  }

  const dbType  = opts.db.startsWith("mysql") ? "mysql" : "postgres";
  const outDir  = path.resolve(opts.out ?? "./layerless");
  const router  = opts.router ?? detectRouter();

  console.log(`\n${kleur.bold().cyan("⬡ Layerless")} Schema Auto-Adapter\n`);
  console.log(`  ${kleur.dim("Database:")} ${opts.db.replace(/:[^@]+@/, ":****@")}`);
  console.log(`  ${kleur.dim("Table:")}    ${opts.table}`);
  console.log(`  ${kleur.dim("Router:")}   Next.js ${router} router`);
  console.log(`  ${kleur.dim("Output:")}   ${outDir}\n`);

  // Step 1: Connect + introspect
  process.stdout.write(`  ${kleur.cyan("1/4")} Connecting and reading schema...`);
  let analysis: TableAnalysis;
  try {
    analysis = await introspect(opts.db, opts.table, dbType);
    console.log(kleur.green(" ✓"));
  } catch (err) {
    console.log(kleur.red(" ✗"));
    console.error(`\n${kleur.red("Error:")} ${(err as Error).message}\n`);
    process.exit(1);
  }

  // Step 2: Analyze
  process.stdout.write(`  ${kleur.cyan("2/4")} Analyzing JSON blob structure...`);
  const { jsonCol, idCols, fields } = analysis;

  if (!jsonCol) {
    console.log(kleur.yellow(" ⚠  No JSON column found"));
    process.exit(1);
  }
  console.log(kleur.green(" ✓"));
  console.log(`    ${kleur.dim("→")} State column:  ${kleur.bold(jsonCol)}`);
  console.log(`    ${kleur.dim("→")} ID columns:    ${idCols.join(", ")}`);
  console.log(`    ${kleur.dim("→")} Fields found:  ${fields.map((f) => f.name).join(", ")}`);

  const msgField = fields.find((f) => f.isMessages);
  if (msgField) {
    console.log(`    ${kleur.dim("→")} ${kleur.yellow(`"${msgField.name}"` )} detected as message history → mapped to ${kleur.bold('"messages"')}`);
  }

  // Step 3: Generate files
  process.stdout.write(`  ${kleur.cyan("3/4")} Generating files...`);
  fs.mkdirSync(outDir, { recursive: true });

  const storeFile = generateStore(opts.table, analysis);
  const stateFile = generateState(opts.table, fields);
  const routeFile = generateRoute(opts.table, analysis, router);
  const agentFile = generateAgentTemplate(opts.table, fields);

  const storePath = path.join(outDir, `${opts.table}-store.ts`);
  const statePath = path.join(outDir, `${opts.table}-state.ts`);
  const agentPath = path.join(outDir, `${opts.table}-agent.ts`);

  // Route goes in pages/api or app/api
  const routeDir  = router === "app"
    ? path.resolve("./app/api/chat-layerless")
    : path.resolve("./pages/api");
  const routeName = router === "app" ? "route.ts" : "chat-layerless.js";
  const routePath = path.join(routeDir, routeName);

  fs.writeFileSync(storePath, storeFile, "utf8");
  fs.writeFileSync(statePath, stateFile, "utf8");
  fs.writeFileSync(agentPath, agentFile, "utf8");

  if (!fs.existsSync(routeDir)) fs.mkdirSync(routeDir, { recursive: true });
  if (!fs.existsSync(routePath) || opts.force) {
    fs.writeFileSync(routePath, routeFile, "utf8");
  }

  console.log(kleur.green(" ✓"));

  // Step 4: Install check
  process.stdout.write(`  ${kleur.cyan("4/4")} Checking @layerless/core...`);
  const hasCore = fs.existsSync(path.resolve("./node_modules/@layerless/core"));
  console.log(hasCore ? kleur.green(" ✓ already installed") : kleur.yellow(" ⚠  not installed"));

  // Done
  console.log(`
${kleur.bold().green("✓ Done!")} Generated ${kleur.bold("4 files")}:

  ${kleur.cyan(path.relative(process.cwd(), storePath))}
    → AgentStore adapter — reads/writes your existing ${opts.table} table

  ${kleur.cyan(path.relative(process.cwd(), statePath))}
    → State definition — matches your JSON blob exactly
    ${msgField ? kleur.dim(`  (${msgField.name} → messages, auto-detected)`) : ""}

  ${kleur.cyan(path.relative(process.cwd(), agentPath))}
    → Agent template — customize nodes for your business logic

  ${kleur.cyan(path.relative(process.cwd(), routePath))}
    → Drop-in route handler — zero saveSession() calls

${hasCore ? "" : kleur.yellow("  ⚠  Install core first:\n  npm install @layerless/core\n")}
${kleur.bold("Next steps:")}

  1. ${kleur.dim(`Customize layerless/${opts.table}-agent.ts`)} with your business logic
  2. ${kleur.dim("Set your LLM key:")} ${kleur.cyan("$env:GEMINI_API_KEY = 'AIza...'")}
  3. ${kleur.dim("Test the new route:")} ${kleur.cyan(`curl -X POST /api/chat-layerless -d '{"message": "Hello", "${idCols[0]}": "test-001"}'`)}
  4. Compare with your existing route — responses should match
  5. When ready, rename to your main route

${kleur.dim("Zero schema changes. Zero migrations. Your table stays exactly as it is.")}
`);
}

// ── Auto-detect Next.js router ────────────────────────────────────────────────

function detectRouter(): "pages" | "app" {
  if (fs.existsSync(path.resolve("./app")))   return "app";
  if (fs.existsSync(path.resolve("./pages"))) return "pages";
  return "pages";
}
