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
# Without this, the plugin's hooks alone still give you project/model/
# working-ready-question status -- just not the numeric token/cost/context
# figures, since those only ever arrive via the statusLine payload.
J=$(cat)
PORT="${CLAUDE_MONITOR_PORT:-4317}"
MODEL=$(echo "$J" | jq -r '.model.display_name // "?"')
PCT=$(echo "$J" | jq -r '.context_window.used_percentage // 0')
IN_TOK=$(echo "$J" | jq -r '.context_window.total_input_tokens // 0')
OUT_TOK=$(echo "$J" | jq -r '.context_window.total_output_tokens // 0')
COST=$(echo "$J" | jq -r '.cost.total_cost_usd // 0')
SESSION_ID=$(echo "$J" | jq -r '.session_id // empty')
# session_name is only present once Claude Code has a custom/AI-generated
# title for the conversation -- absent early on, which is fine, the hooks'
# cwd-derived project name covers that gap.
SESSION_NAME=$(echo "$J" | jq -r '.session_name // empty')

MODEL_JSON=$(printf '%s' "$MODEL" | jq -Rs .)
PAYLOAD=$(jq -n \
  --argjson model "$MODEL_JSON" \
  --argjson pct "$PCT" \
  --argjson inTok "$IN_TOK" \
  --argjson outTok "$OUT_TOK" \
  --argjson cost "$COST" \
  --arg sessionId "$SESSION_ID" \
  --arg project "$SESSION_NAME" \
  '{type: "status", model: $model, contextUsedPercent: $pct, inputTokens: $inTok, outputTokens: $outTok, costUsd: $cost}
   + (if $sessionId != "" then {sessionId: $sessionId} else {} end)
   + (if $project != "" then {project: $project} else {} end)')

(curl -s -m 1 -X POST "http://localhost:${PORT}/api/hook" \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD" \
  >/dev/null 2>&1 &)

printf '%s · ctx %s%% · %s/%s tok · $%s' "$MODEL" "$PCT" "$IN_TOK" "$OUT_TOK" "$COST"
