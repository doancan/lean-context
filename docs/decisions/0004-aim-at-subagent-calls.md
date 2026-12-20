# 0004. Aim at subagent calls: waits for polls, longer runner timeouts in subagents, a model reminder

- Status: Accepted
- Date: 2026-12-20

## Context

The plugin was built around the size of Bash output in the main conversation. A measurement of four long sessions on three real projects (Claude Code 2.1.348 to 2.1.352, two of the sessions with the plugin and two from before it was installed) showed where the money goes, at list prices:

| Part | Cost | Share |
| --- | --- | --- |
| All four sessions | $1,592 | |
| Subagents | $1,403 | 88% |
| Subagents on opus | $1,276 | 80% |
| Main conversations | $189 | 12% |

A subagent's cost is its number of model calls times the context each call re-reads: 250 to 700 calls each, with the context growing to the compaction threshold (about 366k tokens). Cache reads were 60% of subagent cost, cache writes 21% and output 19%.

With the plugin on, the average Bash result was 40% smaller (1,526 against 2,558 characters), but Bash output is a small part of the cost, which is why the plugin saved little in these sessions. Three patterns stood out:

- **Polling.** Subagents waited on background builds and tests with `sleep N; cat …/tasks/<id>.output`, again and again: 3,037 calls, $147 (9%). 1,124 of the sleeps were shorter than 150 s. A subagent hears of no task ending, so it polls.
- **Explicit opus on implementation work.** Every Agent call in these sessions named its model, so the router, which only fills in a missing model, never acted. Many named opus for well-specified implementation ("Fix network and SSH findings"). Sonnet's price is half of Opus's on every token type.
- **Many small calls.** 21% of subagent calls were a single read-only call right after another; each re-read the whole context.

The prompt cache lives five minutes. In the same data, 69 requests after a gap of 270 s or more rewrote the whole cache, at $44, so a call that waits longer than that costs more than the polls it saves.

## Decision

1. **A background command gets a status line of its own.** A Bash call with `run_in_background` runs as `{ <command>\n}; s=$?; echo "[lean-context exit $s]"; (exit $s)`: its task still reports the command's own exit status, and its output ends with the marker. A runner moved to the background by its timeout already ends with the marker. The plugin remembers both tasks.
2. **A poll of such a task becomes one wait.** A Bash call that is `sleep N` (30 ≤ N < 240) followed by a read of a remembered task's output file is rewritten to wait until the marker appears or 240 s pass, then run the same read. It returns as soon as the task ends, and one call replaces several. A shorter sleep is a check (has the server started?), and a longer one already waits, so both are left alone. 240 s keeps the next request inside the cache's lifetime.
3. **A subagent's runner gets 240 s before moving to the background.** A runner command in a subagent with no timeout of its own gets 240 s instead of Claude Code's 120 s, so a build of two to four minutes ends in one call with no polling. The main conversation keeps the default: it is told when a task ends, and the person may be waiting on it.
4. **An explicit model is still never changed.** When the main conversation names opus for work the router reads as well-specified implementation, the Agent result carries a one-line reminder that sonnet fits such work at half the price. The system-prompt guidance states the same rule. The choice stays the caller's, because a wrong downgrade costs quality and the router reads intent from a short description ("List PR 8 inline text editors" is implementation, not a lookup).
5. **The report contract asks subagents for fewer calls:** batch read-only commands, and wait with one sleep of up to 230 s rather than many short polls.

Lowering the compaction window for subagents was considered and deferred. Simulated, a 200k window cut subagent cache reads by about 30%, but the engine keeps a large tail after a compaction (median 147k tokens), and the simulation could not count the re-reading that lost detail causes. It needs a controlled run before it ships.

## Consequences

- The poll wait counts in the ledger as `polledWaits`, shown as "polls made waits", so the user sees it work. It is not counted as tokens saved, because the polls it replaced never happened and cannot be measured.
- A background command's output now ends with a status line, and a task the model reads by hand shows it.
- Polls of tasks the plugin did not mark (a log a command writes itself, a server started with `&`) are left as written: 43% of the measured polls. The contract line is the only lever there.
- No new saving is claimed in the README until a before-and-after run on long delegated work measures one.
