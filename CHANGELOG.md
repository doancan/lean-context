# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

Each release lists its changes under these headings, in this order, and leaves
out the ones it has nothing for:

- **Added**: new features.
- **Changed**: changes to existing behaviour, including improvements to output, savings or speed.
- **Deprecated**: features that will be removed in a coming release.
- **Removed**: features removed in this release.
- **Fixed**: bug fixes.
- **Security**: fixes and hardening that affect what the plugin reads, writes or removes.

## [Unreleased]

## [1.2.0] - 2026-12-20

### Added

- In a subagent, a poll of a background task (`sleep 30` or longer, then a read of the task's output) waits until the task ends, at most 165 s, and then runs the read, so one call replaces several. A task still running at the cap is named in the output and not held again. `/lean` and the status line count these as polls made waits.
- A command run in the background runs in a subshell and ends its output with `[lean-context exit N]`, which is what a poll waits for. The task still reports the command's own exit status.
- When the main conversation gives opus to well-specified implementation work, the Agent result carries a one-line reminder that sonnet fits it for less (Sonnet 5.5 costs half of Opus 5.5). The model chosen is not changed.

### Changed

- In a subagent, a runner command with no timeout of its own gets 240 s before it moves to the background, not 120 s.
- The subagent report contract asks for fewer calls: read-only commands batched, and one sleep of 60 to 110 s rather than many short polls. The system-prompt guidance says which model fits which subagent work.

## [1.1.0] - 2026-12-18

### Added

- Context guard: one note when the main conversation passes 70% of the way to Claude Code's auto-compaction threshold (keep reads narrow, delegate wide searches) and one past 85% (keep the plan and references written down before compaction). Both re-arm after a compaction.
- A one-line summary after a turn that saved 5k tokens or more.
- `/lean` shows Claude Code's own figures for the session: tokens and how far they are toward auto-compaction, cost estimate, prompt cache state and the last cache-miss causes.

### Changed

- The status line is drawn by the plugin: green while it reports a saving, dim otherwise, with no warning mark and the name shown once. It is there from the start of a session, shows tokens saved and what was done (outputs trimmed, agents routed, loop nudges), and no longer shows a percentage that could read as session-wide. Output shown beyond Claude Code's preview (errors and a tail kept on purpose) is counted on its own as tokens kept past the preview, in the status line and in `/lean`, and is no longer netted against the saving; `/lean` no longer shows a percentage either. A tally stored by 1.0 is read the same way.

### Fixed

- The stated minimum Claude Code version was too old for the plugin to load. It is now 2.1.333, and every change is tested against it.

## [1.0.0] - 2026-12-18

First public release.

### Added

- Output condenser for test, build, lint and install runs: errors with their context, warnings, head and tail. The full output stays on disk and its path is named.
- Exit marker that keeps a failed run's whole output and its real exit status.
- Repeat guard for re-runs whose long output has not changed.
- Read outline for whole-file reads of long source and Markdown files.
- Loop guard for the same failure three times in a row, on commands and edits.
- Model routing and a short report contract for untyped subagents.
- Context diet for the skill and agent listings and for rarely used tool schemas.
- Compaction instructions that keep the task, decisions, open failures and log paths.
- `/lean` command: tokens saved this session and in all sessions, an on/off switch, and a reset.
- Reach report in `/lean`, saying when an organization's policy keeps the prompt-side features from running.
- Failure handling that fails open and never loses an exit status, including when a hook throws or runs out of time.
- Bounded reads of very large saved outputs: the first and last 4 MiB past 8 MiB.

### Security

- Full logs are written only to the session's own scratchpad. With none, nothing is written and the output is shown whole.
- Log retention removes only the plugin's own regular `bash-*.log` files, never a link or any other file.
- Policy plugins seated above user plugins are respected, never worked around.

[Unreleased]: https://github.com/doancan/lean-context/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/doancan/lean-context/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/doancan/lean-context/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/doancan/lean-context/releases/tag/v1.0.0
