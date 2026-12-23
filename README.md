<p align="center"><img src="docs/hero.svg" width="100%" alt="Twinjet. Two engines, zero downtime. A twin-engine jet over the sea. At sunset the Claude Code engine reaches its limit and the Codex engine takes over; at sunrise the Claude Code engine starts again."></p>

<h3 align="center">Hit your Claude Code limit? Keep working in Codex, then come right back.</h3>

<p align="center">
  <a href="#install">Install</a> &nbsp;·&nbsp; <a href="docs/how-it-works.md">How it works</a> &nbsp;·&nbsp; <a href="#your-code-your-call">Privacy</a> &nbsp;·&nbsp; <a href="CONTRIBUTING.md">Contributing</a>
</p>

Claude Code and Codex are AI tools that write code with you in the terminal. Each has a usage limit, and when you hit it you have to stop and wait, often in the middle of something.

**Twinjet lets one take over when the other runs out.** No copying, no explaining your project again.

1. **Claude is about to run out.** Twinjet waits for it to finish its reply, then asks if you want to switch.
2. **You say yes.** Codex opens in the same terminal tab, already knowing what you were doing.
3. **Claude's limit resets.** You go back to the same Claude chat, and it's told everything that changed.

It works the other way round too.

![A terminal recording. Claude Code nears its limit, Twinjet asks, Codex continues in the same tab, then the same Claude chat picks up again and says what changed.](docs/demo.gif)

<sub>Real Claude Code and Codex, sped up and trimmed. The 96% and the reset were simulated.</sub>

## Install

```sh
curl -fLO https://github.com/prayush27/twinjet/releases/latest/download/twinjet.tgz
npm install -g ./twinjet.tgz
twinjet install
```

Open a new terminal and use `claude` or `codex` like you always do. That's it.

<sub>Needs macOS or Linux, Node 22.18+, git, and both CLIs signed in with a subscription. To update, run the first two lines again. To undo everything, run `twinjet uninstall`.</sub>

## What each one gets told

On every switch, Twinjet hands over a short brief: what you asked for, what changed, and whether the tests pass. This is what it looked like in the recording above.

![What each one was told. Claude Code to Codex: what you asked for, the changed file seen in git, and tests that really ran and passed. Codex to Claude Code: what you told Codex, the file that changed while you were away, and tests that really ran and passed.](docs/round-trip.svg)

**No AI writes the brief.** It comes from your own messages, your files and real test results, and it uses none of your limit. Every line says where it came from, and anything an AI only claimed is marked as a claim.

**Already in the middle of a project?** The first switch also brings your rules, Claude's saved notes and the choices you've already made. [See how it works.](docs/how-it-works.md)

## Why not just switch by hand?

| | By hand | Codex `/import` | Twinjet |
| --- | --- | --- | --- |
| Asks you before you run out | no | no | **yes** |
| Moves the work to Codex | you explain it again | copies recent chats | **a short brief with proof** |
| Goes back to your original Claude chat | you reopen it | no, one way | **yes** |
| Tells Claude what changed while it was away | you explain it again | no | **yes** |

## Your code, your call

- **You say yes before every switch**, and the question names the project it will share.
- **Twinjet has no server**, no account and no telemetry. A handoff is saved on your computer and read only by the AI you switch to.
- **Only the official `claude` and `codex` run.** Twinjet never reads your login and never gets around a limit.
- **Your git and settings aren't touched.** If Twinjet is ever missing, `claude` and `codex` still start.
- **Secrets are redacted** by pattern, so an unusual one can slip through. Look first with `twinjet handoff --preview`.

## Commands

You mostly won't need these.

| Command | What it does |
| --- | --- |
| `twinjet switch` | Switch now. Inside Claude Code, type `! twinjet switch` |
| `twinjet status` | Your limits, and where each one last worked |
| `twinjet handoff --preview` | Read what would be handed over |
| `twinjet doctor` | Check that everything is set up |

<details>
<summary>Settings and the rest</summary>
<br>

| Command | What it does |
| --- | --- |
| `twinjet install` / `uninstall` | Put Twinjet behind `claude` and `codex`, or undo it |
| `twinjet switch [claude\|codex]` | Move this folder's work to that one |
| `twinjet config threshold N` | Ask at N% used, 90 to 99 (default 95) |
| `twinjet config share` | Allow or stop catch-ups in this folder |
| `twinjet config never-handoff` | Turn Twinjet off in this folder and everything inside it |

</details>

## Early days

This is v0.2. It has been tested on macOS and Linux, but it's new, so [tell me](https://github.com/prayush27/twinjet/issues) when something goes wrong. One thing to know now: text you typed but didn't send is lost when Twinjet asks. [More details](docs/how-it-works.md#good-to-know)

## License

[MIT](LICENSE) © 2026 [Prayush Desai](https://prayushdesai.com)

<p align="center"><sub>
  <a href="https://github.com/prayush27/twinjet/actions/workflows/test.yml"><img src="https://github.com/prayush27/twinjet/actions/workflows/test.yml/badge.svg" alt="Test status"></a><br>
  An independent project, not made or endorsed by Anthropic or OpenAI.
</sub></p>
