#!/bin/bash
# Twinjet spike: runs the Twinjet check, then passes the status line JSON
# through to the user's existing status line (clawdbar) unchanged.
input=$(cat)
printf '%s' "$input" | /usr/bin/python3 "$HOME/Desktop/twinjet/spike/tap.py"
printf '%s' "$input" | "$HOME/.clawdbar/bin/clawdbar-hook" statusline
