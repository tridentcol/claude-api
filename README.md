# claude-api — Claude Session Monitor

Physical device concept: a tiny, WiFi-connected screen that shows how much
of your claude.ai session you've used — the same rolling 5-hour and 7-day
windows the claude.ai web app shows you when you're near your limit. This
repo has two parts:

1. **Web demo** (this Next.js app) — a virtual, in-browser preview of the
   device screen. It proxies to claude.ai's own usage endpoint and shows
   the same numbers claude.ai's UI does.
2. **Firmware** (`/firmware`) — ESP32-based device code (16×2 LCD, OLED, or
   TFT variants) that polls the same `/api/session` endpoint over WiFi and
   draws the same numbers on a real screen.

## ⚠ Not an official Anthropic API

This reads `claude.ai/api/organizations/{orgId}/usage` — an **internal,
undocumented endpoint** the claude.ai web app itself calls to render its
usage banners. It is not part of the public Anthropic API, has no support
guarantee, and can change or be blocked at any time without notice.

The credential it needs is your claude.ai **sessionKey** cookie — this is
equivalent to being logged in as you, not a scoped API key. Never share it
with anyone or anything you don't fully trust. See
[`/probar`](#probar-web) for exactly how to get it, and treat it the same
way you'd treat your claude.ai password.

## Reproducible by anyone — no hardcoded credentials

Nobody's sessionKey lives in this repo or in any firmware binary. Two
independent steps, each person does both for themselves:

1. **Backend**: click **Deploy to Vercel** below to get your own copy of
   the web app. No environment variables or secrets are required — it's a
   stateless proxy that only forwards the sessionKey/Org ID *you* send it,
   per request, and never stores them.
2. **Device**: flash the same firmware (unmodified — no `secrets.h`, no
   recompiling) and configure it from your phone the first time it boots,
   via its own WiFi setup portal, entering your own sessionKey + Org ID.
   See [firmware/README.md § First boot](firmware/README.md#first-boot-the-setup-portal).

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Ftridentcol%2Fclaude-api&project-name=claude-session-monitor&repository-name=claude-session-monitor)

## Web demo

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Without a sessionKey +
Org ID, the page runs in mock mode with simulated numbers so the UI is
inspectable with zero setup.

`POST /api/session` — proxies to `claude.ai/api/organizations/{orgId}/usage`
using the `sessionKey`/`orgId` in the request body, and returns:

- `fiveHour.{utilization,resetsAt}` — % of the rolling 5-hour session window
- `sevenDay.{utilization,resetsAt}` — % of the 7-day window
- `sevenDaySonnet` / `sevenDayOpus` — optional per-model breakdowns, when
  claude.ai includes them

The page renders both percentages as progress bars/big numbers, in three
skins: a 16×2 LCD emulation, a monochrome 128×64 OLED emulation, and a
color 240×240 TFT emulation. See [`/probar`](#probar-web) to get your own
sessionKey and Org ID from your browser's DevTools.

## Deploy (CLI alternative to the button above)

```bash
vercel deploy        # preview
vercel deploy --prod # production
```

## Firmware

See [`firmware/README.md`](firmware/README.md) for the bill of materials,
exact pin wiring, and flashing instructions for all three variants: a 16×2
character LCD MVP, a small monochrome OLED, and a bigger color TFT variant
with a buzzer and two buttons.

## Claude Code Terminal Monitor (a second, separate monitor)

A different feature living in this same repo: instead of claude.ai usage,
this one mirrors a **live local Claude Code terminal session** — working /
ready / needs-you status, project, model, running tool — to the same kind
of physical device, over your LAN. No sessionKey, no claude.ai, no Vercel
involved.

- **Try it in the browser first**: [`/terminal`](http://localhost:3000/terminal)
  (run `npm run dev`, leave the tab open while you work).
- **Flash the physical device from your browser**, no Arduino IDE: see
  [`/flash`](http://localhost:3000/flash) once deployed, or
  [firmware/README.md § Claude Code Terminal Monitor](firmware/README.md#claude-code-terminal-monitor--easiest-setup).
- **Install the bridge as a one-command Claude Code plugin** — no manual
  `~/.claude/settings.json` editing: see
  [`claude-code-monitor-plugin/README.md`](claude-code-monitor-plugin/README.md).

## Stack

Next.js 16 (App Router) · TypeScript · Tailwind CSS
