# Architecture

lean-context is a Claude Code hooks module: `hooks/hooks.json` names `hooks/register.ts`, whose `register` function adds every hook when the plugin loads. There is no build step and no dependency: Claude Code runs the TypeScript itself.

What each hook does for the user is in the README's [What it does](../../README.md#what-it-does) table. This page is about how the code is put together.

## Layers

Dependencies point one way, from the edge to the core:

```
register.ts            wiring: which event runs which code, and the glue around it
  │
  ├─ bash-pipeline.ts, saved-output.ts, status-bar.tsx    the edge: everything that calls $
  │     │
  │     └─ state.ts    session state, the on/off switch, tallies and their persistence
  │
  └─ pure core         no $, no I/O, no clock: text in, text or a decision out
        condense, command-policy, exit-marker, background-wait, repeat-guard, read-outline,
        stuck, agent-router, cold-agent, cache-deadline, context-guard, context-diet, guidance,
        ledger, usage-report, reach
```

- **Pure core.** Each module takes plain values and returns plain values. Core modules import `config.ts` (shared names and limits), `name.ts`, the types in `types/`, and one another, never an edge module. This is where nearly all the behaviour is, and `tests/core.test.ts` tests it directly.
- **Edge.** The modules that read saved outputs, write full logs, draw the status line or keep state call `$`; so does `register.ts`, and nothing in the core does. `tests/hooks.test.ts` and `tests/robustness.test.ts` drive them through Claude Code's test kit, with the engine's answers stubbed, failures included.
- **Wiring.** `register.ts` chooses which code runs for which event and holds the glue that needs `$` there: the `/lean` command, delivering the context note, and the `.catch` paths that keep an exit status when a hook fails. Decisions it makes come from the core.

## Module map

| Module | Concern |
| --- | --- |
| `condense.ts` | The condenser, with a failure and a success profile |
| `command-policy.ts` | Which commands are runners, content reads or neither |
| `exit-marker.ts` | The exit-status line appended to runner commands, and the status-keeping wrapper of background commands |
| `repeat-guard.ts` | The unchanged re-run check |
| `read-outline.ts` | The outline of a long file |
| `stuck.ts` | The loop tracker |
| `agent-router.ts` | Model routing, the report contract and the reminder for an explicit opus on implementation work |
| `cold-agent.ts` | The note on a large finished agent's report, and what a message that wakes a cold one costs |
| `cache-deadline.ts` | How long a subagent's prompt cache still lasts, and a sleep cut to fit it |
| `background-wait.ts` | Recognises a subagent's poll of a marked background task and turns it into one wait for the task's status line |
| `context-guard.ts` | The context fill notes |
| `context-diet.ts` | The listing and tool-schema diet |
| `guidance.ts` | The system-prompt section and the compaction instructions |
| `ledger.ts` | The tallies and every line that reports them |
| `usage-report.ts` | Claude Code's session figures in `/lean` |
| `reach.ts` | Whether the prompt-side parts ran |
| `bash-pipeline.ts` | What a finished Bash call shows the model |
| `saved-output.ts` | Reading Claude Code's saved outputs; writing and pruning full logs |
| `status-bar.tsx` | The line under the prompt |
| `state.ts` | Session state, the switch, and the tallies' persistence |
| `config.ts` | Shared names and limits |
| `name.ts` | The plugin's name, in one place |
| `register.ts` | Wiring, the `/lean` command and note delivery |

`types/index.d.ts` is the `$.state` contract: the one value the plugin keeps there, the session tally, so a hot reload does not lose it.

## Principles

- **Fail open.** When the plugin cannot do its part (a log cannot be written, a saved output cannot be read, a store read fails), Claude Code's own result goes through unchanged. The plugin may save less; it never hides a failure. See [Reliability](../../README.md#reliability).
- **Report only what is true.** Figures shown to the user are estimates labelled as such, savings and extra output are counted apart, and no share is shown that could read as session-wide. See [ADR 0002](../decisions/0002-count-savings-and-extra-output-apart.md).
- **Main conversation only, where it matters.** Notes about the context fill go to the main conversation's model calls, never to subagents or to other plugins' calls.
