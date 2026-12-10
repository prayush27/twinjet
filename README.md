# Twinjet

**Two engines. Zero downtime.**

When your AI coding agent hits its usage limit in the middle of a task, Twinjet automatically
hands your exact work to another agent so you keep going, then hands it back when the limit resets.

Like a twin-engine plane: if one engine cuts out, the other keeps you flying.

```
$ twinjet status
  ENGINE 1  Claude   ████████████▉ 97%   ⚠ cutting out
  ENGINE 2  Codex    ready
  → switching engines… work continues in Codex
```

> **Status:** all four risky pieces proven in a spike (Dec 10, 2026); v0.1 next. Notes are in [`docs/`](docs/), and spike results are in [`docs/spike-results.md`](docs/spike-results.md).

## What it does (planned)

1. **Switches by itself.** Watches Claude Code's usage and switches to Codex at ~95%, before the session dies.
2. **Hands back.** When Claude's limit resets, the work goes back to Claude.
3. **Real handoff, not an AI summary.** Git diff, real test output, and a fixed
   **done / verified / failed / next** checklist, built with zero AI calls, so it works even with no quota left.
4. **Secrets redacted** by default. Never skips the agents' own permission prompts.
5. **Tested weekly** against the real Claude Code and Codex CLIs.
6. **One command** to set up: `npx twinjet install`.

First version: Claude Code ⇄ Codex, macOS + Linux.

## Docs

