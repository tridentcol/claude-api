#!/bin/bash
# Generic Claude Code hook -> this plugin's own bundled bridge server.
# Usage (from hooks/hooks.json): hook-forward.sh <type>
# Reads whatever JSON Claude Code piped on stdin, pulls out the fields
# that exist for this event, and POSTs a small normalized event.
# Best-effort: 1s timeout, backgrounded, all output discarded -- never
# blocks or breaks the real hook, even if the bridge server isn't up yet.
TYPE="$1"
PORT="${CLAUDE_MONITOR_PORT:-4317}"
J=$(cat)
URL="http://localhost:${PORT}/api/hook"
# Same file bridge-server.js reads/generates (see its loadOrCreateToken())
# -- required now that /api/hook rejects unauthenticated POSTs. If it's
# somehow missing (bridge never started yet), send without it: the POST
# will just 401 and get dropped, same as any other best-effort failure
# here, never blocking the real hook.
TOKEN_FILE="$HOME/.claude/claude-code-monitor-token"
AUTH_HEADER=""
[ -r "$TOKEN_FILE" ] && AUTH_HEADER="Authorization: Bearer $(cat "$TOKEN_FILE")"

SESSION_ID=$(echo "$J" | jq -r '.session_id // empty')
CWD=$(echo "$J" | jq -r '.cwd // empty')
PROJECT=""
[ -n "$CWD" ] && PROJECT=$(basename "$CWD")
TOOL=$(echo "$J" | jq -r '.tool_name // empty')
MODEL=$(echo "$J" | jq -r '.model // empty')
NOTIF_TYPE=$(echo "$J" | jq -r '.notification_type // empty')

# Best-effort one-line headline for the tool call (varies per tool -- try
# the common argument names, first match wins).
TOOL_DETAIL=$(echo "$J" | jq -r \
  '.tool_input.command // .tool_input.file_path // .tool_input.pattern // .tool_input.url // .tool_input.prompt // empty' \
  2>/dev/null)
if [ -n "$TOOL_DETAIL" ]; then
  TOOL_DETAIL=$(printf '%s' "$TOOL_DETAIL" | cut -c1-80)
fi

MESSAGE=""
case "$TYPE" in
  question)
    # notification_type=idle_prompt fires automatically ~60s after Claude
    # finishes and is just sitting idle waiting for the next prompt (per
    # Claude Code's own hook docs) -- it does NOT mean a permission or
    # question is actually pending. Without this check, that timer alone
    # flipped the device from "ready" to "question" on every reply the
    # user took more than a minute to read, with nothing actually waiting
    # on them. Only a real tool-permission prompt (has $TOOL) or some
    # other, non-idle notification should count as "question".
    if [ "$NOTIF_TYPE" = "idle_prompt" ] && [ -z "$TOOL" ]; then
      exit 0
    fi
    if [ -n "$TOOL" ]; then
      MESSAGE="Permiso: ${TOOL}"
      [ -n "$TOOL_DETAIL" ] && MESSAGE="${MESSAGE} — ${TOOL_DETAIL}"
    else
      MESSAGE="Claude necesita tu atención"
    fi
    ;;
esac

PAYLOAD=$(jq -n \
  --arg type "$TYPE" \
  --arg sessionId "$SESSION_ID" \
  --arg project "$PROJECT" \
  --arg cwd "$CWD" \
  --arg tool "$TOOL" \
  --arg toolDetail "$TOOL_DETAIL" \
  --arg model "$MODEL" \
  --arg message "$MESSAGE" \
  '{type: $type}
   + (if $sessionId != "" then {sessionId: $sessionId} else {} end)
   + (if $project != "" then {project: $project} else {} end)
   + (if $cwd != "" then {cwd: $cwd} else {} end)
   + (if $tool != "" then {tool: $tool} else {} end)
   + (if $toolDetail != "" then {toolDetail: $toolDetail} else {} end)
   + (if $model != "" then {model: $model} else {} end)
   + (if $message != "" then {message: $message} else {} end)')

if [ -n "$AUTH_HEADER" ]; then
  (curl -s -m 1 -X POST "$URL" -H "Content-Type: application/json" -H "$AUTH_HEADER" -d "$PAYLOAD" >/dev/null 2>&1 &)
else
  (curl -s -m 1 -X POST "$URL" -H "Content-Type: application/json" -d "$PAYLOAD" >/dev/null 2>&1 &)
fi
