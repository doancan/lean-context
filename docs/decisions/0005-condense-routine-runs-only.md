# 0005. Condense a pass only when the run is routine, and mark only commands the marker cannot change

- Status: Accepted
- Date: 2026-12-22
- Corrects a fact in [0004](0004-aim-at-subagent-calls.md) (see Consequences); its decisions stand.

## Context

One list of runner programs decided two things: whether a command gets the exit marker, and whether its output is condensed. An audit of 1.2.0 showed that the two need different answers.

- `python3 report.py`, `cargo tree`, `terraform plan`, `docker compose logs` and `git diff && cargo test` are runners by their program, but what they print is what the model asked for. Of a 200-row table, 25 rows reached it.
- The marker makes a failed command succeed for the shell. Claude Code carries a `cd` to the main conversation's next call only after a success, so a failed `cd web && npm test` left the next call in `web`. `exec`, `trap … EXIT`, a final `exit` and an open heredoc lost the status or put the marker line somewhere else.
- A failure without its marker (`npm test || exit 2`) reaches the plugin already cut by Claude Code. The plugin called the cut text the full output and advised against a re-run.
- Failures of one shape were shown three at a time, whatever room was left: of 12 failing jest tests, 5 kept their title and 5 of 24 difference lines were shown.

## Decision

1. **Marking stays wide.** Every runner is marked, so a long failure keeps its status and full log, except where the marker would change the command: `exec`, `trap` or `exit` as a command, an open heredoc, and in the main conversation a change of directory. A subagent's directory change ends with its call, so it is still marked.
2. **Condensing asks for a routine run.** A run is routine when every command on the line is a test, build, lint or install task, or one from a short list that prints next to nothing (`cd`, `export`, `mkdir`, `git pull`). A command the plugin does not know, or a check asked for data (`pytest --collect-only`, `eslint -f json`), makes it not routine. A routine run's output is condensed as before. Any other runner's output is shown whole up to about the length Claude Code itself would cut: 30,000 characters for a pass, and 9,500 for a failure, which leaves room for the exit code under the 10,000 limit. A failure past that length is condensed however little it saves, since it would be cut otherwise.
3. **A cut output is called that.** When the plugin condenses such an output, it keeps Claude Code's own line about the cut, and the footer says that the rest was not kept.
4. **Failures are shown whole while they fit.** First a few errors of each shape, then the failures' titles (with the place a compiler names right under them), then whole failures, then the rest, each while there is room. Titles are recognised by the form common runners give them; a failure in another form is found by its words alone, and one with neither can still be left out. A condensed text stays under 9,000 characters, so Claude Code does not cut it again.

## Consequences

- Passing runs of the project's own scripts are no longer trimmed under 30,000 characters. In four real sessions, 859 of 1,934 runner commands were routine. The saving this gives up is small: condensing as a whole netted about zero in those sessions, partly because the model went back to the log.
- A failed run with many failures is shown at greater length than in 1.2.0.
- In the main conversation, a failed `cd web && npm test` gets Claude Code's own cut of a long failure, with no full log. `npm --prefix web test` and the like keep it.
- 0004 says that a subagent hears of no background task ending. Claude Code now sends a background subagent a notification. Its waits stay: a subagent that ends its turn and is woken after the prompt cache's five minutes writes its whole context again, which at 187k tokens costs about as much as 20 polls. In those sessions, 78 such wakes came from a command's notification and cost $77.
