import { NextRequest, NextResponse } from "next/server";
import {
  fetchClaudeAiUsage,
  ClaudeAiAuthError,
  ClaudeAiRequestError,
} from "@/lib/claudeAiUsage";
import { mockClaudeAiUsage } from "@/lib/mock";
import { isRateLimited } from "@/lib/rateLimit";

const MAX_SESSION_KEY_LENGTH = 300;
const MAX_ORG_ID_LENGTH = 100;

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  return fwd ? fwd.split(",")[0].trim() : "unknown";
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));

  const turn: number = typeof body.turn === "number" ? body.turn : 0;
  const forceMock: boolean = body.mock === true;
  const sessionKey: string | undefined =
    typeof body.sessionKey === "string" && body.sessionKey.trim().length > 0
      ? body.sessionKey.trim().slice(0, MAX_SESSION_KEY_LENGTH)
      : undefined;
  const orgId: string | undefined =
    typeof body.orgId === "string" && body.orgId.trim().length > 0
      ? body.orgId.trim().slice(0, MAX_ORG_ID_LENGTH)
      : undefined;

  if (forceMock || !sessionKey || !orgId) {
    return NextResponse.json(mockClaudeAiUsage(turn));
  }

  if (isRateLimited(clientIp(req))) {
    return NextResponse.json({
      ...mockClaudeAiUsage(turn),
      note: "Demasiadas solicitudes desde esta red en poco tiempo. Espera un momento y vuelve a intentar.",
    });
  }

  try {
    const result = await fetchClaudeAiUsage(sessionKey, orgId);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ClaudeAiAuthError) {
      return NextResponse.json(
        { error: "authentication", message: error.message },
        { status: 401 },
      );
    }
    if (error instanceof ClaudeAiRequestError) {
      return NextResponse.json(
        { error: "claude_ai_error", message: error.message },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { error: "unknown", message: "Fallo inesperado consultando claude.ai." },
      { status: 500 },
    );
  }
}
