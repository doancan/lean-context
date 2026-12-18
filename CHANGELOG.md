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

### Added

- Context guard: one note when the main conversation's context passes 70% (keep reads narrow, delegate wide searches) and one past 85% (keep the plan and references written down before compaction). Both re-arm after a compaction.
- `/lean` shows Claude Code's own figures for the session: context fill, cost estimate, prompt cache state and the last cache-miss causes.

### Changed

- The subagent report contract asks for narrow reads: locate with `grep -n` first, read the range, and read a whole large file only when all of it is needed.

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

[Unreleased]: https://github.com/doancan/lean-context/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/doancan/lean-context/releases/tag/v1.0.0
