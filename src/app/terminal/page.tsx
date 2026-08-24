import { loadOrCreateMonitorToken } from "@/lib/monitor-token";
import TerminalStatusClient from "./TerminalStatusClient";

// Without this, Next.js prerenders this page as static HTML at build time
// (it has no other dynamic API forcing per-request rendering) -- baking
// whatever loadOrCreateMonitorToken() returns at BUILD time into a static
// file, served identically to every request after. Forcing dynamic
// rendering makes sure it's read fresh (matching whatever the actual
// token file on disk says right now) every time the page loads.
export const dynamic = "force-dynamic";

// Server Component wrapper: reads the shared bridge token off disk (see
// monitor-token.ts) so the client component below can send it as the
// Authorization header /api/hook now requires, without ever exposing an
// endpoint that hands the token to just anyone who asks. Guarded the same
// way src/app/api/whoami/route.ts is -- this page only ever makes sense
// against a local `npm run dev` bridge, and calling fs.writeFileSync from
// a Vercel serverless function (loadOrCreateMonitorToken()'s fallback path
// when the token file doesn't exist yet) would either fail outright or
// write to a throwaway filesystem that resets every cold start.
export default function TerminalStatusPage() {
  const token = process.env.VERCEL ? "" : loadOrCreateMonitorToken();
  return <TerminalStatusClient token={token} />;
}
