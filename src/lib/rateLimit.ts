import "server-only";

// Best-effort in-memory rate limit — protects the *server's own* shared
// ANTHROPIC_API_KEY from being drained by anonymous landing-page traffic.
// Does NOT apply when a visitor supplies their own key (that's their spend).
//
// This is intentionally simple, not bulletproof: it lives in one function
// instance's memory, so it resets on cold start and isn't shared across
// concurrent instances. Good enough to stop casual abuse of a demo link;
// not a substitute for real infra (Upstash/Vercel Firewall) at real scale.

const WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS_PER_WINDOW = 10;

const hits = new Map<string, number[]>();

export function isRateLimited(key: string): boolean {
  const now = Date.now();
  const timestamps = (hits.get(key) ?? []).filter(
    (t) => now - t < WINDOW_MS,
  );

  if (timestamps.length >= MAX_REQUESTS_PER_WINDOW) {
    hits.set(key, timestamps);
    return true;
  }

  timestamps.push(now);
  hits.set(key, timestamps);
  return false;
}
