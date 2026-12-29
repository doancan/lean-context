# Data and privacy

lean-context runs inside Claude Code on your machine. It makes no network requests and sends no telemetry: there is no server, account or API key.

## What it keeps

| What | Where | Contents | How long |
| --- | --- | --- | --- |
| On/off switch | Claude Code's store for this plugin (`enabled`) | `true` or `false` | Until changed with `/lean on` or `/lean off` |
| Lifetime tally | Claude Code's store for this plugin (`lifetime`) | Counts only: outputs condensed, characters before and after, characters shown beyond Claude Code's preview, agents routed, loop nudges | Until `/lean reset` |
| Session tally | Claude Code's session state for this plugin | The same counts, for this session | The session; it survives a hot reload of the plugin |
| Full logs | `lean-context/` inside the session's scratchpad, as `bash-<call id>.log` | The complete output of a runner command the plugin condensed, when Claude Code had not already saved it | The newest 200 are kept; older ones are removed when a session starts |

The tallies hold numbers, never commands, file names or output.

## Full logs

When the plugin condenses a long output that Claude Code has not saved to disk itself, it writes the whole output to the session's scratchpad so the model can `grep` or `sed` it instead of running the command again. Two things follow:

- A full log holds whatever the command printed. If a command prints a secret, the log holds it, just as Claude Code's own saved copy of a large output does. Don't print secrets in commands you run through Claude Code.
- Nothing is written outside the scratchpad. A session without one gets the output shown whole instead, and nothing is written at all.

The scratchpad is Claude Code's own per-session folder; Claude Code decides how long it lasts.

## What it reads

- The output of Bash calls, as Claude Code passes it to the plugin.
- A file the model reads whole, to decide whether it is long enough for an outline and to build one.
- Claude Code's list of the session's agents: their size, state and the time of their last request, to tell whether an agent's prompt cache still holds.
- A subagent's task text, to choose a model for an untyped subagent.
- Claude Code's saved copy of a large output (the path Claude Code reports), to read its last bytes for the exit status and its failures. A copy over 8 MiB is read as its first and last 4 MiB.
- Claude Code's session figures (context size, auto-compaction threshold, cost estimate, prompt cache), all computed locally, for the context guard and `/lean`.

## What the model sees from it

- A short section in the system prompt with working guidance, and instructions for what a compaction summary must keep.
- Shorter skill and agent listings, and rarely used tools' descriptions slimmed.
- Runner commands with an exit-status line appended, and their condensed output with a footer naming the full log.
- Commands run in the background, wrapped in a subshell that prints their exit-status line and keeps their status; a subagent's poll of such a task, rewritten into one wait of at most 165 s.
- For a whole-file read of a long source or Markdown file, its first 250 lines and an outline with line numbers.
- One-line notes: a re-run whose output did not change, a retry loop, the context filling up.
- The report contract added to every subagent's prompt, and a model chosen for an untyped subagent where none was set.
- A note at the end of a large subagent's report, with the size of its context.

The README's [What it does](../../README.md#what-it-does) table gives the exact rules for each.

`/lean off` stops all of it at once, apart from the system-prompt section, which goes from the next request.
