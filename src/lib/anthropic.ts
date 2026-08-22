import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { RateWindow, SessionUsage } from "@/lib/types";

// Per project convention: always Claude Opus 5 unless a caller explicitly
// asks for another model. Keep this as the single source of truth so the
// firmware, the web demo, and the API route never drift from each other.
export const MODEL = "claude-opus-5";

export function hasApiKey(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

let client: Anthropic | null = null;

export function getClient(): Anthropic {
  if (!client) {
    // Reads ANTHROPIC_API_KEY from the environment automatically.
    client = new Anthropic();
  }
  return client;
}

function parseWindow(
  headers: Headers,
  prefix: "requests" | "tokens" | "input-tokens" | "output-tokens",
): RateWindow {
  const limitRaw = headers.get(`anthropic-ratelimit-${prefix}-limit`);
  const remainingRaw = headers.get(`anthropic-ratelimit-${prefix}-remaining`);
  const reset = headers.get(`anthropic-ratelimit-${prefix}-reset`);

  const limit = limitRaw !== null ? Number(limitRaw) : null;
  const remaining = remainingRaw !== null ? Number(remainingRaw) : null;
  const percentUsed =
    limit !== null && limit > 0 && remaining !== null
      ? Math.min(100, Math.max(0, Math.round((1 - remaining / limit) * 100)))
      : null;

  return { limit, remaining, reset, percentUsed };
}

/**
 * Sends one short turn to Claude and reads back both the reply and the
 * `anthropic-ratelimit-*` response headers, which is the only place the API
 * reports how much of the current rate-limit window has been consumed.
 *
 * `userApiKey`, when present, is used to build a one-off client for this
 * single call only — it is never cached, logged, or persisted. This is what
 * lets a visitor test with their own Anthropic key instead of the server's.
 */
export async function callClaudeForSession(
  userMessage: string,
  userApiKey?: string,
): Promise<SessionUsage> {
  const client = userApiKey ? new Anthropic({ apiKey: userApiKey }) : getClient();

  const { data: message, response: raw } = await client.messages
    .create({
      model: MODEL,
      max_tokens: 1024,
      messages: [{ role: "user", content: userMessage }],
    })
    .withResponse();

  const replyBlock = message.content.find((block) => block.type === "text");

  return {
    mode: "live",
    model: message.model,
    reply: replyBlock?.type === "text" ? replyBlock.text : "",
    requestId: raw.headers.get("request-id"),
    usage: {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheCreationInputTokens: message.usage.cache_creation_input_tokens ?? 0,
      cacheReadInputTokens: message.usage.cache_read_input_tokens ?? 0,
    },
    rateLimits: {
      requests: parseWindow(raw.headers, "requests"),
      tokens: parseWindow(raw.headers, "tokens"),
      inputTokens: parseWindow(raw.headers, "input-tokens"),
      outputTokens: parseWindow(raw.headers, "output-tokens"),
    },
    retryAfterSeconds: raw.headers.get("retry-after")
      ? Number(raw.headers.get("retry-after"))
      : null,
  };
}
