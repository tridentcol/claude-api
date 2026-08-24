import { networkInterfaces } from "os";
import { NextResponse } from "next/server";
import { loadOrCreateMonitorToken } from "@/lib/monitor-token";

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
    // The token hands out /api/hook's shared secret over an otherwise-open
    // endpoint -- fine specifically because this is only ever reached via
    // http://localhost during the SAME trusted browser-tab pairing flow
    // that's about to write it into the device's own storage anyway (see
    // ConnectDeviceButton.tsx's finishDeviceConfig()), not exposed as a
    // way for a LAN device to self-serve the token later.
    { ok: true, ip, port: 3000, token: loadOrCreateMonitorToken() },
    { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Private-Network": "true" } },
  );
}
