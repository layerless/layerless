// ─────────────────────────────────────────────────────────────────────────────
// layerless init — Schema Auto-Adapter Generator
//
// Usage:
//   layerless init --db postgres://user:pass@host/db --table sessions
//   layerless init --db mysql://user:pass@host/db    --table chat_sessions
//
// What it does:
//   1. Connects to your database
//   2. Reads the table schema (column names, types)
//   3. Samples 3 rows to understand your JSON blob structure
//   4. Infers the state shape from real data
//   5. Generates a TypeScript store adapter that reads/writes your
//      existing table with ZERO schema changes
// ─────────────────────────────────────────────────────────────────────────────

import path from "node:path";
import fs   from "node:fs";
import kleur from "kleur";

// ── Arg parsing ───────────────────────────────────────────────────────────────

interface InitOptions {
  db:     string;
  table:  string;
  out?:   string;  // output directory, default: ./layerless
}

function parseArgs(args: string[]): InitOptions {
  const opts: Partial<InitOptions> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--db"    && args[i+1]) { opts.db    = args[++i]!; }
    if (args[i] === "--table" && args[i+1]) { opts.table = args[++i]!; }
    if (args[i] === "--out"   && args[i+1]) { opts.out   = args[++i]!; }
  }
  if (!opts.db)    throw new Error("--db <connection-url> is required");
  if (!opts.table) throw new Error("--table <table-name> is required");
  return opts as InitOptions;
}

// ── DB introspection ──────────────────────────────────────────────────────────

interface ColumnInfo {
  name:     string;
  type:     string;
  nullable: boolean;
}

interface TableSchema {
  columns:  ColumnInfo[];
  jsonCols: string[];    // columns that contain JSON blobs
  idCols:   string[];    // columns that look like IDs/keys
  tsCols:   string[];    // timestamp columns
  sample:   Record<string, unknown>[];
}

async function introspectPostgres(url: string, table: string): Promise<TableSchema> {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: url });
  await client.connect();

  try {
    // Get column info
    const colRes = await client.query<{
      column_name: string;
      data_type:   string;
      is_nullable: string;
    }>(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_name = $1
      ORDER BY ordinal_position
    `, [table]);

    if (colRes.rows.length === 0) {
      throw new Error(`Table "${table}" not found in database`);
    }

    const columns: ColumnInfo[] = colRes.rows.map((r) => ({
      name:     r.column_name,
      type:     r.data_type,
      nullable: r.is_nullable === "YES",
    }));

    // Sample 3 rows for JSON inference
    const sampleRes = await client.query(`SELECT * FROM ${table} LIMIT 3`);
    const sample = sampleRes.rows as Record<string, unknown>[];

    return classifyColumns(columns, sample);
  } finally {
    await client.end();
  }
}

async function introspectMySQL(url: string, table: string): Promise<TableSchema> {
  const mysql = await import("mysql2/promise");
  const conn  = await mysql.createConnection(url);

  try {
    const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
      SELECT COLUMN_NAME as column_name,
             DATA_TYPE   as data_type,
             IS_NULLABLE as is_nullable
      FROM information_schema.COLUMNS
      WHERE TABLE_NAME = ?
      ORDER BY ORDINAL_POSITION
    `, [table]);

    if (!rows.length) throw new Error(`Table "${table}" not found`);

    const columns: ColumnInfo[] = rows.map((r) => ({
      name:     r["column_name"] as string,
      type:     r["data_type"]   as string,
      nullable: r["is_nullable"] === "YES",
    }));

    const [sampleRows] = await conn.execute<mysql.RowDataPacket[]>(
      `SELECT * FROM \`${table}\` LIMIT 3`,
    );

    return classifyColumns(columns, sampleRows as Record<string, unknown>[]);
  } finally {
    await conn.end();
  }
}

function classifyColumns(
  columns: ColumnInfo[],
  sample:  Record<string, unknown>[],
): TableSchema {
  const jsonCols: string[] = [];
  const idCols:   string[] = [];
  const tsCols:   string[] = [];

  for (const col of columns) {
    const t = col.type.toLowerCase();

    // JSON columns
    if (t === "jsonb" || t === "json" || t === "text" || t === "longtext") {
      // Check if sample data looks like JSON
      for (const row of sample) {
        const val = row[col.name];
        if (typeof val === "object" && val !== null) {
          jsonCols.push(col.name);
          break;
        }
        if (typeof val === "string" && (val.startsWith("{") || val.startsWith("["))) {
          jsonCols.push(col.name);
          break;
        }
      }
    }

    // ID/key columns
    if (col.name.endsWith("_id") || col.name === "id" ||
        col.name.includes("session") || col.name.includes("tenant") ||
        t.includes("uuid") || t.includes("char")) {
      idCols.push(col.name);
    }

    // Timestamp columns
    if (t.includes("timestamp") || t.includes("datetime") ||
        col.name.includes("_at") || col.name.includes("_time")) {
      tsCols.push(col.name);
    }
  }

  return { columns, jsonCols, idCols, tsCols, sample };
}

// ── JSON blob structure inference ─────────────────────────────────────────────

interface InferredField {
  name:     string;
  type:     string;
  default:  string;
  sample:   unknown;
}

function inferJsonStructure(
  colName: string,
  sample:  Record<string, unknown>[],
): InferredField[] {
  const blob = sample.find((r) => r[colName] != null)?.[colName];
  if (!blob || typeof blob !== "object") return [];

  const obj = blob as Record<string, unknown>;
  return Object.entries(obj).map(([key, val]) => {
    let type    = "unknown";
    let defVal  = "undefined";

    if (val === null)                          { type = "null";    defVal = "null"; }
    else if (typeof val === "string")          { type = "string";  defVal = '""'; }
    else if (typeof val === "number")          { type = "number";  defVal = "0"; }
    else if (typeof val === "boolean")         { type = "boolean"; defVal = "false"; }
    else if (Array.isArray(val))               { type = "array";   defVal = "[]"; }
    else if (typeof val === "object")          { type = "object";  defVal = "{}"; }

    return { name: key, type, default: defVal, sample: val };
  });
}

// ── Code generation ───────────────────────────────────────────────────────────

function generateStoreAdapter(opts: {
  table:   string;
  schema:  TableSchema;
  dbType:  "postgres" | "mysql";
  jsonCol: string;
  idCols:  string[];
  fields:  InferredField[];
}): { storeFile: string; stateFile: string } {

  const { table, schema, dbType, jsonCol, idCols, fields } = opts;

  // Determine run ID composition
  const runIdParts = idCols.filter((c) =>
    c.includes("session") || c.includes("tenant") || c.includes("user")
  ).slice(0, 2);
  const runIdCol1 = runIdParts[0] ?? idCols[0] ?? "id";
  const runIdCol2 = runIdParts[1] ?? null;
  const separator = "::";

  // Find updated_at column for optimistic locking
  const updatedAtCol = schema.tsCols.find((c) =>
    c.includes("updated") || c.includes("modified")
  ) ?? "updated_at";

  // Find status column if exists
  const statusCol = schema.columns.find((c) =>
    c.name === "status" || c.name === "state"
  )?.name;

  // Generate state field definitions
  const stateFields = fields.map((f) => {
    const tsType =
      f.type === "string"  ? "string" :
      f.type === "number"  ? "number" :
      f.type === "boolean" ? "boolean" :
      f.type === "array"   ? "unknown[]" :
      f.type === "object"  ? "Record<string, unknown>" :
      "unknown";

    let reducer = "";
    if (f.name === "history" || f.name === "messages" || f.name === "conversation") {
      reducer = `,\n    reducer: messagesReducer as any,`;
    }

    return `
  /** Inferred from ${table}.${jsonCol}.${f.name} — sample: ${JSON.stringify(f.sample).slice(0, 60)} */
  ${f.name}: {
    type:    "value" as const,
    default: ${f.default} as ${tsType},${reducer}
  },`;
  }).join("");

  // Generate parseRunId based on number of parts
  const makeRunId = runIdCol2
    ? `static makeRunId(${runIdCol1}: string, ${runIdCol2}: string): RunId {
    return \`\${${runIdCol1}}${separator}\${${runIdCol2}}\` as RunId;
  }

  static parseRunId(runId: RunId): { ${runIdCol1}: string; ${runIdCol2}: string } {
    const [a, b] = String(runId).split("${separator}");
    if (!a || !b) throw new Error(\`Invalid RunId: "\${runId}"\`);
    return { ${runIdCol1}: a, ${runIdCol2}: b };
  }`
    : `static makeRunId(id: string): RunId {
    return id as RunId;
  }

  static parseRunId(runId: RunId): { ${runIdCol1}: string } {
    return { ${runIdCol1}: String(runId) };
  }`;

  // Generate get() WHERE clause
  const whereClause = runIdCol2
    ? `.eq("${runIdCol1}", parsed.${runIdCol1}).eq("${runIdCol2}", parsed.${runIdCol2})`
    : `.eq("${runIdCol1}", parsed.${runIdCol1})`;

  // Generate upsert object
  const upsertConflict = runIdCol2
    ? `${runIdCol1},${runIdCol2}`
    : runIdCol1;

  const clientImport = dbType === "postgres"
    ? `import type { SupabaseClient } from "@supabase/supabase-js";`
    : `import type { Connection } from "mysql2/promise";`;

  const clientType = dbType === "postgres" ? "SupabaseClient" : "Connection";

  // ── Store file ──────────────────────────────────────────────────────────────
  const storeFile = `// ─────────────────────────────────────────────────────────────────────────────
// Auto-generated by: layerless init --db <url> --table ${table}
// Generated: ${new Date().toISOString()}
//
// DROP-IN store adapter for your existing \`${table}\` table.
// Zero schema changes required.
// ─────────────────────────────────────────────────────────────────────────────

${clientImport}
import type { AgentStore, AgentCheckpoint, RunId, RunStatus } from "@layerless/core";
import { OptimisticLockError } from "@layerless/core";

export class ${pascal(table)}Store implements AgentStore {
  constructor(
    private readonly client: ${clientType},
    private readonly table = "${table}",
  ) {}

  // ── RunId helpers ────────────────────────────────────────────────────────
  ${makeRunId}

  // ── get ──────────────────────────────────────────────────────────────────
  async get(runId: RunId): Promise<AgentCheckpoint | null> {
    const parsed = ${pascal(table)}Store.parseRunId(runId);

    const { data, error } = await (this.client
      .from(this.table)
      .select("*")
      ${whereClause}
      .maybeSingle() as Promise<{ data: unknown; error: unknown }>);

    if (error) throw new Error(\`${pascal(table)}Store.get: \${JSON.stringify(error)}\`);
    if (!data)  return null;

    return this._toCheckpoint(data as Record<string, unknown>, runId);
  }

  // ── set ──────────────────────────────────────────────────────────────────
  async set(runId: RunId, checkpoint: AgentCheckpoint, expectedVersion: number): Promise<void> {
    const existing = await this.get(runId);
    if (existing !== null) {
      if (existing.meta.version !== expectedVersion) {
        throw new OptimisticLockError(runId, expectedVersion, existing.meta.version);
      }
    } else if (expectedVersion !== 0) {
      throw new OptimisticLockError(runId, expectedVersion, 0);
    }

    const parsed = ${pascal(table)}Store.parseRunId(runId);
    const row: Record<string, unknown> = {
      ...parsed,
      ${jsonCol}: checkpoint.state,
      ${updatedAtCol}: new Date().toISOString(),
      ${statusCol ? `${statusCol}: checkpoint.meta.status === "done" ? "completed" : "active",` : ""}
    };

    const { error } = await (this.client
      .from(this.table)
      .upsert(row, { onConflict: "${upsertConflict}" }) as Promise<{ data: unknown; error: unknown }>);

    if (error) throw new Error(\`${pascal(table)}Store.set: \${JSON.stringify(error)}\`);
  }

  // ── delete ────────────────────────────────────────────────────────────────
  async delete(runId: RunId): Promise<void> {
    const parsed = ${pascal(table)}Store.parseRunId(runId);
    await this.client.from(this.table)
      .update({ ${updatedAtCol}: new Date().toISOString() })
      ${whereClause};
  }

  // ── list ──────────────────────────────────────────────────────────────────
  async list(opts?: { status?: RunStatus; limit?: number }): Promise<{ checkpoints: AgentCheckpoint[] }> {
    const { data } = await (this.client
      .from(this.table)
      .select("*") as Promise<{ data: unknown; error: unknown }>);
    const rows = (data as Record<string, unknown>[]) ?? [];
    return {
      checkpoints: rows.map((r) => {
        const rid = ${runIdCol2
          ? `${pascal(table)}Store.makeRunId(r["${runIdCol1}"] as string, r["${runIdCol2}"] as string)`
          : `${pascal(table)}Store.makeRunId(r["${runIdCol1}"] as string)`};
        return this._toCheckpoint(r, rid);
      }),
    };
  }

  private _toCheckpoint(row: Record<string, unknown>, runId: RunId): AgentCheckpoint {
    const data      = row["${jsonCol}"] as Record<string, unknown> ?? {};
    const updatedAt = new Date(row["${updatedAtCol}"] as string).getTime();
    return {
      runId,
      state:    data,
      meta: {
        version:   updatedAt,
        stepCount: 0,
        tickCount: 1,
        status:    row["${statusCol ?? "status"}"] === "completed" ? "done" : "running",
        createdAt: updatedAt,
        updatedAt,
      },
      metadata: { ...row },
    };
  }
}
`;

  // ── State file ──────────────────────────────────────────────────────────────
  const stateFile = `// ─────────────────────────────────────────────────────────────────────────────
// Auto-generated by: layerless init --db <url> --table ${table}
// Inferred from ${fields.length} fields in ${table}.${jsonCol}
//
// Review and adjust types/defaults as needed.
// ─────────────────────────────────────────────────────────────────────────────

import { defineState, messagesReducer } from "@layerless/core";

export const ${pascal(table)}State = defineState({${stateFields}
});

export type ${pascal(table)}StateType = typeof ${pascal(table)}State;
`;

  return { storeFile, stateFile };
}

// ── pascal case ───────────────────────────────────────────────────────────────

function pascal(s: string): string {
  return s.split(/[_-]/).map((p) => p[0]?.toUpperCase() + p.slice(1)).join("");
}

// ── Main command ──────────────────────────────────────────────────────────────

export async function runInit(args: string[]): Promise<void> {
  let opts: InitOptions;
  try {
    opts = parseArgs(args);
  } catch (err) {
    console.error(kleur.red((err as Error).message));
    console.error(`\nUsage: layerless init --db <url> --table <name>`);
    process.exit(1);
  }

  const outDir = path.resolve(opts.out ?? "./layerless");
  const dbType = opts.db.startsWith("mysql") ? "mysql" : "postgres";

  console.log(`\n${kleur.bold().cyan("⬡ Layerless")} Schema Auto-Adapter\n`);
  console.log(`  ${kleur.dim("Database:")} ${opts.db.replace(/:[^@]+@/, ":****@")}`);
  console.log(`  ${kleur.dim("Table:")}    ${opts.table}`);
  console.log(`  ${kleur.dim("Output:")}   ${outDir}\n`);

  // Step 1: Connect + introspect
  process.stdout.write(`  ${kleur.cyan("1/4")} Connecting to database...`);
  let schema: TableSchema;
  try {
    schema = dbType === "postgres"
      ? await introspectPostgres(opts.db, opts.table)
      : await introspectMySQL(opts.db, opts.table);
    console.log(kleur.green(" ✓"));
  } catch (err) {
    console.log(kleur.red(" ✗"));
    console.error(`\n${kleur.red("Error:")} ${(err as Error).message}`);
    process.exit(1);
  }

  // Step 2: Find JSON column
  process.stdout.write(`  ${kleur.cyan("2/4")} Analyzing schema (${schema.columns.length} columns)...`);
  const jsonCol = schema.jsonCols[0];
  if (!jsonCol) {
    console.log(kleur.yellow(" ⚠"));
    console.warn(`\n${kleur.yellow("Warning:")} No JSON column detected in table "${opts.table}".`);
    console.warn(`  Columns found: ${schema.columns.map((c) => c.name).join(", ")}`);
    console.warn(`  Add --json-col <name> to specify which column holds your state.`);
    process.exit(1);
  }
  console.log(kleur.green(" ✓"));
  console.log(`    ${kleur.dim("→")} State column: ${kleur.bold(jsonCol)} (${dbType === "postgres" ? "JSONB" : "JSON"})`);
  console.log(`    ${kleur.dim("→")} ID columns:   ${schema.idCols.slice(0, 3).join(", ")}`);

  // Step 3: Infer JSON structure
  process.stdout.write(`  ${kleur.cyan("3/4")} Inferring state shape from ${schema.sample.length} sample rows...`);
  const fields = inferJsonStructure(jsonCol, schema.sample);
  console.log(kleur.green(" ✓"));
  if (fields.length > 0) {
    console.log(`    ${kleur.dim("→")} Fields found: ${fields.map((f) => f.name).join(", ")}`);
  } else {
    console.log(`    ${kleur.dim("→")} No sample data — generating empty state`);
  }

  // Step 4: Generate files
  process.stdout.write(`  ${kleur.cyan("4/4")} Generating adapter files...`);

  const runIdCols = schema.idCols.filter((c) =>
    c.includes("session") || c.includes("tenant") || c.includes("user") ||
    c.includes("thread") || c.includes("room")
  ).slice(0, 2);
  const idCols = runIdCols.length > 0 ? runIdCols : schema.idCols.slice(0, 2);

  const { storeFile, stateFile } = generateStoreAdapter({
    table:   opts.table,
    schema,
    dbType,
    jsonCol,
    idCols,
    fields,
  });

  // Write files
  fs.mkdirSync(outDir, { recursive: true });
  const storePath = path.join(outDir, `${opts.table}-store.ts`);
  const statePath = path.join(outDir, `${opts.table}-state.ts`);
  fs.writeFileSync(storePath, storeFile);
  fs.writeFileSync(statePath, stateFile);
  console.log(kleur.green(" ✓"));

  // Done
  console.log(`
${kleur.bold().green("✓ Done!")} Generated 2 files:

  ${kleur.cyan(path.relative(process.cwd(), storePath))}
    → Store adapter — reads/writes your existing ${opts.table} table

  ${kleur.cyan(path.relative(process.cwd(), statePath))}
    → State definition — inferred from your JSON blob

${kleur.bold("Next steps:")}

  1. Review the generated state fields and adjust types
  2. Import the store in your agent:

     ${kleur.dim(`import { ${pascal(opts.table)}Store } from "./layerless/${opts.table}-store";`)}
     ${kleur.dim(`import { ${pascal(opts.table)}State } from "./layerless/${opts.table}-state";`)}

     ${kleur.dim(`const store = new ${pascal(opts.table)}Store(supabase);`)}
     ${kleur.dim(`const agent = createRunner(defineGraph({ id: "agent", state: ${pascal(opts.table)}State })`)}
     ${kleur.dim(`  .compile({ store, tickBudgetMs: 25_000, maxTotalSteps: 20 }));`)}

  3. Zero migrations needed — your table stays exactly as it is.
`);
}
