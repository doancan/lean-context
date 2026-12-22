# 0006. Inform the choice where it is made: nested agents, cold agents, long files

- Status: Accepted
- Date: 2026-12-22
- Extends decision 4 of [0004](0004-aim-at-subagent-calls.md) to subagents; an explicit model is still never changed.

## Context

An audit of four real sessions put 93% of their cost in subagents. Four things stood out:

- **Opus for well-specified implementation work: $465, of which $369 in agents that other agents started.** The reminder of 0004 reached the main conversation only.
- **Agents woken cold: 184 times, $180 (9%).** An agent that had finished was woken after the prompt cache's five minutes and wrote its whole context again: 79 times by its caller's message ($71), 78 times by the end of a command it had left running ($77). At 187k tokens one cold wake costs about as much as 20 polls.
- **The read outline often did not help.** In 20 of 27 outlined reads the model went on to read at least 95% of the rest. The outline finds no TypeScript arrow function or method, so for some files it named almost nothing.
- **The loop guard took progress for a loop.** "17 failed", "9 failed" and "2 failed" had one signature, and a repeated wait counted as a repeated failure.

## Decision

1. **The model reminder goes to whoever chose the model**, a subagent included, and the report contract names the model each kind of work needs, since it arrives before the choice.
2. **A large agent's report says what a late message to it costs.** From 120k tokens, when its cache lasts five minutes, the plugin adds one note with the size, and the advice to start a new agent with the report for later follow-up. Below that a new agent, which starts with about 45k tokens and must find its way again, costs about as much. Nothing is refused: an agent whose wake is refused would never hear that its command ended.
3. **The report contract asks a subagent not to end its turn while a command it needs is running**, up to half an hour, where waiting costs less than a cold wake.
4. **The outline steps in only where Claude Code's Read would stop at a first page** (past 2,000 lines) and only if it names at least one declaration per 100 lines.
5. **The number of failures a runner's summary gives is part of a failure's signature**, and a command that starts with `sleep` is never counted as a loop.

## Consequences

- These are advice, except 4 and 5: what they save depends on the model following them. The amounts above are what the patterns cost, not a saving, and no saving is claimed until a run measures one.
- The report contract grows by about 100 tokens for every subagent.
- Files of 600 to 2,000 lines are read as asked again.
- `$.agent.list()` gives the size and cache lifetime. If it fails, the report is delivered as written.
