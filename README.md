# lean-context

A Claude Code plugin that keeps long sessions lean and on track. It works in every session once installed, with no command to run.

Long test runs, builds and retries fill the context window fast. lean-context cuts that down without hiding what matters: every failure reaches the model with its context, the full output is always one `grep` away, and a failed command is never reported as a pass.

## Results

Measured on three real projects (a Rust workspace, a TypeScript API and a React app), each given the same bug-fix task with the plugin on and off, three runs per arm. The first run of each arm was left out because of its cold prompt cache.

| Project | Tokens | Cost |
| --- | --- | --- |
| Rust workspace | −25.7% | −27.5% |
| React app | −37.9% | −29.5% |
| TypeScript API | −34.2% | −30.9% |
| **Total** | **−33.0%** | **−29.4%** |

Every run in both arms fixed the bug, passed the project's own check and left the tests untouched. Your results depend on how much of your session is command output. The method and every run's raw numbers are in [docs/benchmark.md](docs/benchmark.md).

## Install

Requires Claude Code 2.1.275 or later. At the prompt of a terminal session:

```
/plugin install lean-context --marketplace doancan/lean-context
```

Answer `y` to add the marketplace, then pick a scope (user scope loads it in every session). From a shell:

```
claude plugin install lean-context --marketplace doancan/lean-context
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `doancan/lean-context`, then Add plugin.

## Update

```
claude plugin marketplace update lean-context
claude plugin update lean-context@lean-context
```

Restart Claude Code to load the new version. To remove it: `claude plugin uninstall lean-context@lean-context`.

## Usage

There is nothing to call. In the terminal, a line under the prompt says the plugin is on and, once it has trimmed an output, the tokens saved so far (green) and what it did (dim), for example `lean-context ✓ ~12.4k tokens saved · 7 outputs trimmed · 2 agents routed`. Tokens are estimated at four characters each. A turn that saved 5k tokens or more ends with one dim line saying so. One command reports and controls the rest:

| Command | Effect |
| --- | --- |
| `/lean` | Tokens saved this session and across all sessions, what is active, and Claude Code's own figures for the session: tokens toward auto-compaction, cost estimate and prompt cache |
| `/lean off` · `/lean on` | Switch the plugin off or on: at once for output and tools, from the next request for the system-prompt section |
| `/lean reset` | Clear the tallies |

## What it does

| Part | Event | Effect |
| --- | --- | --- |
| Context diet | `prompt.attachment`, `tool.describe` | The skill and agent listings sent with every request keep each name with a short description: its first sentence, the sentence that says when to use it, and any "do not use" rule. The using-superpowers primer is replaced by its rules alone. `Workflow`, `ScheduleWakeup` and `ListAgents` move behind ToolSearch, so their schemas load only when needed. |
| Exit marker | `tool.call` on Bash | A runner command (tests, builds, installs, linters, scripts) gets `echo "[lean-context exit $?]"` appended. Claude Code then keeps the whole output, even of a failure it would otherwise cut to about 10,000 characters. lean-context reads the status back and reports a failure as a failure. A marked command whose status line is missing is reported as status unknown. One moved to the background (asked for, or past its timeout) reports exit 0 from its task; the model is told to read the `[lean-context exit N]` line at the end of its output instead. |
| Output condenser | `tool.run` on Bash | Long runner output reaches the model as errors with their context, warnings, head and tail. Repeats are folded, and colour codes and progress bars are stripped. A pass gets a smaller share than a failure. The full output is named in the last line (Claude Code's saved copy, or a log in the session scratchpad), so nothing is lost. Output read as content (`cat`, `git diff/log/show`, `gh pr/issue/api/run/repo`, `curl`, `kubectl logs`, a command ending in `grep`/`head`/`tail`/`jq` …) is never touched. Other commands are condensed only when Claude Code would cut them anyway. |
| Repeat guard | `tool.run` on Bash, `tool.check`, `prompt.submit` | A command re-run whose long output is byte-for-byte the same as its previous run gets a pointer to that earlier output instead of the text again. Any tool or command that may change files, a new prompt, or a compaction clears the memory first. |
| Read outline | `tool.call` on Read | A whole-file Read of a source or Markdown file over 600 lines (and between 16 KiB and 4 MiB) shows the first 250 lines and an outline of its declarations with line numbers. The model then reads the part it needs with offset and limit. |
| Loop guard | `tool.run` on Bash, Edit, Write | When the same command, or the same edit, fails the same way three times in a row, the model is told to stop retrying, diagnose, and change approach or ask. Timings, counters and addresses are ignored when comparing failures. |
| Agent router | `tool.call` on Agent | Applies only to an untyped subagent (`general-purpose`, `claude` or none) with no model chosen. Intent is read from English keywords in the task, and a few Turkish ones. Architecture, review, security and debugging work goes to opus, implementation and fixes to sonnet, lookups to haiku. An explicit model, and any typed agent's own model, is never changed. Every subagent gets a short report contract. |
| Context guard | `tool.call` on Bash and Read | At each Bash or Read call of the main conversation, reads how far the context is toward Claude Code's auto-compaction threshold (set by Claude Code, often far below the model's window). The first call past 70% carries a one-line note: keep what is added small, read ranges, hand wide searches to a subagent. Past 85% a second note asks to keep the plan, open items and file:line references written down so they survive compaction. Both notes re-arm after a compaction; subagents never get them, and with auto-compaction off there are none. |
| Compaction | `session.compact` | The summarizer is told to keep the task, decisions, changed files, open failures with file:line, the verify commands and the full-output log paths. |
| Guidance | `prompt.compose` | One constant system-prompt section: work lean, stop loops, hold an architectural quality bar, verify before calling work done. It is constant so the prompt cache holds. |
| Ledger | `ui.render` on the status line, `turn.complete`, `/lean` | The status line shows the tokens saved and what was done; it shows no percentage, because the plugin's share is of the outputs it trimmed, not of the session. Where the plugin showed more than Claude Code would have (errors and the tail of a large output, where Claude Code shows only a short preview), that amount is counted on its own, as tokens kept past the preview, and never subtracted from or added to the saving. A settings `statusLine` command and other plugins keep their rows above it. `/lean` reports this session and all sessions, and `/lean reset` clears the tallies. The session tally survives a hot reload of the plugin; at session end it is added to the lifetime tally with a conditional write, so two sessions ending together do not lose each other's numbers. |
| Reach report | `/lean` | While on, says whether the prompt guidance and context diet took effect. On a Team or Enterprise account an organization's policy plugin can answer the prompt events above user plugins; lean-context then reports "not reached this session" and does not work around it. Output condensing, the loop guard and agent routing still run there. |
| Log retention | `session.start` | At each session start, keeps the newest 200 full logs in the session scratchpad and removes older ones (a single long session can pass 200 until the next start). Only regular `bash-*.log` files of its own are touched. |

## Reliability

- It fails open. If a log cannot be written or a saved output cannot be read, the output goes through unchanged.
- An exit status is never lost. If the Bash hook throws or runs past its time budget, a `.catch` reads the marker (from the result, or from the last 4 KiB of Claude Code's saved copy, whatever its size) and turns a non-zero exit into an error. A pass loses its marker line.
- With no session scratchpad, nothing is written anywhere else: output that would need a full log is shown whole instead.
- A saved output past 8 MiB is read as its first and last 4 MiB, with a line naming the file for the middle, so the hook stays well inside its 10-second budget.
- The on/off switch is read from the store once per prompt, not once per hook, and `/lean on|off` takes effect at once. A stored tally that is missing or corrupt counts as zero.

## Project layout

- `hooks/condense.ts`: the condenser, with a failure and a success profile.
- `hooks/command-policy.ts`: which commands are runners, content reads or neither.
- `hooks/exit-marker.ts`: the exit-status line appended to runner commands.
- `hooks/status-bar.tsx`: the line under the prompt.
- `hooks/repeat-guard.ts`: the unchanged re-run check.
- `hooks/read-outline.ts`: the outline of a long file.
- `hooks/stuck.ts`: the loop tracker.
- `hooks/agent-router.ts`: model routing and the report contract.
- `hooks/context-guard.ts`: the context fill notes.
- `hooks/usage-report.ts`: Claude Code's session figures in `/lean`.
- `hooks/context-diet.ts`: the listing and tool-schema diet.
- `hooks/guidance.ts`: the system-prompt section and the compaction instructions.
- `hooks/ledger.ts`: the tallies.
- `hooks/reach.ts`: whether the prompt-side parts ran.
- `hooks/config.ts`: shared names and limits.
- `hooks/state.ts`: the in-memory state, the switch, and the tallies' persistence.
- `hooks/saved-output.ts`: reading Claude Code's saved outputs, writing and pruning full logs.
- `hooks/bash-pipeline.ts`: what a finished Bash call shows the model.
- `hooks/register.ts`: wiring only.
- `types/index.d.ts`: the `$.state` contract.
- `tests/`: unit and hook tests.
- `docs/benchmark.md`: how the results were measured.

## Development

Run the plugin from a working copy, then the test suite:

```
claude --plugin-dir /path/to/lean-context
claude plugin test /path/to/lean-context
claude plugin validate /path/to/lean-context
```

Claude Code writes the type definitions to `.claude-plugin/types/` when it loads the plugin; `tsc -p .` then type-checks it against them.

## License

[MIT](LICENSE)
