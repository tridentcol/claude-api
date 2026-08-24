import { NextRequest, NextResponse } from "next/server";
import { isAuthorized } from "@/lib/monitor-token";

// Local-only bridge: Claude Code hooks (statusLine + SessionStart/SessionEnd/
// UserPromptSubmit/PreToolUse/PostToolUse/PostToolUseFailure/PreCompact/
// PostCompact/PermissionRequest/Notification/Stop, configured in
// ~/.claude/settings.json) POST here as they fire during a terminal session
// on this machine. The /terminal page polls GET to mirror that state live.
// In-memory only — restarting `npm run dev` resets it, and this is meant to
// run locally, not on the public Vercel deployment (anyone hitting a public
// deploy could read/spoof it).

type CodeStatus = {
  // "idle" is synthetic -- never set by a hook event, only returned by
  // currentState() for a ?project= filter with no matching session.
  status: "working" | "ready" | "question" | "compacting" | "ended" | "idle";
  sessionId: string | null;
  project: string | null;
  cwd: string | null;
  model: string | null;
  contextUsedPercent: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  currentTool: string | null;
  toolDetail: string | null;
  lastToolFailed: boolean;
  message: string | null;
  updatedAt: string;
};

// Keyed by project (falling back to cwd, then a fixed bucket) so multiple
// concurrent Claude Code sessions on this Mac don't clobber each other's
// status -- previously a single global `state` object meant whichever
// session posted last silently overwrote every other session's status for
// every device polling this route, with no way to tell them apart even
// with more than one physical Buzzy. A device opts into watching one
// project via ?project=<name> on GET; omitting it keeps the old "whichever
// session posted most recently" behavior, so a single-session setup needs
// no changes at all. Same logic as claude-code-monitor-plugin/scripts/
// bridge-server.js -- keep both in sync.
const sessions = new Map<string, CodeStatus>();
let lastActiveKey: string | null = null;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function freshState(): CodeStatus {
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
function idleState(project: string | null): CodeStatus {
  return { ...freshState(), status: "idle", project };
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function sessionKey(body: Record<string, unknown>): string {
  return str(body.project) ?? str(body.cwd) ?? "default";
}

function pruneStaleSessions() {
  const now = Date.now();
  for (const [key, s] of sessions) {
    if (now - new Date(s.updatedAt).getTime() > SESSION_TTL_MS) sessions.delete(key);
  }
}

function currentState(requestedProject: string | null): CodeStatus {
  if (requestedProject) {
    return sessions.get(requestedProject) ?? idleState(requestedProject);
  }
  if (lastActiveKey && sessions.has(lastActiveKey)) return sessions.get(lastActiveKey)!;
  return freshState();
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req.headers.get("authorization"))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const requestedProject = req.nextUrl.searchParams.get("project");
  return NextResponse.json(currentState(requestedProject));
}

export async function POST(req: NextRequest) {
  if (!isAuthorized(req.headers.get("authorization"))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const type = body.type;
  const key = sessionKey(body);
  const state = sessions.get(key) ?? freshState();

  // Fields common to most hook events — apply whenever present, regardless
  // of type, so every event keeps project/session identity fresh.
  if (str(body.sessionId)) state.sessionId = str(body.sessionId);
  if (str(body.project)) state.project = str(body.project);
  if (str(body.cwd)) state.cwd = str(body.cwd);

  switch (type) {
    case "status": // statusLine — fires continuously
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

    case "working": // UserPromptSubmit
      state.status = "working";
      state.currentTool = null;
      state.toolDetail = null;
      state.lastToolFailed = false;
      state.message = null;
      break;

    case "tool_start": // PreToolUse
      state.status = "working";
      state.currentTool = str(body.tool);
      state.toolDetail = str(body.toolDetail);
      break;

    case "tool_end": // PostToolUse
      state.currentTool = null;
      state.toolDetail = null;
      break;

    case "tool_failed": // PostToolUseFailure
      state.currentTool = null;
      state.toolDetail = null;
      state.lastToolFailed = true;
      break;

    case "compacting": // PreCompact
      state.status = "compacting";
      break;

    case "compacted": // PostCompact
      state.status = "working";
      break;

    case "question": // PermissionRequest / Notification
      state.status = "question";
      // Empty, not a hardcoded Spanish fallback -- the LCD firmware supplies
      // its own customizable fallback (questionFallbackLabel) when this is
      // blank, so there's one place to change that text, not two.
      state.message = str(body.message) ?? "";
      break;

    case "ready": // Stop
      state.status = "ready";
      state.currentTool = null;
      state.toolDetail = null;
      state.message = null;
      break;

    default:
      return NextResponse.json({ ok: false, error: "unknown type" }, { status: 400 });
  }

  state.updatedAt = new Date().toISOString();
  sessions.set(key, state);
  lastActiveKey = key;
  pruneStaleSessions();
  return NextResponse.json({ ok: true });
}
