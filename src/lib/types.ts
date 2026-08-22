export type RateWindow = {
  limit: number | null;
  remaining: number | null;
  reset: string | null;
  percentUsed: number | null;
};

export type SessionUsage = {
  mode: "live" | "mock";
  model: string;
  reply: string;
  requestId: string | null;
  note?: string | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheCreationInputTokens: number;
    cacheReadInputTokens: number;
  };
  rateLimits: {
    requests: RateWindow;
    tokens: RateWindow;
    inputTokens: RateWindow;
    outputTokens: RateWindow;
  };
  retryAfterSeconds: number | null;
};
