import "server-only";
import type { ClaudeAiUsage, UsageWindow } from "@/lib/types";

const usageUrl = (orgId: string) =>
  `https://claude.ai/api/organizations/${encodeURIComponent(orgId)}/usage`;

export class ClaudeAiAuthError extends Error {}

export class ClaudeAiRequestError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function parseWindow(raw: unknown): UsageWindow {
  if (!raw || typeof raw !== "object") {
    return { utilization: null, resetsAt: null };
  }
  const w = raw as Record<string, unknown>;
  return {
    utilization: typeof w.utilization === "number" ? w.utilization : null,
    resetsAt: typeof w.resets_at === "string" ? w.resets_at : null,
  };
}

/**
 * Reads live usage straight from claude.ai's own internal endpoint — the
 * same one the claude.ai web app calls to render its "you're near your
 * limit" banners. This is NOT the official Anthropic API: it's
 * undocumented, unsupported, and can change or be blocked without notice.
 *
 * `sessionKey` is the visitor's own claude.ai session cookie (equivalent to
 * being logged in as them). It's forwarded for this single proxied request
 * only — never logged, cached, or persisted server-side.
 */
export async function fetchClaudeAiUsage(
  sessionKey: string,
  orgId: string,
): Promise<ClaudeAiUsage> {
  const res = await fetch(usageUrl(orgId), {
    headers: {
      Cookie: `sessionKey=${sessionKey}`,
      Accept: "application/json",
    },
    cache: "no-store",
  });

  if (res.status === 401 || res.status === 403) {
    throw new ClaudeAiAuthError(
      "sessionKey inválida, expirada, o no tiene acceso a ese Org ID.",
    );
  }
  if (!res.ok) {
    throw new ClaudeAiRequestError(
      `claude.ai respondió con estado ${res.status}.`,
      res.status,
    );
  }

  const json = await res.json().catch(() => null);
  if (!json || typeof json !== "object") {
    throw new ClaudeAiRequestError(
      "Respuesta inesperada de claude.ai (endpoint no oficial, puede haber cambiado).",
      502,
    );
  }

  return {
    mode: "live",
    fiveHour: parseWindow((json as Record<string, unknown>).five_hour),
    sevenDay: parseWindow((json as Record<string, unknown>).seven_day),
    sevenDaySonnet: (json as Record<string, unknown>).seven_day_sonnet
      ? parseWindow((json as Record<string, unknown>).seven_day_sonnet)
      : null,
    sevenDayOpus: (json as Record<string, unknown>).seven_day_opus
      ? parseWindow((json as Record<string, unknown>).seven_day_opus)
      : null,
  };
}
