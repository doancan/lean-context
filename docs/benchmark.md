# Benchmark

How the numbers in the README were measured, with every run's raw result. They were measured with 1.0.0.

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

## 1.2.0 against 1.1.0

**This comparison shows no gain that holds up.** An earlier version of this page and the README read it as a 24.5% cut in cost. A re-analysis of the same 30 runs on 2026-12-22 withdrew that:

| Runs counted | Cost ratio, 1.2.0 to 1.1.0 |
| --- | --- |
| All | 0.755 |
| Run 1 of each arm left out, as in the results above | 0.910 |
| Run 1 and pu-agents left out | 0.995 |

The ratio is the geometric mean of the per-task ratios of mean cost.

- In four of the five tasks 1.1.0 ran first and paid for the cold prompt cache.
- In pu-agents, the main model chose haiku for one subagent in all three 1.2.0 runs and in no 1.1.0 run. Every such call named its model, so the plugin's router did not make that choice.
- Claude Code's organization guard skipped the plugin's prompt hooks in all 30 runs, so neither the system-prompt section nor the listing diet was tested.

Run on 2026-12-20 with Claude Code 2.1.353, main model sonnet, the installed plugin disabled, arms shuffled per rep, three reps per task and arm (30 runs, the `.tmp/eval` harness). Four tasks are the real-project tasks above; `sd-slow` is synthetic: a small Python package whose suite takes 150 s, fixed by one background subagent. Every run in both arms passed its check.

| Task | 1.1.0 mean $ | 1.2.0 mean $ | Mean change | 1.1.0 median $ | 1.2.0 median $ | p |
| --- | --- | --- | --- | --- | --- | --- |
| pu-agents (multi-agent fix) | 0.312 | 0.179 | −42.4% | 0.290 | 0.181 | 0.10 |
| mp-fix | 0.113 | 0.067 | −40.2% | 0.071 | 0.069 | 0.60 |
| cy-fix | 0.099 | 0.072 | −27.5% | 0.073 | 0.071 | 0.40 |
| cy-explore (three subagents) | 0.352 | 0.325 | −7.8% | 0.321 | 0.335 | 0.80 |
| sd-slow (synthetic) | 0.189 | 0.202 | +6.5% | 0.204 | 0.235 | 0.70 |
| **Pooled cost ratio** | | | **0.755** (95% CI 0.620–0.940) | | | |

Limits: three reps per task, so no single task's change is significant, and the pooled interval holds the tasks fixed, which makes it too narrow. The poll wait did not fire: in `sd-slow` both arms' subagents waited by other means (one set its own long timeout, one polled a log it wrote itself, which the plugin leaves alone). Its saving shows only in long sessions with background builds, and is to be measured there with the transcripts of real sessions.
