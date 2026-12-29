# lean-context

[![CI](https://github.com/doancan/lean-context/actions/workflows/ci.yml/badge.svg)](https://github.com/doancan/lean-context/actions/workflows/ci.yml)

A Claude Code plugin that keeps long sessions lean and on track. It works in every session once installed, with no command to run.

Long test runs, builds and retries fill the context window fast. lean-context cuts that down without hiding what matters: failures come first, with their context, a condensed output names the log that holds the rest, and a failed command is never reported as a pass.

## Results

Measured on three real projects (a Rust workspace, a TypeScript API and a React app), each given the same bug-fix task with the plugin on and off, three runs per arm. The first run of each arm was left out because of its cold prompt cache.

| Project | Tokens | Cost |
| --- | --- | --- |
| Rust workspace | −25.7% | −27.5% |
| React app | −37.9% | −29.5% |
| TypeScript API | −34.2% | −30.9% |
| **Total** | **−33.0%** | **−29.4%** |

Every run in both arms fixed the bug, passed the project's own check and left the tests untouched. Your results depend on how much of your session is command output. The method and every run's raw numbers are in [docs/benchmark.md](docs/benchmark.md). These results were measured with 1.0.0; three runs per arm show the direction, not an exact size. A comparison of 1.2.0 with 1.1.0 showed no gain that holds up ([details](docs/benchmark.md#120-against-110)). 1.4.0 was measured on one situation only: a change sent back to a finished reviewer after its cache expired. The re-review cost 69% less and the session 16% less, with the same bugs found ([details](docs/benchmark.md#140-a-late-follow-up)).

## Install

Requires Claude Code 2.1.333 or later. At the prompt of a terminal session:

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

There is nothing to call. In the terminal, a line under the prompt says the plugin is on and, once it has trimmed an output, the tokens saved so far (green) and what it did (dim), for example `lean-context ✓ ~12.4k tokens saved · 7 outputs trimmed · 2 agents routed · 3 polls made waits`. Tokens are estimated at four characters each. A turn that saved 5k tokens or more ends with one dim line saying so. One command reports and controls the rest:

| Command | Effect |
| --- | --- |
| `/lean` | Tokens saved this session and across all sessions, what is active, and Claude Code's own figures for the session: tokens toward auto-compaction, cost estimate and prompt cache |
| `/lean off` · `/lean on` | Switch the plugin off or on: at once for output and tools, from the next request for the system-prompt section |
| `/lean reset` | Clear the tallies |

## What it does

| Part | Event | Effect |
| --- | --- | --- |
| Context diet | `prompt.attachment`, `tool.describe` | The skill and agent listings sent with every request keep each name with a short description: its first sentence, the sentence that says when to use it, and any "do not use" rule. The using-superpowers primer is replaced by its rules alone. `Workflow`, `ScheduleWakeup` and `ListAgents` move behind ToolSearch, so their schemas load only when needed. |
| Exit marker | `tool.call` on Bash | A runner command (tests, builds, installs, linters, scripts) gets `echo "[lean-context exit $?]"` appended, unless that would change what it does (`exec`, `trap`, `exit`, an open heredoc, or a `cd` in the main conversation). Claude Code then keeps the whole output, even of a failure it would otherwise cut to about 10,000 characters. lean-context reads the status back and reports a failure as a failure. A marked command whose status line is missing is reported as status unknown. One moved to the background past its timeout reports exit 0 from its task; the model is told to read the `[lean-context exit N]` line at the end of its output instead. A command sent to the background on purpose keeps its own status (see Background waits). |
| Output condenser | `tool.run` on Bash | Long output of a routine run (a test, build, lint or install task) reaches the model as errors with their context, warnings, head and tail; failures are shown whole while they fit. Repeats are folded, and colour codes and progress bars are stripped. A pass gets a smaller share than a failure; a run whose status the command hides (`npm test; echo "exit=$?"`) is given a failure's share. The full output is named in the last line (Claude Code's saved copy, or a log in the session scratchpad), so nothing is lost. Output read as content (`cat`, `git diff/log/show`, `gh pr/issue/api/run/repo`, `curl`, `kubectl logs`, a command ending in `grep`/`head`/`tail`/`jq` …) is never touched. Other commands, and runners that print data (`python3 report.py`, `terraform plan`), are condensed only when Claude Code would cut them anyway. When condensed output had already been cut by Claude Code, the last line says so. |
| Repeat guard | `tool.run` on Bash, `tool.check`, `prompt.submit` | A command re-run whose long output is byte-for-byte the same as its previous run gets a pointer to that earlier output instead of the text again. Any tool or command that may change files, a new prompt, or a compaction clears the memory first. |
| Read outline | `tool.call` on Read | A whole-file Read of a source or Markdown file over 2,000 lines (and between 48 KiB and 4 MiB), about where Claude Code's own Read stops at a first page, shows the first 250 lines and an outline of its declarations with line numbers. The model then reads the part it needs with offset and limit. A file whose outline would name little is read as asked. |
| Loop guard | `tool.run` on Bash, Edit, Write | When the same command, or the same edit, fails the same way three times in a row, the model is told to stop retrying, diagnose, and change approach or ask. Timings, counters and addresses are ignored when comparing failures, but not the number of failures a runner's summary gives: fewer is progress. A command that starts with `sleep` is never counted. |
| Agent router | `tool.call` on Agent | Applies only to an untyped subagent (`general-purpose`, `claude` or none) with no model chosen. Intent is read from English keywords in the task, and a few Turkish ones. Architecture, review, security and debugging work goes to opus, implementation and fixes to sonnet, lookups to haiku. An explicit model, and any typed agent's own model, is never changed. Every subagent gets a short report contract, which also names the model its own agents need. When the main conversation or a subagent gives opus to well-specified implementation work, the result carries a one-line reminder that sonnet fits it for less (Sonnet 5.6 costs half of Opus 5.6); the model is not changed. |
| Cold agent note | `agent.report` | The report of a subagent that holds 120k tokens or more ends with a note: how long its cache lasts, and that a later message to it writes the whole context again, so later follow-up is cheaper in a new agent given the report. |
| Cold wake | `tool.call` on SendMessage | The first message to such an agent after its cache expired is held once, with what the wake costs. Sent again, it goes through. |
| Cache deadline | `tool.call` on Bash | In a subagent, a leading `sleep` that would outlast the agent's prompt cache is cut to end before it, and a line says so. Only a bare sleep or one before commands that only read is cut. Commands of one message that are not plain reads run one after another, so three sleeps of 175 s in one message would otherwise cost a rewrite of the whole context. Contexts under 60k tokens are left alone. |
| Background waits | `tool.call` and `tool.run` on Bash | A command run in the background runs in a subshell and ends its output with `[lean-context exit N]`; its task still reports the command's own status. In a subagent, a poll of such a task (`sleep 30` or longer, then a read of its output file) waits for that line, at most 165 s (under the engine's 180 s limit for a background subagent's command), so one call replaces several. A task still running at the cap, such as a server, is named in the output and its later polls run as written. In a subagent, a runner with no timeout of its own gets 240 s before it moves to the background. |
| Context guard | `tool.call` on Bash and Read | At each Bash or Read call of the main conversation, reads how far the context is toward Claude Code's auto-compaction threshold (set by Claude Code, often far below the model's window). The first call past 70% carries a one-line note: keep what is added small, read ranges, hand wide searches to a subagent. Past 85% a second note asks to keep the plan, open items and file:line references written down so they survive compaction. Both notes re-arm after a compaction; subagents never get them, and with auto-compaction off there are none. |
| Compaction | `session.compact` | The summarizer is told to keep the task, decisions, changed files, open failures with file:line, the verify commands and the full-output log paths. |
| Guidance | `prompt.compose` | One constant system-prompt section: work lean, stop loops, hold an architectural quality bar, verify before calling work done. It is constant so the prompt cache holds. |
| Ledger | `ui.render` on the status line, `turn.complete`, `/lean` | The status line shows the tokens saved and what was done; it shows no percentage, because the plugin's share is of the outputs it trimmed, not of the session. Where the plugin showed more than Claude Code would have (errors and the tail of a large output, where Claude Code shows only a short preview), that amount is counted on its own, as tokens kept past the preview, and never subtracted from or added to the saving. A settings `statusLine` command and other plugins keep their rows above it. `/lean` reports this session and all sessions, and `/lean reset` clears the tallies. The session tally survives a hot reload of the plugin; at session end it is added to the lifetime tally with a conditional write, so two sessions ending together do not lose each other's numbers. |
| Reach report | `/lean` | While on, says whether the prompt guidance and context diet took effect. On a Team or Enterprise account Claude Code's organization guard skips the prompt events of user plugins; lean-context then reports "not reached this session" and does not work around it. Output condensing, the loop guard and agent routing still run there. |
| Log retention | `session.start` | At each session start, keeps the newest 200 full logs in the session scratchpad and removes older ones (a single long session can pass 200 until the next start). Only regular `bash-*.log` files of its own are touched. |

### Keep waiting subagents cached for an hour

A subagent's prompt cache lasts five minutes. If your subagents wait for long commands or CI, or are messaged again after they report, set this in `settings.json` (Claude Code 2.1.242 or later):

```json
{ "subagentPromptCacheTtl": "1h" }
```

A one-hour write costs 2 times the input price against 1.25, so sessions of short subagents that nobody returns to cost more with it. The plugin then holds a message only after the hour. Changing it while subagents run makes each write its context once more. See [ADR 0007](docs/decisions/0007-keep-the-cache-or-choose-to-lose-it.md).

### Make every agent start smaller

Each subagent starts with the listing of your skills and agents, and re-reads it on every call. These are your settings, so lean-context does not change them:

- `/skill-doctor` shows what each skill costs and how often it is used. Turn off unused plugins in `/plugin`.
- `/skills` sets a skill to name only, or hides it from the model (the [`skillOverrides`](https://code.claude.com/docs/en/skills#override-skill-visibility-from-settings) setting).
- `skillListingBudgetFraction` caps the whole listing.

## Reliability

- It fails open. If a log cannot be written or a saved output cannot be read, the output goes through unchanged.
- An exit status is never lost. If the Bash hook throws or runs past its time budget, a `.catch` reads the marker (from the result, or from the last 4 KiB of Claude Code's saved copy, whatever its size) and turns a non-zero exit into an error. A pass loses its marker line.
- With no session scratchpad, nothing is written anywhere else: output that would need a full log is shown whole instead.
- A saved output past 8 MiB is read as its first and last 4 MiB, with a line naming the file for the middle, so the hook stays well inside its 10-second budget.
- The on/off switch is read from the store once per prompt, not once per hook, and `/lean on|off` takes effect at once. A stored tally that is missing or corrupt counts as zero.

## Documentation

How the plugin is built, what it stores (and that it sends nothing), the design decisions behind it, troubleshooting and the release procedure are in [docs/](docs/README.md).

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). The two checks CI runs, against the oldest supported and the current Claude Code:

```
claude plugin validate --strict .
claude plugin test .
```

Security issues: see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
