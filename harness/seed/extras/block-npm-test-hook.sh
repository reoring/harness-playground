#!/bin/sh
# Claude Code PreToolUse hook used by the Permissions page. Claude Code passes the tool call as JSON on stdin.
# Exit code 2 blocks the call; what we print on stderr goes back to the model as the tool result.
input=$(cat)
case "$input" in
  *"npm test"*) echo "Blocked by the playground PreToolUse hook: npm test is not allowed" >&2; exit 2 ;;
esac
exit 0
