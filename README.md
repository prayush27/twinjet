<p align="center"><img src="docs/hero.svg" width="100%" alt="Twinjet. Two engines, zero downtime. A twin-engine jet: the Claude Code engine stops at its limit, the Codex engine keeps it flying, and Claude Code starts again."></p>

<p align="center">
  <b>Claude Code hits its limit. Codex keeps going in the same tab.<br>When Claude resets, you're back in the same chat, and it knows what changed.</b>
</p>

<p align="center">
  <a href="#install">Install</a> &nbsp;·&nbsp; <a href="docs/how-it-works.md">How it works</a> &nbsp;·&nbsp; <a href="#your-code-your-call">Privacy</a> &nbsp;·&nbsp; <a href="CONTRIBUTING.md">Contributing</a>
</p>

![A terminal recording. Claude Code nears its limit, Twinjet asks, Codex continues in the same tab, then the same Claude chat picks up again and says what changed.](docs/demo.gif)

<sub>Real Claude Code and Codex, sped up while they work. The 96% and the reset were simulated.</sub>

## Install

```sh
curl -fLO https://github.com/prayush27/twinjet/releases/latest/download/twinjet.tgz
npm install -g ./twinjet.tgz
twinjet install
```

Open a new terminal and use `claude` or `codex` like you always do. That's it.

<sub>Needs macOS or Linux, Node 22.18+, git, and both CLIs signed in with a subscription. To update, run the first two lines again. To undo everything, run `twinjet uninstall`.</sub>

## It's a round trip

Getting to Codex is the easy half. Twinjet also brings you home: your original Claude chat reopens, and it's told what happened while it was away.

![Two boarding passes. Claude Code to Codex: what you asked for, the changed file seen in git, and tests that passed with exit code 0. Codex to Claude Code: what you told Codex, the file that changed while you were away, and tests that passed with exit code 0.](docs/round-trip.svg)

**No AI writes the handoff.** It's built from your git, your files, your messages and real exit codes, so it still works at 100% of your limit. Every line says where it came from, and a claim is never shown as a fact.

Already deep in a project? The first switch also carries your rules, Claude's saved notes and the choices you've made. [See how it works.](docs/how-it-works.md)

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

<p align="center"><sub>
  <a href="https://github.com/prayush27/twinjet/actions/workflows/test.yml"><img src="https://github.com/prayush27/twinjet/actions/workflows/test.yml/badge.svg" alt="Test status"></a><br>
  <a href="LICENSE">MIT</a>. An independent project, not made or endorsed by Anthropic or OpenAI.
</sub></p>
