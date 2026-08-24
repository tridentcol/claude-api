# claude-code-monitor (plugin)

Mirrors your live Claude Code terminal session — working / ready / needs-you
status, current project, model, running tool, and (optionally) token/cost
figures — to an external device or webpage on your LAN. This is the
"easy install" version of the local bridge described in the root
[README](../README.md): no cloning the whole `claude-api` Next.js app, no
manually editing `~/.claude/settings.json`, no shell scripts to create by
hand.

## Install

```
/plugin marketplace add tridentcol/claude-api
/plugin install claude-code-monitor@claude-api
```

That's it. From your next Claude Code session onward, a small local
bridge server (plain Node.js, no dependencies) starts automatically on
**port 4317** and every hook this plugin needs (`SessionStart`,
`SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
`PostToolUseFailure`, `PreCompact`, `PostCompact`, `PermissionRequest`,
`Notification`, `Stop`) is wired up for you — nothing to add to your own
settings.json.

Requires Node.js on your machine (already true for most Claude Code
users) and `jq` (`brew install jq` on macOS if you don't have it).

## Point a device or webpage at it

Same JSON shape as the claude-api repo's `/api/hook` route, so the
existing ESP32 firmware
(`firmware/lcd1602-esp32c3/arduino-ide/ClaudeCodeMonitorLCD`) or the
`/terminal` web page work against this unchanged — just set the
**Bridge URL** to your Mac's LAN IP and port `4317` instead of `3000`:

```
http://<your-mac-local-ip>:4317
```

Find your Mac's IP with `ipconfig getifaddr en0`.

`GET /api/hook` returns the current status as JSON; that's the only
endpoint an external device needs to poll.

## Optional: token/cost/context % numbers

Plugins can ship hooks but — as of this writing — not a `statusLine`, and
model name and token/cost/context-window figures only ever arrive via the
statusLine payload (they're not in the hook JSON hook-forward.sh reads).
Without this step you still get project/tool/status transitions (working,
ready, needs-you, compacting) for free; add this to get the rest. In your
own `~/.claude/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "bash \"<installed-plugin-path>/scripts/statusline.sh\""
  }
}
```

Run `/plugin` in Claude Code to see exactly where this plugin got
installed on your machine (the path to substitute above).

## Port conflicts

Default port is `4317`. Override it by setting `CLAUDE_MONITOR_PORT` in
your shell environment before starting Claude Code — the monitor server,
every hook script, and `statusline.sh` all read the same variable.

## What's NOT included

This plugin only mirrors *local* Claude Code terminal activity. The
separate claude.ai web-usage monitor (5-hour/7-day session windows) is a
different feature living in the root `claude-api` web app and its own
firmware variant — see the root [README](../README.md); it needs your own
claude.ai `sessionKey` + Org ID and isn't part of this plugin.
