# 0007. Keep a subagent's cache while it waits, and choose knowingly to lose it

- Status: Accepted
- Date: 2026-12-29
- Extends decisions 2 and 5 of [0004](0004-aim-at-subagent-calls.md) and decision 2 of [0006](0006-inform-the-choice-where-it-is-made.md).

## Context

Two long sessions on two real projects (Claude Code 2.1.355 to 2.1.358, plugin 1.2.0) were measured from their transcripts, each request counted once. At list prices they cost $1,307, of which $1,170 in 58 subagents. More than half of that was cache writes, not reads:

| Subagent cache writes | Cost | Requests |
| --- | --- | --- |
| Whole context written again after its five-minute cache expired | $366 | 352 |
| New content, request by request | $199 | 9,103 |
| After a compaction | $41 | 115 |
| Everything else | $10 | 171 |

What came before the 352:

- **An agent that had ended its turn was woken: 253 times, $261.** 137 times ($136) by the end of a command it had left running, 114 times ($124) by a message from its caller. The agent held 225k tokens on average, and the median wake came 18 minutes after its last request. 108 of the messages ($122) went to agents of 120k tokens or more, 66 of them reviewers.
- **Sleeps of one message: 81 times, $88.** Claude Code runs the Bash calls of one message one after another unless it knows them to be read-only. Agents had learned that a command is cut at 180 s, and sent two to four sleeps of about 175 s together to wait longer; the next request came after 340 to 700 s.

Other ideas were measured and dropped:

- **A smaller compaction window for subagents.** After the 115 compactions agents held 98k tokens and then re-read about 50k more than usual, which leaves a simulated gain of 2 to 4%, before any loss of quality.
- **Waking a sleep when the background task ends.** Of 60 hours slept, 1.2 were spent after the task had ended.

## Decision

1. **A subagent's leading sleep ends before its cache does.** When `sleep N` starts a subagent's Bash command and would run past the lifetime of its last request (as `$.agent.list()` reports it, less 30 s), it is cut to what is left and a line says so. Only a bare sleep, or one followed by commands that only read (`tail`, `grep`, `gh pr checks`), is cut: what follows then runs early, which a test run or a `kill` must not. The rest runs as written, and the guards that compare commands see the sleep the model wrote. A wait for a marked task gets the same limit; one cut this way does not give the task up. Nothing is cut when the cache is already lost, its lifetime is an hour and not at risk, or the context is under 60k tokens.
2. **The first message that would wake a large cold agent is held once.** `SendMessage` to an agent at rest that holds 120k tokens or more, after its cache expired, returns what the wake costs and the alternative: a new agent with the report, the diff and the paths. Its sender's next message goes through; another sender is told once too. 0006 refused nothing, because a refused wake could lose the end of a command. Claude Code drops a finished agent from its list, so the plugin remembers each agent's size and last request from its report. This holds only a sender's message, never the engine's own wake, and never a second time.
3. **The report note is given on a one-hour cache too**, and names the lifetime the agent has.
4. **The model reminder reads the task when the description names only its subject.** "Trash for work items, API" on opus got none. An explicit model is still never changed.
5. **The README recommends `subagentPromptCacheTtl: "1h"`** for sessions whose subagents wait or are returned to. The plugin cannot set it, and it is not right for every session: a one-hour write costs 2 times the input price against 1.25. It also covers what decision 2 cannot: an agent woken by its own command.

## Consequences

- A held message costs its sender one more request. The choice stays the sender's: when it always sends again, nothing is saved.
- A cut sleep can lead to one more request, which reads the context where the alternative writes it: at 225k tokens about $0.05 against $1.13 on Opus 5.6.
- A new agent does not know what the old one knew. The held message says when to wake it anyway.
- Replaying the two sessions gives up to 4% less subagent cost for decision 1 (3% with the limit to reads). With decision 2 the total is 7%, 11% or 16% when senders follow the advice 30%, 50% or 100% of the time. A one-hour cache gives 9% whatever the agents do, and 12 to 15% together with decision 2. These are simulations, which price a new agent at 93k tokens and count no extra requests.
- Measured on one situation (three runs per arm, [benchmark](../benchmark.md#140-a-late-follow-up)): the sender followed the advice each time, the re-review cost 69% less, and both planted bugs were found in every run. A coordinator that already starts a new reviewer gains nothing.
