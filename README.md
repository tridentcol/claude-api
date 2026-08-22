# claude-api — Claude Session Monitor

Physical device concept: a tiny, WiFi-connected screen that shows how much
of the current Claude API rate-limit window a session has consumed. This
repo has two parts:

1. **Web demo** (this Next.js app) — a virtual, in-browser preview of the
   device screen. It makes real calls to `client.messages.create` and reads
   the `anthropic-ratelimit-*` response headers, the only place the API
   reports current rate-limit consumption.
2. **Firmware** (`/firmware`) — ESP32-based device code (16×2 LCD, OLED, or
   TFT variants) that polls the same `/api/session` endpoint over WiFi and
   draws the same numbers on a real screen.

## Reproducible by anyone — no hardcoded API key or WiFi

Nobody's credentials live in this repo or in any firmware binary. Two
independent steps, each person does both for themselves:

1. **Backend**: click **Deploy to Vercel** below to get your own copy of
   the web app, with your own `ANTHROPIC_API_KEY` as a private environment
   variable on your own Vercel project. Your key never touches anyone
   else's server, and it's never sent to or stored on the physical device.
2. **Device**: flash the same firmware (unmodified — no `secrets.h`, no
   recompiling) and configure it from your phone the first time it boots,
   via its own WiFi setup portal. See
   [firmware/README.md § First boot](firmware/README.md#first-boot-the-setup-portal).

That's the whole model: your Vercel deployment holds your Anthropic key;
your device only knows your WiFi password and the URL of your deployment,
both entered by you, on your device, never checked into any file.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Ftridentcol%2Fclaude-api&env=ANTHROPIC_API_KEY&envDescription=Anthropic%20API%20key%20used%20by%20the%20Claude%20Session%20Monitor%20demo&envLink=https%3A%2F%2Fplatform.claude.com%2Fsettings%2Fkeys&project-name=claude-session-monitor&repository-name=claude-session-monitor)

(If the button doesn't prompt for the key automatically: after import, go
to Project Settings → Environment Variables and add `ANTHROPIC_API_KEY`
yourself, then redeploy.)

## Web demo

```bash
npm install
cp .env.example .env.local   # add ANTHROPIC_API_KEY to leave demo/mock mode
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Without
`ANTHROPIC_API_KEY` set, the page runs in mock mode with simulated numbers
so the UI is inspectable with zero setup; add the key to switch to real
Claude API calls.

`POST /api/session` — sends one short turn to Claude (`claude-opus-5`),
returns the reply plus:

- `usage` — tokens for that single request
- `rateLimits.{requests,tokens,inputTokens,outputTokens}` — parsed
  `anthropic-ratelimit-*` headers (limit / remaining / percentUsed / reset)

The page accumulates `usage` across turns client-side into "session
tokens" and renders the rate-limit percentage as a progress bar, in two
skins: a monochrome 128×64 OLED emulation and a color 240×240 TFT
emulation.

## Deploy (CLI alternative to the button above)

```bash
vercel deploy        # preview
vercel deploy --prod # production
vercel env add ANTHROPIC_API_KEY
```

## Firmware

See [`firmware/README.md`](firmware/README.md) for the bill of materials,
exact pin wiring, and flashing instructions for all three variants: a 16×2
character LCD MVP, a small monochrome OLED, and a bigger color TFT variant
with a buzzer and two buttons.

## Stack

Next.js 16 (App Router) · TypeScript · Tailwind CSS · `@anthropic-ai/sdk`
