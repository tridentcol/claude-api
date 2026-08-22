#!/usr/bin/env node
// Claude Code Monitor — standalone bridge server. No dependencies (pure
// Node `http`), so installing the plugin needs no `npm install` step.
//
// Started automatically by monitors/monitors.json whenever Claude Code is
// running. The hook scripts in this same plugin POST live session events
// here; an external device (or a webpage) on the same LAN polls GET to
// mirror that state.
//
//   GET  /api/hook  -> current status JSON
//   POST /api/hook  -> hooks push one event here (see scripts/hook-forward.sh)
//
// Same JSON shape as the claude-api repo's own src/app/api/hook/route.ts,
// so existing firmware (firmware/lcd1602-esp32c3/arduino-ide/
// ClaudeCodeMonitorLCD) works against either one unchanged -- just point
// its "Bridge URL" at this server's host:port instead.

const http = require("http");

const PORT = Number(process.env.CLAUDE_MONITOR_PORT) || 4317;

const state = {
  status: "working",
  sessionId: null,
  project: null,
  cwd: null,
  model: null,
  contextUsedPercent: null,
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
  currentTool: null,
  toolDetail: null,
  lastToolFailed: false,
  message: null,
  updatedAt: new Date().toISOString(),
};

function str(v) {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function applyEvent(body) {
  const type = body.type;

  if (str(body.sessionId)) state.sessionId = str(body.sessionId);
  if (str(body.project)) state.project = str(body.project);
  if (str(body.cwd)) state.cwd = str(body.cwd);

  switch (type) {
    case "status":
      if (str(body.model)) state.model = str(body.model);
      if (num(body.contextUsedPercent) !== null) state.contextUsedPercent = num(body.contextUsedPercent);
      if (num(body.inputTokens) !== null) state.inputTokens = num(body.inputTokens);
      if (num(body.outputTokens) !== null) state.outputTokens = num(body.outputTokens);
      if (num(body.costUsd) !== null) state.costUsd = num(body.costUsd);
      break;
    case "session_start":
      state.status = "working";
      state.currentTool = null;
      state.toolDetail = null;
      state.lastToolFailed = false;
      state.message = null;
      if (str(body.model)) state.model = str(body.model);
      break;
    case "session_end":
      state.status = "ended";
      state.currentTool = null;
      state.toolDetail = null;
      state.message = null;
      break;
    case "working":
      state.status = "working";
      state.currentTool = null;
      state.toolDetail = null;
      state.lastToolFailed = false;
      state.message = null;
      break;
    case "tool_start":
      state.status = "working";
      state.currentTool = str(body.tool);
      state.toolDetail = str(body.toolDetail);
      break;
    case "tool_end":
      state.currentTool = null;
      state.toolDetail = null;
      break;
    case "tool_failed":
      state.currentTool = null;
      state.toolDetail = null;
      state.lastToolFailed = true;
      break;
    case "compacting":
      state.status = "compacting";
      break;
    case "compacted":
      state.status = "working";
      break;
    case "question":
      state.status = "question";
      state.message = str(body.message) || "Claude necesita tu atención";
      break;
    case "ready":
      state.status = "ready";
      state.currentTool = null;
      state.toolDetail = null;
      state.message = null;
      break;
    default:
      return false;
  }

  state.updatedAt = new Date().toISOString();
  return true;
}

function send(res, code, body) {
  const json = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(json),
  });
  res.end(json);
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/api/hook") {
    return send(res, 200, state);
  }

  if (req.method === "POST" && req.url === "/api/hook") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy(); // guard against a runaway body
    });
    req.on("end", () => {
      let parsed;
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        return send(res, 400, { ok: false, error: "invalid json" });
      }
      const ok = applyEvent(parsed);
      send(res, ok ? 200 : 400, { ok });
    });
    return;
  }

  send(res, 404, { ok: false, error: "not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[claude-code-monitor] bridge listening on http://0.0.0.0:${PORT}/api/hook`);
});
