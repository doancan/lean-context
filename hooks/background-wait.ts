// A subagent waiting on a background task tends to poll it: `sleep 60; cat
// …/tasks/<id>.output`, again and again. Each poll is a request that re-reads
// the whole context, so a short sleep on a long task costs several. A task the
// plugin marked ends its output with a status line, so a poll of one can wait
// for that line instead, and return as soon as the task is done.
//
// The wait is capped below the engine's foreground limit for a background
// subagent's command (180 s): past it the poll itself would move to the
// background, and the subagent would poll the poll. That also keeps the next
// request well inside the prompt cache's five-minute lifetime.

import { MARKER_GREP_PATTERN } from './exit-marker'
import { PLUGIN_NAME } from './name'

/** The longest a rewritten poll waits. */
export const BACKGROUND_WAIT_SECONDS = 165
/** The Bash timeout a rewritten poll needs: the wait, then the check it ends with. */
export const BACKGROUND_WAIT_TIMEOUT_MS = 175_000
// A shorter sleep checks on a task (has the server started?) rather than waits
// for it to end, so it is left as written.
const MIN_WAIT_SLEEP_SECONDS = 30
// How often the wait looks at the output's end; the look reads a few hundred bytes.
const LOOK_INTERVAL_SECONDS = 2
// The status line is the output's last; this much of the end always holds it.
const OUTPUT_TAIL_BYTES = 512

export type Poll = {
  /** The background task the poll reads, as its output file names it. */
  readonly taskId: string
  /** What the model runs after its sleep: the read of the output, kept as written. */
  readonly check: string
}

const LEADING_SLEEP = /^\s*sleep\s+(\d+)\s*(?:;|&&)\s*([\s\S]+)$/
// Claude Code writes a background task's output to `…/tasks/<task id>.output`.
const TASK_OUTPUT = /\/tasks\/([A-Za-z0-9_-]+)\.output/

/** The poll a command is: a sleep of a waiting length, then a read of a task's output. */
export function parsePoll(command: string): Poll | undefined {
  const sleep = LEADING_SLEEP.exec(command)
  if (sleep === null) return undefined
  const [, seconds = '', check = ''] = sleep
  if (Number(seconds) < MIN_WAIT_SLEEP_SECONDS) return undefined
  const output = TASK_OUTPUT.exec(check)
  if (output === null) return undefined
  return { taskId: output[1] ?? '', check }
}

/**
 * The line a wait prints when the task is still running at its end; it names
 * the task. A wait cut short to keep the cache says nothing of how long the
 * task will take, so only a full one gives the task up.
 */
export function stillRunningNote(taskId: string, seconds: number = BACKGROUND_WAIT_SECONDS): string {
  return seconds < BACKGROUND_WAIT_SECONDS
    ? `[${PLUGIN_NAME}: task ${taskId} is still running; waited ${seconds} s, so this context stays cached]`
    : `[${PLUGIN_NAME}: task ${taskId} still running after ${seconds} s; a further poll of it is not held]`
}

const STILL_RUNNING = new RegExp(`\\[${PLUGIN_NAME}: task ([A-Za-z0-9_-]+) still running after`)

/** The task a wait gave up on, read from its output; undefined when it ended in time. */
export function gaveUpOn(output: string): string | undefined {
  return STILL_RUNNING.exec(output)?.[1]
}

/** Single quotes for the shell: the path is the engine's, but a quote in it must not end the word. */
function quoted(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

/**
 * The poll as one wait: until the status line ends the task's output (its
 * path as the engine reported it) or `seconds` pass, then the model's check.
 */
export function waitingPoll(poll: Poll, outputPath: string, seconds: number = BACKGROUND_WAIT_SECONDS): string {
  const deadline = 'lean_context_until'
  const isDone = `tail -c ${OUTPUT_TAIL_BYTES} ${quoted(outputPath)} 2>/dev/null | grep -q '${MARKER_GREP_PATTERN}'`
  return (
    `${deadline}=$((SECONDS + ${seconds})); ` +
    `while [ "$SECONDS" -lt "$${deadline}" ] && ! ${isDone}; do sleep ${LOOK_INTERVAL_SECONDS}; done; ` +
    `${isDone} || echo ${quoted(stillRunningNote(poll.taskId, seconds))}; ` +
    poll.check
  )
}
