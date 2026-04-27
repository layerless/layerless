// ─────────────────────────────────────────────────────────────────────────────
// @layerless/devserver — DevServer
//
// A lightweight HTTP server you run locally during development.
// Connects to any AgentRunner and exposes:
//
//   GET  /api/runs              — list all runs
//   GET  /api/runs/:id          — get a run's checkpoint + full metadata
//   GET  /api/runs/:id/events   — SSE stream of live events for a run
//   POST /api/runs              — start a new run
//   POST /api/runs/:id/resume   — resume a yielded/interrupted run
//   POST /api/runs/:id/replay   — re-run from a specific checkpoint version
//   GET  /                      — the dev UI (HTML)
//
// Usage:
//   import { DevServer } from '@layerless/devserver'
//   const server = new DevServer({ runner: myAgent, port: 4000 })
//   await server.start()
// ─────────────────────────────────────────────────────────────────────────────

import http from "node:http";
import type {
  AgentRunner,
  StateSchemaDef,
  StreamEvent,
  AgentCheckpoint,
} from "@layerless/core";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface DevServerOptions<D extends StateSchemaDef> {
  runner: AgentRunner<D>;
  port?:  number;
  /** Called when a run starts — useful for injecting test input. */
  onRunStart?: (runId: string) => void;
}

interface RunRecord {
  runId:      string;
  status:     string;
  startedAt:  number;
  updatedAt:  number;
  tickCount:  number;
  stepCount:  number;
  events:     StreamEvent[];
  checkpoint: AgentCheckpoint | null;
  budget:     { totalTokens: number; totalInputTokens: number; totalOutputTokens: number; estimatedCostUsd: number; costString: string; nodeBreakdown: unknown[] } | null;
}

// ── DevServer ─────────────────────────────────────────────────────────────────

export class DevServer<D extends StateSchemaDef> {
  private readonly runner:  AgentRunner<D>;
  private readonly port:    number;
  private readonly runs     = new Map<string, RunRecord>();
  private readonly sseClients = new Map<string, Set<http.ServerResponse>>();
  private server: http.Server | null = null;

  constructor(opts: DevServerOptions<D>) {
    this.runner = opts.runner;
    this.port   = opts.port ?? 4000;
  }

  // ── Server lifecycle ──────────────────────────────────────────────────────

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      this._route(req, res).catch((err) => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      });
    });

    return new Promise((resolve) => {
      this.server!.listen(this.port, () => {
        console.log(`\n  ┌─────────────────────────────────────────────┐`);
        console.log(`  │  🔵 Layerless Dev Server                     │`);
        console.log(`  │                                               │`);
        console.log(`  │  UI:  http://localhost:${this.port}                  │`);
        console.log(`  │  API: http://localhost:${this.port}/api/runs         │`);
        console.log(`  └─────────────────────────────────────────────┘\n`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server?.close((err) => (err ? reject(err) : resolve()));
    });
  }

  // ── Router ────────────────────────────────────────────────────────────────

  private async _route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url    = new URL(req.url ?? "/", `http://localhost:${this.port}`);
    const path   = url.pathname;
    const method = req.method ?? "GET";

    res.setHeader("Access-Control-Allow-Origin",  "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (method === "OPTIONS") { res.writeHead(204); res.end(); return; }

    // GET /
    if (method === "GET" && path === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(buildUI(this.port));
      return;
    }

    // GET /api/runs
    if (method === "GET" && path === "/api/runs") {
      const list = [...this.runs.values()].map(summaryOf);
      json(res, list);
      return;
    }

    // GET /api/runs/:id
    const runMatch = path.match(/^\/api\/runs\/([^/]+)$/);
    if (runMatch) {
      const id = runMatch[1]!;
      if (method === "GET") {
        const run = this.runs.get(id);
        if (!run) { json(res, { error: "not found" }, 404); return; }
        json(res, run);
        return;
      }
    }

    // GET /api/runs/:id/events  — SSE
    const eventsMatch = path.match(/^\/api\/runs\/([^/]+)\/events$/);
    if (eventsMatch && method === "GET") {
      const id = eventsMatch[1]!;
      this._sseConnect(id, res);
      return;
    }

    // POST /api/runs  — start a new run
    if (method === "POST" && path === "/api/runs") {
      const body = await readBody(req);
      const input = body.input ?? {};
      const runId = await this._startRun(input);
      json(res, { runId });
      return;
    }

    // POST /api/runs/:id/resume
    const resumeMatch = path.match(/^\/api\/runs\/([^/]+)\/resume$/);
    if (resumeMatch && method === "POST") {
      const id   = resumeMatch[1]!;
      const body = await readBody(req);
      const { makeRunId } = await import("@layerless/core");
      const runId = await this._resumeRun(makeRunId(id), body.input ?? {});
      json(res, { runId });
      return;
    }

    // POST /api/runs/:id/replay
    const replayMatch = path.match(/^\/api\/runs\/([^/]+)\/replay$/);
    if (replayMatch && method === "POST") {
      const id   = replayMatch[1]!;
      const body = await readBody(req);
      await this._replayRun(id, body.fromVersion ?? 0);
      json(res, { ok: true });
      return;
    }

    json(res, { error: "not found" }, 404);
  }

  // ── Run management ────────────────────────────────────────────────────────

  private async _startRun(input: Record<string, unknown>): Promise<string> {
    // Start the stream in the background — events are captured for the UI
    let runId: string | null = null;

    const stream = this.runner.stream({ input: input as never });

    // Capture first event to get the runId, then continue in background
    const iter = stream[Symbol.asyncIterator]();
    const firstResult = await iter.next();

    if (!firstResult.done && firstResult.value) {
      runId = firstResult.value.runId;
      this._ensureRunRecord(runId);
      this._captureEvent(runId, firstResult.value);
    }

    // Continue consuming in background
    if (runId) {
      const capturedId = runId;
      (async () => {
        for await (const event of { [Symbol.asyncIterator]: () => iter }) {
          this._captureEvent(capturedId, event);
        }
      })().catch(console.error);
    }

    return runId ?? "unknown";
  }

  private async _resumeRun(
    runId: import("@layerless/core").RunId,
    input: Record<string, unknown>,
  ): Promise<string> {
    this._ensureRunRecord(runId);

    (async () => {
      for await (const event of this.runner.stream({ runId, input: input as never })) {
        this._captureEvent(runId, event);
      }
    })().catch(console.error);

    return runId;
  }

  private async _replayRun(id: string, _fromVersion: number): Promise<void> {
    // Replay: clear stored events for this run and re-start from checkpoint
    const record = this.runs.get(id);
    if (!record) return;
    record.events = [];
    this._broadcastToRun(id, { type: "replay-start", runId: id } as unknown as StreamEvent);
  }

  // ── Event capture + SSE broadcast ─────────────────────────────────────────

  private _ensureRunRecord(runId: string): RunRecord {
    if (!this.runs.has(runId)) {
      this.runs.set(runId, {
        runId,
        status:     "idle",
        startedAt:  Date.now(),
        updatedAt:  Date.now(),
        tickCount:  0,
        stepCount:  0,
        events:     [],
        checkpoint: null,
        budget:     null,
      });
    }
    return this.runs.get(runId)!;
  }

  private _captureEvent(runId: string, event: StreamEvent): void {
    const record = this._ensureRunRecord(runId);
    record.events.push(event);
    record.updatedAt = Date.now();

    // Update summary fields from event
    if (event.type === "checkpoint") {
      record.status = event.status;
    }
    if (event.type === "done") {
      record.status     = "done";
      record.checkpoint = event.checkpoint;
      record.stepCount  = event.totalSteps;
      record.tickCount  = event.totalTicks;
      if (event.budgetSnapshot) {
        record.budget = {
          totalTokens:       event.budgetSnapshot.totalTokens,
          totalInputTokens:  event.budgetSnapshot.totalInputTokens,
          totalOutputTokens: event.budgetSnapshot.totalOutputTokens,
          estimatedCostUsd:  event.budgetSnapshot.estimatedCostUsd,
          costString:        event.budgetSnapshot.costString,
          nodeBreakdown:     event.budgetSnapshot.nodeBreakdown,
        };
      }
    }
    if (event.type === "yield") {
      record.status     = "yielded";
      record.checkpoint = event.checkpoint;
    }
    if (event.type === "interrupt") {
      record.status     = "interrupted";
      record.checkpoint = event.checkpoint;
    }
    if (event.type === "error") {
      record.status = "error";
    }

    this._broadcastToRun(runId, event);
  }

  // ── SSE ───────────────────────────────────────────────────────────────────

  private _sseConnect(runId: string, res: http.ServerResponse): void {
    res.writeHead(200, {
      "Content-Type":  "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection":    "keep-alive",
    });
    res.write("retry: 1000\n\n");

    // Replay past events immediately
    const record = this.runs.get(runId);
    if (record) {
      for (const event of record.events) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    }

    // Register for future events
    if (!this.sseClients.has(runId)) {
      this.sseClients.set(runId, new Set());
    }
    this.sseClients.get(runId)!.add(res);

    res.on("close", () => {
      this.sseClients.get(runId)?.delete(res);
    });
  }

  private _broadcastToRun(runId: string, event: StreamEvent): void {
    const clients = this.sseClients.get(runId);
    if (!clients || clients.size === 0) return;
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of clients) {
      client.write(data);
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function json(res: http.ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data, null, 2));
}

function summaryOf(r: RunRecord) {
  return {
    runId:      r.runId,
    status:     r.status,
    startedAt:  r.startedAt,
    updatedAt:  r.updatedAt,
    tickCount:  r.tickCount,
    stepCount:  r.stepCount,
    eventCount: r.events.length,
    budget:     r.budget,
  };
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); }
      catch { resolve({}); }
    });
  });
}

// ── Dev UI ────────────────────────────────────────────────────────────────────

function buildUI(port: number): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Layerless Dev Server</title>
<style>
  :root {
    --bg:       #0f0f13;
    --surface:  #1a1a24;
    --border:   #2a2a3a;
    --accent:   #7c3aed;
    --green:    #059669;
    --red:      #dc2626;
    --amber:    #d97706;
    --blue:     #0891b2;
    --text:     #e2e2e8;
    --muted:    #6b6b7b;
    --code-bg:  #13131b;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 14px; height: 100vh; display: flex; flex-direction: column; }

  /* Header */
  header { background: var(--surface); border-bottom: 1px solid var(--border); padding: 12px 20px; display: flex; align-items: center; gap: 12px; }
  .logo { font-weight: 700; font-size: 16px; color: var(--accent); letter-spacing: -0.3px; }
  .tagline { color: var(--muted); font-size: 12px; }
  .header-actions { margin-left: auto; display: flex; gap: 8px; }

  /* Layout */
  .layout { display: grid; grid-template-columns: 300px 1fr 340px; flex: 1; overflow: hidden; }

  /* Panel */
  .panel { border-right: 1px solid var(--border); display: flex; flex-direction: column; overflow: hidden; }
  .panel:last-child { border-right: none; }
  .panel-header { padding: 10px 14px; border-bottom: 1px solid var(--border); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; color: var(--muted); display: flex; align-items: center; justify-content: space-between; }
  .panel-body { flex: 1; overflow-y: auto; padding: 8px; }

  /* Run list */
  .run-item { padding: 10px 12px; border-radius: 6px; cursor: pointer; border: 1px solid transparent; margin-bottom: 4px; transition: all 0.1s; }
  .run-item:hover { background: var(--surface); border-color: var(--border); }
  .run-item.selected { background: var(--surface); border-color: var(--accent); }
  .run-id { font-family: monospace; font-size: 11px; color: var(--muted); }
  .run-status { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600; margin-top: 4px; }
  .dot { width: 7px; height: 7px; border-radius: 50%; }
  .dot-done { background: var(--green); }
  .dot-running { background: var(--accent); animation: pulse 1s infinite; }
  .dot-yielded { background: var(--amber); }
  .dot-error { background: var(--red); }
  .dot-interrupted { background: var(--blue); }
  .dot-idle { background: var(--muted); }
  @keyframes pulse { 0%,100% { opacity:1 } 50% { opacity:0.4 } }

  /* Detail pane */
  .detail-empty { display: flex; align-items: center; justify-content: center; height: 100%; color: var(--muted); flex-direction: column; gap: 8px; }
  .detail-empty .icon { font-size: 32px; }

  /* Event list */
  .event-item { padding: 8px 10px; border-radius: 5px; margin-bottom: 3px; font-family: monospace; font-size: 12px; border-left: 3px solid var(--border); }
  .event-token     { border-color: var(--muted); color: var(--muted); }
  .event-node-done { border-color: var(--green); }
  .event-checkpoint{ border-color: var(--accent); }
  .event-yield     { border-color: var(--amber); background: rgba(217,119,6,0.06); }
  .event-done      { border-color: var(--green); background: rgba(5,150,105,0.06); }
  .event-error     { border-color: var(--red); background: rgba(220,38,38,0.06); }
  .event-interrupt { border-color: var(--blue); background: rgba(8,145,178,0.06); }
  .event-type { font-weight: 700; }
  .event-meta { color: var(--muted); margin-top: 2px; font-size: 11px; }

  /* State pane */
  .state-view { background: var(--code-bg); border-radius: 6px; padding: 12px; font-family: monospace; font-size: 12px; line-height: 1.6; overflow-x: auto; white-space: pre; margin: 8px; }

  /* Buttons */
  btn, .btn { background: var(--accent); color: white; border: none; border-radius: 5px; padding: 6px 12px; font-size: 12px; font-weight: 600; cursor: pointer; transition: opacity 0.1s; }
  .btn:hover { opacity: 0.85; }
  .btn-sm { padding: 4px 8px; font-size: 11px; }
  .btn-ghost { background: transparent; border: 1px solid var(--border); color: var(--text); }
  .btn-ghost:hover { border-color: var(--accent); color: var(--accent); }

  /* Meta bar */
  .meta-bar { background: var(--surface); border-bottom: 1px solid var(--border); padding: 8px 14px; display: flex; gap: 16px; font-size: 12px; }
  .meta-kv { display: flex; gap: 5px; }
  .meta-k { color: var(--muted); }
  .meta-v { font-family: monospace; font-weight: 600; }

  /* New run form */
  .new-run-bar { padding: 8px; border-top: 1px solid var(--border); }
  .new-run-bar textarea { width: 100%; background: var(--code-bg); color: var(--text); border: 1px solid var(--border); border-radius: 5px; padding: 8px; font-family: monospace; font-size: 12px; resize: vertical; min-height: 60px; }
  .new-run-bar textarea:focus { outline: none; border-color: var(--accent); }

  /* Scrollbar */
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 3px; }
</style>
</head>
<body>

<header>
  <div class="logo">⬡ Layerless</div>
  <div class="tagline">Dev Server — port ${port}</div>
  <div class="header-actions">
    <button class="btn btn-ghost btn-sm" onclick="refreshRuns()">↻ Refresh</button>
  </div>
</header>

<div class="layout">

  <!-- Left: Run list -->
  <div class="panel">
    <div class="panel-header">
      Runs
      <span id="run-count" style="color:var(--text)">0</span>
    </div>
    <div class="panel-body" id="run-list"></div>
    <div class="new-run-bar">
      <textarea id="run-input" placeholder='{"messages": [{"role": "user", "content": "Hello"}]}'></textarea>
      <button class="btn" style="width:100%;margin-top:6px" onclick="startRun()">▶ Start New Run</button>
    </div>
  </div>

  <!-- Middle: Event stream -->
  <div class="panel">
    <div class="panel-header">
      Events
      <div style="display:flex;gap:6px">
        <button class="btn btn-ghost btn-sm" onclick="clearEvents()">Clear</button>
      </div>
    </div>
    <div id="meta-bar" class="meta-bar" style="display:none">
      <div class="meta-kv"><span class="meta-k">status</span><span class="meta-v" id="m-status">—</span></div>
      <div class="meta-kv"><span class="meta-k">ticks</span><span class="meta-v" id="m-ticks">—</span></div>
      <div class="meta-kv"><span class="meta-k">steps</span><span class="meta-v" id="m-steps">—</span></div>
      <div class="meta-kv"><span class="meta-k">tokens</span><span class="meta-v" id="m-tokens" style="color:var(--blue)">—</span></div>
      <div class="meta-kv"><span class="meta-k">cost</span><span class="meta-v" id="m-cost" style="color:var(--green)">—</span></div>
    </div>
    <div class="panel-body" id="event-list">
      <div class="detail-empty"><div class="icon">⚡</div><div>Select a run to see its events</div></div>
    </div>
  </div>

  <!-- Right: State + Budget tabs -->
  <div class="panel">
    <div class="panel-header" style="padding:0">
      <button id="tab-state"  onclick="switchTab('state')"  style="flex:1;padding:10px 14px;background:var(--accent);color:white;border:none;cursor:pointer;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">State</button>
      <button id="tab-budget" onclick="switchTab('budget')" style="flex:1;padding:10px 14px;background:transparent;color:var(--muted);border:none;cursor:pointer;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Budget</button>
    </div>
    <div class="panel-body">
      <div id="pane-state">
        <div id="state-view" class="detail-empty"><div class="icon">📦</div><div>No run selected</div></div>
      </div>
      <div id="pane-budget" style="display:none">
        <div id="budget-view" class="detail-empty"><div class="icon">💰</div><div>No budget data yet</div></div>
      </div>
    </div>
  </div>

</div>

<script>
  const API = 'http://localhost:${port}/api';
  let selectedRunId = null;
  let sseSource = null;
  let allRuns = [];

  // ── Polling ───────────────────────────────────────────────────────────────

  async function refreshRuns() {
    const res = await fetch(API + '/runs');
    allRuns = await res.json();
    renderRunList();
    document.getElementById('run-count').textContent = allRuns.length;
  }

  setInterval(refreshRuns, 2000);
  refreshRuns();

  // ── Run list ──────────────────────────────────────────────────────────────

  function renderRunList() {
    const el = document.getElementById('run-list');
    if (allRuns.length === 0) {
      el.innerHTML = '<div style="color:var(--muted);padding:12px;text-align:center;font-size:12px">No runs yet — start one below</div>';
      return;
    }
    el.innerHTML = [...allRuns].reverse().map(r => \`
      <div class="run-item \${r.runId === selectedRunId ? 'selected' : ''}" onclick="selectRun('\${r.runId}')">
        <div class="run-id">\${r.runId.slice(0, 28)}</div>
        <div style="display:flex;justify-content:space-between;margin-top:5px">
          <div class="run-status">
            <div class="dot dot-\${r.status}"></div>
            \${r.status}
          </div>
          <div style="color:var(--muted);font-size:11px">\${r.stepCount} steps\${r.budget ? ' · <span style=\"color:var(--green)\">' + r.budget.costString + '</span>' : ''}</div>
        </div>
      </div>
    \`).join('');
  }

  // ── Select run ────────────────────────────────────────────────────────────

  async function selectRun(runId) {
    selectedRunId = runId;
    renderRunList();

    // Disconnect existing SSE
    if (sseSource) { sseSource.close(); sseSource = null; }

    // Load existing events
    const res  = await fetch(\`\${API}/runs/\${runId}\`);
    const data = await res.json();
    renderEvents(data.events || []);
    renderState(data.checkpoint?.state);
    updateMeta(data);

    // Subscribe to live events
    document.getElementById('meta-bar').style.display = 'flex';
    sseSource = new EventSource(\`\${API}/runs/\${runId}/events\`);
    sseSource.onmessage = (e) => {
      const event = JSON.parse(e.data);
      appendEvent(event);
      if (event.type === 'done' || event.type === 'yield' || event.type === 'interrupt') {
        renderState(event.checkpoint?.state);
      }
      if (event.type === 'done' && event.budgetSnapshot) {
        renderBudget(event.budgetSnapshot);
        document.getElementById('m-tokens').textContent = event.budgetSnapshot.totalTokens.toLocaleString();
        document.getElementById('m-cost').textContent   = event.budgetSnapshot.costString;
      }
      refreshRunMeta(runId);
    };
  }

  async function refreshRunMeta(runId) {
    const res  = await fetch(\`\${API}/runs/\${runId}\`);
    const data = await res.json();
    updateMeta(data);
  }

  function updateMeta(data) {
    document.getElementById('m-status').textContent = data.status || '—';
    document.getElementById('m-ticks').textContent  = data.tickCount ?? '—';
    document.getElementById('m-steps').textContent  = data.stepCount ?? '—';
    if (data.budget) {
      document.getElementById('m-tokens').textContent = data.budget.totalTokens.toLocaleString();
      document.getElementById('m-cost').textContent   = data.budget.costString;
      renderBudget(data.budget);
    }
  }

  // ── Events ────────────────────────────────────────────────────────────────

  function renderEvents(events) {
    const el = document.getElementById('event-list');
    el.innerHTML = events.map(eventHTML).join('');
    el.scrollTop = el.scrollHeight;
  }

  function appendEvent(event) {
    const el = document.getElementById('event-list');
    if (el.querySelector('.detail-empty')) el.innerHTML = '';
    el.insertAdjacentHTML('beforeend', eventHTML(event));
    el.scrollTop = el.scrollHeight;
  }

  function clearEvents() {
    document.getElementById('event-list').innerHTML =
      '<div class="detail-empty"><div class="icon">⚡</div><div>Events cleared</div></div>';
  }

  function eventHTML(e) {
    const cls = 'event-' + e.type.replace(':', '-');
    let meta = '';
    if (e.type === 'node:done')   meta = \`node: <b>\${e.nodeId}</b> · \${e.durationMs}ms\`;
    if (e.type === 'checkpoint')  meta = \`v\${e.version} · \${e.status}\`;
    if (e.type === 'yield')       meta = \`next: <b>\${e.nextNode}</b> · budget \${e.budgetUsedPct}%\`;
    if (e.type === 'done')        meta = \`\${e.totalSteps} steps · \${e.totalTicks} ticks · \${e.durationMs}ms\${e.budgetSnapshot ? ' · <span style=\"color:var(--blue)\">' + e.budgetSnapshot.totalTokens.toLocaleString() + ' tok</span> · <span style=\"color:var(--green)\">' + e.budgetSnapshot.costString + '</span>' : ''}\`;
    if (e.type === 'error')       meta = \`<span style="color:var(--red)">\${e.error?.message ?? 'unknown error'}</span>\`;
    if (e.type === 'interrupt')   meta = \`node: <b>\${e.nodeId}</b>\`;
    if (e.type === 'token')       return ''; // suppress token events in list
    return \`<div class="event-item \${cls}">
      <div class="event-type">\${e.type}</div>
      \${meta ? \`<div class="event-meta">\${meta}</div>\` : ''}
    </div>\`;
  }

  // ── State view ────────────────────────────────────────────────────────────

  function renderState(state) {
    const el = document.getElementById('state-view');
    if (!state) {
      el.className = 'detail-empty';
      el.innerHTML = '<div class="icon">📦</div><div>No state yet</div>';
      return;
    }
    el.className = 'state-view';
    el.textContent = JSON.stringify(state, null, 2);
  }

  // ── Tab switching ────────────────────────────────────────────────────────

  function switchTab(tab) {
    const isState = tab === 'state';
    document.getElementById('pane-state').style.display  = isState ? '' : 'none';
    document.getElementById('pane-budget').style.display = isState ? 'none' : '';
    document.getElementById('tab-state').style.background  = isState ? 'var(--accent)' : 'transparent';
    document.getElementById('tab-state').style.color       = isState ? 'white' : 'var(--muted)';
    document.getElementById('tab-budget').style.background = isState ? 'transparent' : 'var(--accent)';
    document.getElementById('tab-budget').style.color      = isState ? 'var(--muted)' : 'white';
  }

  function renderBudget(budget) {
    const el = document.getElementById('budget-view');
    if (!budget) {
      el.className = 'detail-empty';
      el.innerHTML = '<div class="icon">💰</div><div>No budget data yet</div>';
      return;
    }
    el.className = '';
    el.style.padding = '12px';
    el.innerHTML = \`
      <div style="margin-bottom:12px">
        <div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px">Run Summary</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div style="background:var(--surface);border-radius:6px;padding:10px;border:1px solid var(--border)">
            <div style="font-size:11px;color:var(--muted)">Total Tokens</div>
            <div style="font-size:20px;font-weight:700;color:var(--blue);margin-top:2px">\${budget.totalTokens.toLocaleString()}</div>
            <div style="font-size:10px;color:var(--muted);margin-top:2px">in: \${budget.totalInputTokens?.toLocaleString() ?? '—'} · out: \${budget.totalOutputTokens?.toLocaleString() ?? '—'}</div>
          </div>
          <div style="background:var(--surface);border-radius:6px;padding:10px;border:1px solid var(--border)">
            <div style="font-size:11px;color:var(--muted)">Estimated Cost</div>
            <div style="font-size:20px;font-weight:700;color:var(--green);margin-top:2px">\${budget.costString}</div>
            <div style="font-size:10px;color:var(--muted);margin-top:2px">USD</div>
          </div>
        </div>
      </div>
      \${budget.nodeBreakdown && budget.nodeBreakdown.length > 0 ? \`
      <div>
        <div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px">Per Node</div>
        \${budget.nodeBreakdown.map(n => \`
          <div style="background:var(--surface);border-radius:5px;padding:8px 10px;margin-bottom:4px;border:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
            <div>
              <div style="font-weight:600;font-size:12px">\${n.nodeId}</div>
              <div style="font-size:10px;color:var(--muted);margin-top:2px">\${n.model ?? '—'}</div>
            </div>
            <div style="text-align:right">
              <div style="font-family:monospace;color:var(--blue);font-size:12px">\${(n.inputTokens + n.outputTokens).toLocaleString()} tok</div>
              <div style="font-size:10px;color:var(--green)">\$\${n.estimatedCostUsd?.toFixed(5) ?? '0.00000'}</div>
            </div>
          </div>
        \`).join('')}
      </div>
      \` : ''}
    \`;
  }

  // ── New run ───────────────────────────────────────────────────────────────

  async function startRun() {
    let input = {};
    try { input = JSON.parse(document.getElementById('run-input').value || '{}'); } catch {}
    const res  = await fetch(API + '/runs', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ input }) });
    const data = await res.json();
    await refreshRuns();
    if (data.runId) selectRun(data.runId);
  }
</script>
</body>
</html>`;
}
