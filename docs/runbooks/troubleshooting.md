# Troubleshooting

Start with `/lean`: it says whether the plugin is on, what it did this session, and whether its prompt-side parts took effect. For anything else, start Claude Code with `claude --debug` and look for lines that begin with `lean-context:`.

## The line under the prompt is missing

- **Not a terminal session.** The status line row is a terminal feature. In the desktop app and IDEs, use `/lean`.
- **The plugin is not loaded.** `claude plugin list` should show `lean-context@lean-context` as enabled. Restart Claude Code after installing or updating.
- **Your own status command fills the space.** A settings `statusLine` command keeps its rows; when it uses every row Claude Code gives the status line, the plugin adds none. Shorten the command's output by a line.
- **Claude Code is too old.** Compare `claude --version` with the version the README's [Install](../../README.md#install) section requires.

## `/lean` says the prompt guidance or context diet was "not reached this session"

On a Team or Enterprise account, Claude Code's organization guard skips the prompt events of user plugins (a debug log says `prompt.compose bypassed by cc-plugin-sec-default`). The system-prompt section and the listing diet then do not run, and by Claude Code's documentation neither do the compaction instructions; output condensing, the loop guard and agent routing still do. Nothing needs fixing on your side.

## The context notes never appear

The notes come at the first Bash or Read call of the main conversation past 70%, and past 85%, of the way to auto-compaction. They do not appear:

- when auto-compaction is off (`/lean` then says "auto-compaction is off"),
- in subagents, by design,
- when the plugin is off,
- when Claude Code could not report the context fill or the threshold; one dim line in the transcript then says the context is not watched for now.

## An output looks cut short

That is the condenser. The footer names the full log (`…/lean-context/bash-<id>.log` in the session scratchpad); the model reads the part it needs from there. To see every output whole for a while, run `/lean off`, and `/lean on` to resume.

## A result says its exit status is unknown

The plugin appends a status line to runner commands and reads it back. When the line is missing from the output (something else cut or rewrote the output), the plugin says the status is unknown rather than guess. Treat the run as possibly failed and check it.

A runner command that moved to the background is different: its result says so, and the model reads the `[lean-context exit N]` line from the finished output.

## The tallies look wrong

The figures are estimates at four characters per token. Savings and output kept past Claude Code's preview are counted apart and never netted ([ADR 0002](../decisions/0002-count-savings-and-extra-output-apart.md)). `/lean reset` clears both tallies.

## Reporting a problem

Open an issue with the bug template: your Claude Code version, the plugin version, what you ran, what you expected, and the `lean-context:` lines from `claude --debug`. Remove anything private from logs first.
