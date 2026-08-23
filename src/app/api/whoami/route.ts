import { networkInterfaces } from "os";
import { NextResponse } from "next/server";

// Mirrors the plugin bridge's /whoami (claude-code-monitor-plugin/scripts/
// bridge-server.js) for people running `npm run dev` instead of the plugin.
// The flash page only ever calls this via http://localhost:3000/api/whoami
// -- never the public deployment -- but guard it anyway: on Vercel this
// would report the serverless function's own network interfaces, not the
// visitor's machine, which is meaningless and not worth exposing.
function getLanIPv4(): string | null {
  const interfaces = networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  return null;
}

export async function GET() {
  if (process.env.VERCEL) {
    return NextResponse.json({ ok: false, error: "not available" }, { status: 404 });
  }
  const ip = getLanIPv4();
  if (!ip) {
    return NextResponse.json({ ok: false, error: "no LAN address found" }, { status: 404 });
  }
  return NextResponse.json(
    { ok: true, ip, port: 3000 },
    { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Private-Network": "true" } },
  );
}
