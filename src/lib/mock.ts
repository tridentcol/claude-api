import { MODEL } from "@/lib/anthropic";
import type { SessionUsage } from "@/lib/types";

const TOKENS_LIMIT = 2_000_000;
const REQUESTS_LIMIT = 1_000;
const INPUT_LIMIT = 2_000_000;
const OUTPUT_LIMIT = 400_000;

function resetIn(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function window(used: number, limit: number, resetSeconds: number) {
  // Real rate-limit headers round `remaining` to the nearest thousand.
  const remaining = Math.round(Math.max(0, limit - used) / 1000) * 1000;
  return {
    limit,
    remaining,
    reset: resetIn(resetSeconds),
    percentUsed: Math.min(100, Math.round((used / limit) * 100)),
  };
}

/**
 * Deterministic-ish fake data so the device screen has something to render
 * before ANTHROPIC_API_KEY is configured. Grows with each call so the
 * progress bar visibly moves during a demo.
 */
export function mockSessionUsage(
  userMessage: string,
  turn: number,
): SessionUsage {
  const inputTokens = 40 + userMessage.length * 2;
  const outputTokens = 80 + (turn % 5) * 40;
  const usedTokens = Math.min(TOKENS_LIMIT * 0.9, turn * 18_500 + inputTokens);
  const usedRequests = Math.min(REQUESTS_LIMIT * 0.9, turn * 3);

  return {
    mode: "mock",
    model: MODEL,
    reply:
      "(modo demo — configura ANTHROPIC_API_KEY para conectar con la API real de Claude)",
    requestId: null,
    usage: {
      inputTokens,
      outputTokens,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
    rateLimits: {
      requests: window(usedRequests, REQUESTS_LIMIT, 60),
      tokens: window(usedTokens, TOKENS_LIMIT, 60),
      inputTokens: window(usedTokens * 0.83, INPUT_LIMIT, 60),
      outputTokens: window(usedTokens * 0.17, OUTPUT_LIMIT, 60),
    },
    retryAfterSeconds: null,
  };
}
