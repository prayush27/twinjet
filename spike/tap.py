#!/usr/bin/env python3
"""Twinjet spike, piece 2: watch Claude's usage and ask "Continue in Codex?".

Called by statusline-tap.sh with Claude Code's status line JSON on stdin.
- Logs usage numbers only (never conversation content) to ~/.twinjet/usage.log
- When 5-hour usage crosses THRESHOLD, asks once per limit window, per session,
  using a native macOS dialog (runs in the background so Claude Code never waits)
- Prints a one-line banner for the status line while over the threshold
"""
import json
import os
import subprocess
import sys
import time

THRESHOLD = float(os.environ.get("TWINJET_THRESHOLD", "95"))  # adjustable; 95 by default
HOME = os.path.expanduser("~/.twinjet")
STATE = os.path.join(HOME, "state.json")


def load_state():
    try:
        with open(STATE) as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(state):
    tmp = STATE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f)
    os.replace(tmp, STATE)


DIALOG = '''on run argv
  set r to display dialog (item 1 of argv) buttons {"Not now", "Continue in Codex"} ¬
    default button "Continue in Codex" with title "Twinjet" giving up after 120
  if gave up of r then return "timeout"
  return button returned of r
end run'''


def ask_in_background(session, pct, resets_at, cwd, transcript):
    # Detached child process: the status line returns immediately.
    subprocess.Popen([sys.executable, os.path.abspath(__file__), "--ask", session,
                      str(pct), str(resets_at or ""), cwd or "", transcript or ""],
                     start_new_session=True, stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def ask(session, pct, resets_at, cwd, transcript=""):
    pct = float(pct)
    reset_txt = (time.strftime("%-I:%M %p", time.localtime(int(resets_at)))
                 if resets_at else "later")
    project = os.path.basename(cwd) or "this project"
    msg = (f"Claude is at {pct:.0f}% of its 5-hour limit (resets {reset_txt}).\n\n"
           f'Continue "{project}" in Codex?')
    # The message is passed as an argument, so no quoting problems.
    r = subprocess.run(["osascript", "-e", DIALOG, msg], capture_output=True, text=True)
    answer = (r.stdout or r.stderr).strip()
    with open(os.path.join(HOME, "answers.log"), "a") as f:
        f.write(f"{time.strftime('%H:%M:%S')} session={session[:8]} pct={pct:.0f} "
                f"project={project} answer={answer}\n")
    if answer == "Continue in Codex":
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import handoff
        out, _, _ = handoff.build(cwd, transcript or None)
        r = handoff.launch_codex(cwd, os.path.join(out, "codex-prompt.txt"))
        with open(os.path.join(HOME, "answers.log"), "a") as f:
            f.write(f"{time.strftime('%H:%M:%S')} handoff={out} launched={r.returncode == 0}\n")
        if r.returncode == 0 and resets_at:
            import back
            back.start_waiter(int(resets_at), cwd, out)  # asks to switch back after Claude resets


def main():
    os.makedirs(HOME, exist_ok=True)
    d = json.load(sys.stdin)
    rl = d.get("rate_limits") or {}
    five = rl.get("five_hour") or {}
    pct = five.get("used_percentage")
    resets_at = five.get("resets_at")
    session = d.get("session_id") or "unknown"
    cwd = d.get("cwd") or (d.get("workspace") or {}).get("current_dir")

    with open(os.path.join(HOME, "usage.log"), "a") as f:
        f.write(json.dumps({"t": time.strftime("%H:%M:%S"), "session": session[:8],
                            "cwd": cwd, "rate_limits": rl}) + "\n")

    if pct is None or pct < THRESHOLD:
        return

    state = load_state()
    key = f"{session}:{resets_at}"  # ask once per session per limit window
    if key not in state:
        state[key] = {"asked_at": time.time(), "pct": pct}
        save_state(state)
        ask_in_background(session, pct, resets_at, cwd, d.get("transcript_path"))

    print(f"Twinjet: Claude at {pct:.0f}% · continue in Codex?")


if __name__ == "__main__":
    try:
        if len(sys.argv) > 1 and sys.argv[1] == "--ask":
            ask(*sys.argv[2:7])
        else:
            main()
    except Exception as e:  # never break the user's status line
        with open(os.path.join(HOME, "errors.log"), "a") as f:
            f.write(f"{time.strftime('%H:%M:%S')} {e!r}\n")
