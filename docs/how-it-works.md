# How Twinjet works

[Back to the README](../README.md)

## The moment of the switch

1. You work as usual. Twinjet shows nothing.
2. At 95% of a 5-hour or weekly limit, it waits for the current reply to finish, then asks:

   ```
   Claude Code is at 96% of its 5-hour limit (resets 3:05 PM).
   Codex budget left: 82%
   Saying yes shares your work on shop with OpenAI.
   Continue in Codex? [y/n]
   ```

3. **Yes:** Codex opens in the same tab, already caught up. **No:** your Claude conversation reopens where it was, and Twinjet doesn't ask again for that limit unless you run out completely.
4. When Claude resets, Twinjet asks whether to switch back. If you closed Codex first, it asks the next time you run `claude`.

It works the other way round too, when Codex is the one that runs out.

## Coming back

Twinjet takes a snapshot of your files whenever an engine finishes a reply. When you return, it compares that snapshot with your files now. Claude gets the exact changes since it left, even if nothing was committed, and its own unfinished edits aren't mixed in. It is also told:

- what you told Codex while it was away
- which files it remembers wrongly and must read again
- which tests passed, and whether the code changed after they ran

This works even if you used Codex without Twinjet. The first time in each project, Twinjet asks before sharing one engine's work with the other.

If the old conversation is very long, reopening it can use a lot of your new limit. Twinjet shows the size and lets you start a new conversation from the handoff instead.

## The first switch in a project you already have

Codex can't see what Claude learned over weeks, so Twinjet gathers it from files already on your computer:

- your rules: `CLAUDE.md`, `.claude/rules`, imported files and your personal rules
- the notes Claude saved about the project
- earlier sessions: what you asked, and how each one ended
- Claude's own summary of a long conversation, and its plan
- choices you already made, in your words
- commands you blocked, and checks that ran by themselves

If you start Claude in your home folder and work on several projects, Twinjet takes only the parts about this one. Your home folder itself is never treated as a project, so chats you had there about other things stay out.

## What a handoff looks like

It is a small folder of Markdown files in `~/.twinjet/handoffs`: a short brief, with the full diff, test output and your messages behind it. No AI writes any of it. Every line in the brief is marked:

| Mark | Meaning |
| --- | --- |
| `[observed]` | Twinjet saw it: git, a file snapshot, an exit code |
| `[user said]` | your words |
| `[claude said]`, `[codex said]` | a claim, not a fact |

A test counts as passed only with a real exit code. `npm test | tail` hides failures, so it is marked as unproven.

Run `twinjet handoff --preview` in a project to read what would be handed over. It shares nothing.

## Privacy, in detail

- When you say yes, Twinjet runs your project's own tests (up to a minute) so the handoff shows real results.
- Keys, tokens and passwords are redacted, and files like `.env` are left out of snapshots. Redaction works by pattern, so it can miss an unusual secret.
- Everything stays in `~/.twinjet`, readable only by you, and is deleted after 30 days.
- Claude may read the handoff files without asking, for that session only.

## Good to know

- Text you typed but didn't send is lost when Twinjet asks.
- If Claude has a background task running, such as a dev server, Twinjet waits, because stopping Claude would stop the task. It asks anyway once the limit is fully used.
- If you pass your own `--settings` to Claude, Twinjet steps aside.
- Twinjet reads the session files of both tools, and their formats can change. If something looks off after an update, run `twinjet doctor` and open an issue.
- Claude's `autoMemoryDirectory` setting isn't supported yet: those notes are left out.
