# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-18

First public release.

### Added

- Output condenser for test, build, lint and install runs: errors with their context, warnings, head and tail; the full output stays on disk and its path is named.
- Exit marker that keeps a failed run's whole output and its real exit status.
- Repeat guard for re-runs whose long output has not changed.
- Read outline for whole-file reads of long source and Markdown files.
- Loop guard for the same failure three times in a row, on commands and edits.
- Model routing and a short report contract for untyped subagents.
- Context diet for the skill and agent listings and rarely used tool schemas.
- Compaction instructions that keep the task, decisions, open failures and log paths.
- `/lean` command: tokens saved this session and in all sessions, on/off switch, reset.
- Safe failure handling: fails open, never loses an exit status, keeps full logs only in the session scratchpad, bounded reads of very large outputs, log retention.

[1.0.0]: https://github.com/doancan/lean-context/releases/tag/v1.0.0
