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
const os = require("os");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.CLAUDE_MONITOR_PORT) || 4317;

// Shared secret so a physical device (or a webpage) has to prove it was
// actually paired with this bridge before it can read live Claude Code
// activity (working directory, commands, file paths...) or inject fake
// status -- without this, anyone else on the same LAN/WiFi could just GET
// or POST http://<your-mac-ip>:4317/api/hook directly. Auto-generated on
// first run into a dotfile both this process and hook-forward.sh (which
// reads it straight off disk, no network round-trip needed) can reach --
// zero manual setup step. src/app/api/hook/route.ts reads/writes the same
// path so the token is identical regardless of which bridge is in use.
const TOKEN_PATH = path.join(os.homedir(), ".claude", "claude-code-monitor-token");

function loadOrCreateToken() {
  try {
    const existing = fs.readFileSync(TOKEN_PATH, "utf8").trim();
    if (existing) return existing;
  } catch {
    // doesn't exist yet -- fall through to generate one
  }
  const token = crypto.randomBytes(24).toString("hex");
  try {
    fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true });
    fs.writeFileSync(TOKEN_PATH, token + "\n", { mode: 0o600 });
  } catch (err) {
    console.error("[claude-code-monitor] couldn't persist auth token:", err.message);
  }
  return token;
}

const AUTH_TOKEN = loadOrCreateToken();

function isAuthorized(req) {
  const header = req.headers["authorization"] || "";
  const match = header.match(/^Bearer (.+)$/);
  return !!match && match[1] === AUTH_TOKEN;
}

// Picks this machine's LAN-facing IPv4 address, the same one a device on the
// same network would use to reach this bridge. Used by /whoami so the
// browser-based flashing flow (src/components/ConnectDeviceButton.tsx) can
// fill in the device's Bridge URL automatically instead of asking the user
// to type their Mac's IP by hand.
function getLanIPv4() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) return iface.address;
    }
  }
  return null;
}

// Keyed by project (falling back to cwd, then a fixed bucket) so multiple
// concurrent Claude Code sessions on this Mac don't clobber each other's
// status -- previously a single global `state` object meant whichever
// session posted last silently overwrote every other session's status for
// every device polling this bridge, with no way to tell them apart even if
// you had more than one physical Buzzy. A device now opts into watching
// one project via ?project=<name> on GET /api/hook (see the firmware's
// "watchProject" setup field); omitting it keeps the old "whichever
// session posted most recently" behavior, so a single-session setup needs
// no changes at all.
const sessions = new Map();
let lastActiveKey = null;
// Sessions from a Claude Code run that's long gone (closed terminal, no
// session_end hook fired for whatever reason) shouldn't accumulate here
// forever -- this is a long-running process by design (see the top-of-file
// comment). Swept opportunistically on every POST, not on a timer.
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function freshState() {
  return {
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
}

// Synthetic response for a requested project with no matching session --
// distinct from every real status so firmware can show something honest
// ("SIN SESION") instead of stale or wrong data from a different project.
function idleState(project) {
  return { ...freshState(), status: "idle", project: project || null };
}

function sessionKey(body) {
  return str(body.project) || str(body.cwd) || "default";
}

function pruneStaleSessions() {
  const now = Date.now();
  for (const [key, s] of sessions) {
    if (now - new Date(s.updatedAt).getTime() > SESSION_TTL_MS) sessions.delete(key);
  }
}

function str(v) {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function applyEvent(body) {
  const type = body.type;
  const key = sessionKey(body);
  const state = sessions.get(key) || freshState();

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
      // Empty, not a hardcoded fallback -- the LCD firmware supplies its
      // own customizable fallback (questionFallbackLabel) when this is
      // blank, so there's one place to change that text, not two.
      state.message = str(body.message) || "";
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
  sessions.set(key, state);
  lastActiveKey = key;
  pruneStaleSessions();
  return true;
}

// GET /api/hook?project=<name> -- a specific session's state, or a
// synthetic "idle" state if that project hasn't posted anything (yet, or
// not recently enough to survive SESSION_TTL_MS). GET /api/hook with no
// filter -- whichever session posted most recently, matching the
// single-global-state behavior from before multi-session support existed.
function currentState(requestedProject) {
  if (requestedProject) {
    return sessions.get(requestedProject) || idleState(requestedProject);
  }
  if (lastActiveKey && sessions.has(lastActiveKey)) return sessions.get(lastActiveKey);
  return freshState();
}

function send(res, code, body) {
  const json = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(json),
    // Only /whoami is actually meant to be fetched from a browser (the
    // flash page, probing http://localhost:PORT/whoami) -- CORS doesn't
    // apply to the ESP32's plain HTTPClient requests against /api/hook, so
    // this is harmless to send unconditionally rather than special-casing.
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Private-Network": "true",
  });
  res.end(json);
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Private-Network": "true",
      "Access-Control-Allow-Methods": "GET",
    });
    return res.end();
  }

  const reqUrl = new URL(req.url, "http://internal");

  if (req.method === "GET" && reqUrl.pathname === "/whoami") {
    const ip = getLanIPv4();
    if (!ip) return send(res, 404, { ok: false, error: "no LAN address found" });
    // The token hands out /api/hook's shared secret over an otherwise-open
    // endpoint -- fine specifically because this is only ever reached via
    // http://localhost during the SAME trusted browser-tab pairing flow
    // that's about to write it into the device's own storage anyway (see
    // ConnectDeviceButton.tsx's finishDeviceConfig()), not exposed as a
    // way for a LAN device to self-serve the token later.
    return send(res, 200, { ok: true, ip, port: PORT, token: AUTH_TOKEN });
  }

  if (req.method === "GET" && reqUrl.pathname === "/api/hook") {
    if (!isAuthorized(req)) return send(res, 401, { ok: false, error: "unauthorized" });
    return send(res, 200, currentState(reqUrl.searchParams.get("project")));
  }

  if (req.method === "POST" && req.url === "/api/hook") {
    if (!isAuthorized(req)) return send(res, 401, { ok: false, error: "unauthorized" });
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

// Every open Claude Code session declares this monitor with "when":
// "always", so with more than one session running, only one instance can
// hold the port at a time -- that's fine, since the whole point of the
// bridge is a single shared instance every session's hook-forward.sh POSTs
// into. Rather than treat losing that race as a failure, keep retrying in
// the background: if the instance currently holding the port ever exits
// (e.g. its session closes), this one automatically claims the port on its
// next attempt and starts serving, with no user action needed.
const PORT_RETRY_MS = 15_000;

function listen() {
  server.listen(PORT, "0.0.0.0");
}

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.log(`[claude-code-monitor] port ${PORT} already in use -- another session's bridge is serving it; will retry every ${PORT_RETRY_MS / 1000}s in case it becomes free`);
    setTimeout(listen, PORT_RETRY_MS);
    return;
  }
  throw err;
});

server.on("listening", () => {
  console.log(`[claude-code-monitor] bridge listening on http://0.0.0.0:${PORT}/api/hook`);
});

listen();
