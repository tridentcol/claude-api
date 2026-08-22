export type UsageWindow = {
  utilization: number | null; // 0-100
  resetsAt: string | null; // ISO timestamp
};

export type ClaudeAiUsage = {
  mode: "live" | "mock";
  note?: string | null;
  fiveHour: UsageWindow;
  sevenDay: UsageWindow;
  sevenDaySonnet: UsageWindow | null;
  sevenDayOpus: UsageWindow | null;
};
