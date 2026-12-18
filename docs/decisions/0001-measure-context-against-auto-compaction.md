# 0001. Measure the context against the auto-compaction threshold, at each call

- Status: Accepted
- Date: 2026-12-17

## Context

The context guard tells the model, once, that the context is filling up, and again shortly before auto-compaction, so it keeps what it adds small and writes down what must survive the summary.

The first design compared `context.percent` with fixed thresholds whenever `session.measure` fired. Two facts made that design fail in practice:

- `context.percent` is a share of the model's context window (1M tokens on current models), while Claude Code compacts far earlier, at its own auto-compaction threshold (around 360k tokens in our runs). Measured against the window, the notes would fire after compaction had already happened, or never.
- `session.measure` fires at the end of a user turn, not after each model call. A long autonomous turn, where the context grows fastest, was never measured until it was over.

A 62-step run confirmed it: no note fired, and Claude Code compacted at about 359k tokens.

## Decision

At each Bash or Read call of the main conversation, the guard reads `$.session.usage()` (free, no request) and compares the context's tokens with `breakdown.autoCompactThreshold` from `$.session.usage({ breakdown: 'summary' })`. The threshold is cached per model window and read again when the window changes or after a compaction. When auto-compaction is off, there is no threshold and no note. The notes fire past 70% and 85% of the way to the threshold, once each, and re-arm after a compaction.

## Consequences

- The notes now fire where they help: the same 62-step run got both notes before each of its compactions, and again after the guard re-armed.
- The guard depends on two Claude Code figures: the usage reading and the breakdown's threshold. If either is unavailable, the guard stays silent and logs that once; nothing else in the plugin is affected.
- The check rides on Bash and Read calls, which made up over 90% of tool output in the real sessions we measured. A turn that grows the context only through other tools is measured at its next Bash or Read call.
- Whether the notes lower cost or raise quality in long sessions is measured separately; this decision only makes them fire at the right time.
