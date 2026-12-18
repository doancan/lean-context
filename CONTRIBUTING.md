# Contributing

Thanks for helping. Bug reports, measurements from your own sessions and pull requests are all welcome.

## Before you start

For anything beyond a small fix, open an issue first and describe the problem and the change you have in mind. A change that alters what the model sees should come with evidence that it helps: the plugin only keeps behaviour that measurably saves tokens without lowering quality.

## Set up

You need [Claude Code](https://code.claude.com) at the version the README's [Install](README.md#install) section requires, or later. There is nothing to install: Claude Code runs the TypeScript itself.

```sh
git clone https://github.com/doancan/lean-context.git
cd lean-context
claude --plugin-dir .      # a session with your working copy loaded
```

## Check your change

These are the checks CI runs, against both the oldest supported and the current Claude Code:

```sh
claude plugin validate --strict .   # manifests, hooks and a full type-check
claude plugin test .                # the test suite
```

Your editor's TypeScript service uses `tsconfig.json`, which extends the type definitions Claude Code writes to `.claude-plugin/types/` the first time it loads the plugin (`claude --plugin-dir .`).

## Code

Read [docs/architecture/overview.md](docs/architecture/overview.md) first. In short:

- Behaviour goes in the pure core: modules with no `$`, no I/O and no clock. `$` is called only from the edge modules and `register.ts`.
- The plugin fails open. If it cannot do its part, Claude Code's own result goes through unchanged, and an exit status is never lost.
- Anything shown to the user must be true: label estimates, and never report a share or a saving the plugin cannot back.
- Strong types, no `any`, named constants, and comments that say why.

## Tests

Test behaviour, not implementation. New behaviour needs tests; a bug fix needs a test that fails before the fix. `tests/core.test.ts` covers the pure core; `tests/hooks.test.ts` and `tests/robustness.test.ts` drive the hooks through Claude Code's test kit, including failures of the engine beneath.

## Pull requests

- Keep a pull request to one change, and say what it changes for the user.
- Add a line under `[Unreleased]` in `CHANGELOG.md` for any user-facing change, under the matching heading.
- Record a decision that shapes the design in `docs/decisions/`.
