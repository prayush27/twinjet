# Contributing

Bug reports are the most useful thing right now, especially from setups the author doesn't have.

```sh
npm ci
npm test             # fake CLIs in a temp folder; never starts the real claude or codex
npx tsc --noEmit
```

Node 22.18 or newer runs the TypeScript directly, so there is no build step while you work. There are no runtime dependencies, and it should stay that way.

For anything bigger than a small fix, open an issue first.

## Rules that don't change

- Only the official `claude` and `codex` are started. Logins and tokens are never read.
- A person says yes before every switch.
- No account rotation, and nothing that gets around a limit.
- No telemetry.
- No AI writes the handoff. Every line says where it came from.
- If Twinjet breaks, `claude` and `codex` must still start.

## Where things are

| File | Job |
| --- | --- |
| `src/session.ts` | runs the CLIs, asks, switches |
| `src/hook.ts`, `src/tap.ts`, `src/state.ts`, `src/idle.ts` | know when a reply ended and a limit is near |
| `src/ledger.ts`, `src/snapshot.ts`, `src/catchup.ts` | what each one last saw, and what it missed |
| `src/project.ts` | what one of them knew about the project |
| `src/handoff.ts` | writes the handoff |
| `src/claudeTranscript.ts`, `src/codexRollout.ts` | read the two session formats |
| `test/bin/` | the fake CLIs and a throwaway world to run them in |
