#!/bin/bash
# Twinjet spike: records what Claude Code sends to the status line, then
# passes it through to the user's existing status line unchanged.
# Saves only the usage numbers (no transcript content) to ~/.twinjet/usage.log
input=$(cat)
mkdir -p "$HOME/.twinjet"
printf '%s' "$input" | /usr/bin/python3 -c '
import json, sys, time
d = json.load(sys.stdin)
rl = d.get("rate_limits") or {}
row = {"t": time.strftime("%H:%M:%S"), "session": (d.get("session_id") or "")[:8],
       "cwd": d.get("cwd") or (d.get("workspace") or {}).get("current_dir"),
       "rate_limits": rl, "keys": sorted(d.keys())}
print(json.dumps(row))
' >> "$HOME/.twinjet/usage.log" 2>>"$HOME/.twinjet/errors.log"
# pass through to the existing status line (clawdbar)
printf '%s' "$input" | "$HOME/.clawdbar/bin/clawdbar-hook" statusline
