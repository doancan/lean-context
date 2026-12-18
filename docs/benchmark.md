# Benchmark

How the numbers in the README were measured, with every run's raw result. They were measured with 1.0.0; a wider benchmark of 1.1.0 is in progress.

## Method

- **Projects.** Three real codebases: a Rust workspace (`cargo test`), a TypeScript API (`bun test`) and a React app (`tsc -b` plus a Vite build).
- **Task.** A known bug was put into each project, one per project, and the same prompt was given in every run:
  - Rust workspace: a crate's unit tests fail after a one-line change; run them, find the cause, fix the source.
  - TypeScript API: unit tests in one feature folder fail after a change; run them, find the cause, fix the source.
  - React app: the production build fails after a type change; find the cause, make the smallest correct fix.
- **Arms.** Plugin on, and plugin off. Everything else was the same: a clean copy of the project per run, the same model (Claude Sonnet), the same Claude Code version (2.1.351), non-interactive `claude -p`, no MCP servers.
- **Runs.** Three per arm and project; the two arms ran side by side.
- **Tokens.** All input, cache-read, cache-write and output tokens of every model in the run, subagents included, as Claude Code reports them in `modelUsage`.
- **Quality.** After each run, the project's own check (its test command or build) ran independently, and the change was inspected for edits to test files.
- **Warm runs.** The README's table leaves out run 1 of each arm: it writes the prompt cache, so its cost says more about cache state than about the plugin. With run 1 included the totals are −36.4% tokens and −29.1% cost.

## Raw results

| Project | Plugin | Run | Tokens | Cost (USD) | Turns | Check passed |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Rust workspace | off | 1 | 207,756 | 0.1627 | 10 | yes |
| Rust workspace | off | 2 | 205,100 | 0.0686 | 8 | yes |
| Rust workspace | off | 3 | 185,887 | 0.1297 | 5 | yes |
| Rust workspace | on | 1 | 131,343 | 0.1014 | 5 | yes |
| Rust workspace | on | 2 | 131,358 | 0.0370 | 5 | yes |
| Rust workspace | on | 3 | 159,246 | 0.1069 | 7 | yes |
| React app | off | 1 | 276,438 | 0.1556 | 8 | yes |
| React app | off | 2 | 239,624 | 0.1551 | 8 | yes |
| React app | off | 3 | 238,130 | 0.0647 | 8 | yes |
| React app | on | 1 | 99,913 | 0.0903 | 4 | yes |
| React app | on | 2 | 145,931 | 0.1232 | 8 | yes |
| React app | on | 3 | 150,829 | 0.0316 | 6 | yes |
| TypeScript API | off | 1 | 161,222 | 0.1481 | 8 | yes |
| TypeScript API | off | 2 | 204,509 | 0.0693 | 8 | yes |
| TypeScript API | off | 3 | 203,852 | 0.1545 | 8 | yes |
| TypeScript API | on | 1 | 134,729 | 0.1405 | 6 | yes |
| TypeScript API | on | 2 | 134,869 | 0.0487 | 6 | yes |
| TypeScript API | on | 3 | 133,638 | 0.1059 | 6 | yes |

Every run in both arms fixed the bug, passed the check and left the tests unchanged.

## Limits

Three projects and three runs per arm is a small sample, and each task is a short bug fix. The saving grows with the share of the session that is command output, so long test-and-fix loops save more and sessions spent reading and writing code save less.
