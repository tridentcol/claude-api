import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Shared secret gating src/app/api/hook/route.ts (this file) and
// claude-code-monitor-plugin/scripts/bridge-server.js (its Node
// implementation of the same idea, kept in sync by hand) -- without it,
// anyone else on the same LAN could GET live Claude Code activity or POST
// fake status to either bridge. Stored in a dotfile both this process and
// the plugin's hook-forward.sh (a plain shell script reading it straight
// off disk, no HTTP round-trip needed) can reach, auto-generated on first
// use so there's no manual setup step.
const TOKEN_PATH = path.join(os.homedir(), ".claude", "claude-code-monitor-token");

export function loadOrCreateMonitorToken(): string {
  try {
    const existing = fs.readFileSync(TOKEN_PATH, "utf8").trim();
    if (existing) return existing;
  } catch {
    // doesn't exist yet -- fall through to generate one
  }
  const token = crypto.randomBytes(24).toString("hex");
  fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true });
  fs.writeFileSync(TOKEN_PATH, token + "\n", { mode: 0o600 });
  return token;
}

export function isAuthorized(authorizationHeader: string | null): boolean {
  if (!authorizationHeader) return false;
  const match = authorizationHeader.match(/^Bearer (.+)$/);
  return !!match && match[1] === loadOrCreateMonitorToken();
}
