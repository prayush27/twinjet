# Twinjet

**Two engines. Zero downtime.**

Hit your Claude Code limit? Keep going in Codex, in the same terminal tab, without explaining anything again. When Claude resets, go back to the same Claude conversation, and it already knows what changed. It works the other way round too.

## Install

Twinjet isn't on npm yet. From a clone:

```sh
npm install && npm run build && npm link
twinjet install
```

Open a new terminal and use `claude` or `codex` as you always do.

`twinjet install` adds one small block to your shell's startup file, and `twinjet uninstall` takes it out. If Twinjet is ever missing, `claude` and `codex` still start normally.

## What happens

1. You work as usual. Twinjet shows nothing.
2. At 95% of a 5-hour or weekly limit, it waits for the current reply to finish, then asks:

   ```
   Claude Code is at 96% of its 5-hour limit (resets 3:05 PM).
   Codex budget left: 82%
   Saying yes shares this project with OpenAI.
   Continue in Codex? [y/n]
   ```

3. **Yes:** Codex opens in the same tab, already caught up. **No:** your Claude conversation reopens where it was, and Twinjet doesn't ask again for that limit unless you run out completely.
4. When Claude resets, Twinjet asks whether to switch back. If you closed Codex first, it asks the next time you run `claude`.

To switch whenever you like, run `twinjet switch`. Inside Claude Code, type `! twinjet switch`.

## How each one knows what it missed

**Coming back.** Twinjet takes a snapshot of your files whenever an engine finishes a reply. When you return, it compares that snapshot with your files now. Claude gets the exact changes since it left, even if nothing was committed, and its own unfinished edits aren't mixed in. It is also told:

- what you said to Codex while it was away
- which files it remembers wrongly and must read again
- which tests passed, and whether the code changed after they ran

This works even if you used Codex without Twinjet. The first time in each project, Twinjet asks before sharing one engine's work with the other.

If the old conversation is very long, reopening it can use a lot of your new limit. Twinjet shows the size and lets you start a new conversation from the handoff instead.

**First switch in an existing project.** Codex can't see what Claude learned over weeks, so Twinjet gathers it from files already on your computer:

- your rules: `CLAUDE.md`, `.claude/rules`, imported files and your personal rules
- the notes Claude saved about the project
- earlier sessions: what you asked, and how each one ended
- Claude's own summary of a long conversation, and its plan
- choices you already made, in your words
- commands you blocked, and checks that ran by themselves

If you start Claude in your home folder and work on several projects, Twinjet takes only the parts about this one.

## Why you can trust a handoff

- **No AI writes it.** It uses none of your limit, so it works at 100%.
- **Every line says where it came from:** `[observed]`, `[user said]` or `[claude said]`. Claims are never shown as facts.
- **A test counts as passed only with a real exit code.** `npm test | tail` hides failures, so it is marked as unproven.
- **You can read it first:** `twinjet handoff --preview` shares nothing.

## Privacy and safety

- You say yes before every switch. Nothing runs unattended.
- Twinjet starts the official `claude` and `codex` and never reads your login. It doesn't add accounts or get around limits.
- Keys, tokens and passwords are redacted, and files like `.env` are left out of snapshots. Redaction works by pattern, so it can miss an unusual secret.
- Everything stays in `~/.twinjet` on your computer, readable only by you, and is deleted after 30 days. There is no telemetry.
- Your project's git, and both tools' settings, are never changed.

## Commands

| Command | What it does |
| --- | --- |
| `twinjet install` / `uninstall` | Put Twinjet behind `claude` and `codex`, or undo it |
| `twinjet switch [claude\|codex]` | Move this folder's work to the other one now |
| `twinjet status` | Limits, and where each one last worked |
| `twinjet handoff --preview` | Read what would be handed over |
| `twinjet config threshold N` | Ask at N% used, 90 to 99 (default 95) |
| `twinjet config share` | Allow or stop catch-ups in this folder |
| `twinjet config never-handoff` | Turn Twinjet off in this folder and everything inside it |
| `twinjet doctor` | Check that everything is set up |

## Good to know

- Text you typed but didn't send is lost when Twinjet asks.
- If Claude has a background task running, such as a dev server, Twinjet waits, because stopping Claude would stop the task. It asks anyway once the limit is fully used.
- If you pass your own `--settings` to Claude, Twinjet steps aside.
- It needs macOS or Linux, Node 22.18 or newer, git, and both CLIs signed in.

## License

MIT
