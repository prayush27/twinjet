# Twinjet

**Two engines. Zero downtime.**

Twinjet runs Claude Code in your terminal tab. When you near Claude's usage limit, it offers to continue the work in Codex, in the same tab, with a handoff built from evidence. When Claude resets, it offers to take you back to your original Claude conversation.

## What happens

1. You type `twinjet` and use Claude Code as you normally would. It is the real, unmodified `claude`.
2. At 95% of Claude's limit (you can set 90 to 99), Twinjet asks whether to continue in Codex. The prompt shows when Claude resets and how much Codex budget is left.
3. If you say yes, Codex opens in the same tab with a handoff for that project: what is done, what was verified, what failed, and what is next.
4. When Claude's limit resets, Twinjet asks whether to switch back. If you say yes, your original Claude conversation resumes in the same tab, along with a report of what Codex did. If you quit Codex before Claude resets, Twinjet writes that report right away and prints the one command that switches back later.

Every switch needs a yes from you. Nothing happens unattended.

## Install and use

Not on npm yet. From a clone: `npm install && npm run build && npm link`, then type `twinjet` where you'd type `claude`.

## Commands

| Command | What it does |
| --- | --- |
| `twinjet` | Start Claude Code. Offers Codex near the limit. |
| `twinjet status` | Usage of recent Claude sessions, any pending switch-back, Codex budget left, and your threshold. |
| `twinjet handoff --preview` | Print the handoff for this folder without launching anything. Tests are not run. |
| `twinjet handoff now` | Build the handoff now, run the tests, and print where it was written. |
| `twinjet config threshold N` | Ask at N% used, from 90 to 99. The default is 95. |
| `twinjet config never-handoff` | Never offer Codex in this folder. Run it again to turn handoffs back on. |
| `twinjet doctor` | Check claude, codex, node, git, skills and status line. |
| `twinjet help` | Show the command list. |

Any other arguments go straight to Claude, so `twinjet --model sonnet` works. `claude --help` shows Claude's own flags.

## What is in a handoff

The handoff is built from git, your session file and real test output. No AI writes it, so it works with no quota left and cannot claim "done" without proof. Every line is tagged `[observed]`, `[you said]` or `[claude said]`.

It has sections 0 to 8: what to check before editing (`git status`, the diff, the tests), the goal, what is done, what was verified, what failed or is stuck, what is next, how to run the project, your project rules (CLAUDE.md inlined, since Codex only reads AGENTS.md), and an index of the detail pack. The detail pack holds your messages word for word, Claude's last messages, a timeline of tool calls with their output, the full diff, git info and full test output.

## Trust and safety

- Twinjet launches only the official `claude` and `codex`, unmodified. It never reads your login or token files or the Keychain, and never patches anything.
- You answer yes or no for every switch. There are no unattended `claude -p` loops.
- It never passes skip-permissions flags. Each tool keeps its default sandbox.
- Secrets are redacted from the handoff: API keys, tokens, private keys, `KEY=value` pairs and passwords typed inside commands. Raw transcripts and environment variables are not copied.
- The handoff is treated as untrusted data, since it can carry prompt injection.
- The prompt tells you that your repo's contents will be shared with OpenAI.
- Local only, no telemetry, and no multi-account rotation.
- Nothing global is installed. Twinjet passes its status line only to the Claude it launches. If your project already has a status line, Twinjet wraps it.

## Requirements

- macOS or Linux
- Node 22.18 or newer
- Claude Code (`claude`) and Codex CLI (`codex`), both signed in

## Status

v0.1, not published to npm. The design notes are in [`docs/plan.md`](docs/plan.md), and the spike and smoke-test results are in [`docs/spike-results.md`](docs/spike-results.md).

## License

MIT
