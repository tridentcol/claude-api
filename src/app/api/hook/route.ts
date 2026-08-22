import { NextRequest, NextResponse } from "next/server";

// Local-only bridge: Claude Code hooks (statusLine/Stop/Notification/
// UserPromptSubmit, configured in ~/.claude/settings.json) POST here as
// they fire during a terminal session on this machine. The /terminal page
// polls GET to mirror that state live. In-memory only — restarting `npm
// run dev` resets it, and this is meant to run locally, not on the public
// Vercel deployment (anyone hitting a public deploy could read/spoof it).

type CodeStatus = {
  status: "working" | "ready" | "question";
  model: string | null;
  contextUsedPercent: number | null;
  costUsd: number | null;
  message: string | null;
  updatedAt: string;
};

const state: CodeStatus = {
  status: "working",
  model: null,
  contextUsedPercent: null,
  costUsd: null,
  message: null,
  updatedAt: new Date().toISOString(),
};

export async function GET() {
  return NextResponse.json(state);
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const type = body.type;

  if (type === "status") {
    if (typeof body.model === "string") state.model = body.model;
    if (typeof body.contextUsedPercent === "number") {
      state.contextUsedPercent = body.contextUsedPercent;
    }
    if (typeof body.costUsd === "number") state.costUsd = body.costUsd;
  } else if (type === "ready") {
    state.status = "ready";
    state.message = null;
  } else if (type === "question") {
    state.status = "question";
    state.message =
      typeof body.message === "string" ? body.message : "Claude necesita tu atención";
  } else if (type === "working") {
    state.status = "working";
    state.message = null;
  } else {
    return NextResponse.json({ ok: false, error: "unknown type" }, { status: 400 });
  }

  state.updatedAt = new Date().toISOString();
  return NextResponse.json({ ok: true });
}
