import type { ClaudeAiUsage } from "@/lib/types";

function resetIn(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

/**
 * Deterministic-ish fake data so the device screen has something to render
 * before a visitor pastes their own claude.ai sessionKey + Org ID. Grows
 * with each poll so the progress bars visibly move during a demo.
 */
export function mockClaudeAiUsage(turn: number): ClaudeAiUsage {
  const fiveHourPct = Math.min(100, 8 + turn * 6);
  const sevenDayPct = Math.min(100, 3 + turn * 2);

  return {
    mode: "mock",
    note: null,
    fiveHour: { utilization: fiveHourPct, resetsAt: resetIn(60) },
    sevenDay: { utilization: sevenDayPct, resetsAt: resetIn(300) },
    sevenDaySonnet: {
      utilization: Math.round(sevenDayPct * 0.4),
      resetsAt: null,
    },
    sevenDayOpus: {
      utilization: Math.round(Math.min(100, sevenDayPct * 0.9)),
      resetsAt: null,
    },
  };
}
