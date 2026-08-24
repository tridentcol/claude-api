// Probes a local bridge server's /whoami (see claude-code-monitor-plugin/
// scripts/bridge-server.js and src/app/api/whoami/route.ts) for this Mac's
// own LAN IP and bridge auth token. Both endpoints only answer requests
// coming from the same machine, so a non-null result proves this code is
// running on the Mac that has the bridge (or `npm run dev`) active.

export interface LocalBridge {
  ip: string;
  port: number;
  token: string | null;
}

const CANDIDATE_URLS = ["http://localhost:4317/whoami", "http://localhost:3000/api/whoami"];

async function probeWhoami(url: string, timeoutMs: number): Promise<LocalBridge | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    if (typeof data.ip === "string" && typeof data.port === "number") {
      return { ip: data.ip, port: data.port, token: typeof data.token === "string" ? data.token : null };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function findLocalBridge(timeoutMs = 6000): Promise<LocalBridge | null> {
  for (const url of CANDIDATE_URLS) {
    const found = await probeWhoami(url, timeoutMs);
    if (found) return found;
  }
  return null;
}
