#!/bin/bash
# Optional: Claude Code statusLine -> this plugin's bridge server.
#
# Plugins can't currently declare a statusLine themselves (only hooks),
# so this one manual step is opt-in -- add to your own ~/.claude/settings.json
# (or .claude/settings.json) to also get model/context%/tokens/cost:
#
#   "statusLine": {
#     "type": "command",
#     "command": "bash \"$HOME/.claude/plugins/.../claude-code-monitor/scripts/statusline.sh\""
#   }
#
# (Claude Code prints the exact installed path when you run `/plugin`.)
# Without this, the plugin's hooks alone still give you project/
# working-ready-question status -- just not model or the numeric
# token/cost/context figures, since none of those are in the hook JSON
# hook-forward.sh reads, only in this statusLine payload.
TOKEN_FILE="$HOME/.claude/claude-code-monitor-token"
AUTH_HEADER=""
[ -r "$TOKEN_FILE" ] && AUTH_HEADER="Authorization: Bearer $(cat "$TOKEN_FILE")"

J=$(cat)
PORT="${CLAUDE_MONITOR_PORT:-4317}"
MODEL=$(echo "$J" | jq -r '.model.display_name // "?"')
PCT=$(echo "$J" | jq -r '.context_window.used_percentage // 0')
IN_TOK=$(echo "$J" | jq -r '.context_window.total_input_tokens // 0')
OUT_TOK=$(echo "$J" | jq -r '.context_window.total_output_tokens // 0')
COST=$(echo "$J" | jq -r '.cost.total_cost_usd // 0')
SESSION_ID=$(echo "$J" | jq -r '.session_id // empty')
# basename(cwd), NOT session_name (Claude Code's AI-generated conversation
# title) -- session_name isn't in the plain hook JSON hook-forward.sh reads
# (confirmed by capturing real hook payloads), only in this statusLine one.
# Using it here meant this event and every hook-forward.sh event reported a
# DIFFERENT project for the same real session, which the bridge keys by
# project -- silently splitting one session into two entries, so the
# dashboard flickered between them (tokens/model/context% present on one,
# missing on the other) depending on which posted most recently. Matching
# hook-forward.sh's exact method keeps every event under the same key.
CWD=$(echo "$J" | jq -r '.cwd // empty')
PROJECT=""
[ -n "$CWD" ] && PROJECT=$(basename "$CWD")

MODEL_JSON=$(printf '%s' "$MODEL" | jq -Rs .)
PAYLOAD=$(jq -n \
  --argjson model "$MODEL_JSON" \
  --argjson pct "$PCT" \
  --argjson inTok "$IN_TOK" \
  --argjson outTok "$OUT_TOK" \
  --argjson cost "$COST" \
  --arg sessionId "$SESSION_ID" \
  --arg project "$PROJECT" \
  '{type: "status", model: $model, contextUsedPercent: $pct, inputTokens: $inTok, outputTokens: $outTok, costUsd: $cost}
   + (if $sessionId != "" then {sessionId: $sessionId} else {} end)
   + (if $project != "" then {project: $project} else {} end)')

if [ -n "$AUTH_HEADER" ]; then
  (curl -s -m 1 -X POST "http://localhost:${PORT}/api/hook" \
    -H "Content-Type: application/json" -H "$AUTH_HEADER" -d "$PAYLOAD" \
    >/dev/null 2>&1 &)
fi

printf '%s · ctx %s%% · %s/%s tok · $%s' "$MODEL" "$PCT" "$IN_TOK" "$OUT_TOK" "$COST"
