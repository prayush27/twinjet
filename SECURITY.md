# Security

Twinjet reads your Claude Code and Codex session files and passes work between two companies' tools, so security reports are welcome.

**Report privately:** on GitHub, open the Security tab and choose *Report a vulnerability*. Please don't open a public issue.

Especially useful to know about:

- anything shared with the other company without a yes from the user
- one project's messages or files showing up in another project's handoff
- a kind of secret that isn't redacted, or a secret file that isn't left out
- text in a repo or a session that makes Twinjet run a command

One thing to know: when you say yes to a switch, Twinjet runs your project's own test command. Don't switch in a repo you wouldn't run `npm test` in.
