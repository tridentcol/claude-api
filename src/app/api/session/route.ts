import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { callClaudeForSession, hasApiKey } from "@/lib/anthropic";
import { mockSessionUsage } from "@/lib/mock";
import { isRateLimited } from "@/lib/rateLimit";

const MAX_MESSAGE_LENGTH = 2000;
const MAX_API_KEY_LENGTH = 300;

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  return fwd ? fwd.split(",")[0].trim() : "unknown";
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));

  const message: string =
    typeof body.message === "string" && body.message.trim().length > 0
      ? body.message.trim().slice(0, MAX_MESSAGE_LENGTH)
      : "Responde solo con 'ok'.";
  const turn: number = typeof body.turn === "number" ? body.turn : 0;
  const forceMock: boolean = body.mock === true;
  const userApiKey: string | undefined =
    typeof body.apiKey === "string" && body.apiKey.trim().length > 0
      ? body.apiKey.trim().slice(0, MAX_API_KEY_LENGTH)
      : undefined;

  if (forceMock) {
    return NextResponse.json(mockSessionUsage(message, turn));
  }

  // No visitor-supplied key: falling back to the server's own shared key
  // (if configured) means anonymous landing-page traffic could drain it,
  // so it's rate-limited per IP. A visitor's own key is their own spend —
  // never limited here.
  if (!userApiKey) {
    if (!hasApiKey()) {
      return NextResponse.json(mockSessionUsage(message, turn));
    }
    if (isRateLimited(clientIp(req))) {
      return NextResponse.json({
        ...mockSessionUsage(message, turn),
        note: "Límite de la key compartida de demo alcanzado. Usa tu propia Anthropic API key arriba para seguir probando en vivo.",
      });
    }
  }

  try {
    const result = await callClaudeForSession(message, userApiKey);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) {
      return NextResponse.json(
        { error: "rate_limited", message: error.message },
        { status: 429 },
      );
    }
    if (error instanceof Anthropic.AuthenticationError) {
      return NextResponse.json(
        {
          error: "authentication",
          message: userApiKey
            ? "Esa API key no es válida."
            : "ANTHROPIC_API_KEY del servidor inválida.",
        },
        { status: 401 },
      );
    }
    if (error instanceof Anthropic.APIError) {
      return NextResponse.json(
        { error: "api_error", message: error.message },
        { status: error.status ?? 500 },
      );
    }
    return NextResponse.json(
      { error: "unknown", message: "Fallo inesperado al llamar a Claude." },
      { status: 500 },
    );
  }
}
