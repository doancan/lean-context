// A model waiting on a background task tends to poll it: `sleep 60; cat
// …/tasks/<id>.output`, again and again. Each poll is a request that re-reads
// the whole context, so a short sleep on a long task costs several. A task the
// plugin marked ends its output with a status line, so a poll of one can wait
// for that line instead, and return as soon as the task is done.
//
// The wait is capped below the prompt cache's five-minute lifetime: the request
// after a longer wait would write the whole context to the cache again, which
// costs more than the polls it saved.

import { MARKER_GREP_PATTERN } from './exit-marker'

/** The longest a rewritten poll waits; a sleep this long or longer is left as written. */
export const BACKGROUND_WAIT_SECONDS = 240
// A shorter sleep checks on a task (has the server started?) rather than waits
// for it to end, so it is left as written.
const MIN_WAIT_SLEEP_SECONDS = 30
/** The Bash timeout a rewritten poll needs: the wait, then the check it ends with. */
export const BACKGROUND_WAIT_TIMEOUT_MS = 270_000
// How often the wait looks at the output's end; the look reads a few hundred bytes.
const LOOK_INTERVAL_SECONDS = 2
// The status line is the output's last; this much of the end always holds it.
const OUTPUT_TAIL_BYTES = 512

export type Poll = {
  /** The background task the poll reads, as its output file names it. */
  readonly taskId: string
  readonly outputPath: string
  /** What the model runs after its sleep: the read of the output, kept as written. */
  readonly check: string
}

const LEADING_SLEEP = /^\s*sleep\s+(\d+)\s*(?:;|&&)\s*([\s\S]+)$/
// Claude Code writes a background task's output to `…/tasks/<task id>.output`.
const TASK_OUTPUT = /(\/[^\s"';|&]*\/tasks\/([A-Za-z0-9_-]+)\.output)/

/** The poll a command is: a sleep of a waiting length, under the cap, then a read of a task's output. */
export function parsePoll(command: string): Poll | undefined {
  const sleep = LEADING_SLEEP.exec(command)
  if (sleep === null) return undefined
  const [, seconds = '', check = ''] = sleep
  const sleepSeconds = Number(seconds)
  if (sleepSeconds < MIN_WAIT_SLEEP_SECONDS || sleepSeconds >= BACKGROUND_WAIT_SECONDS) return undefined
  const output = TASK_OUTPUT.exec(check)
  if (output === null) return undefined
  const [, outputPath = '', taskId = ''] = output
  return { taskId, outputPath, check }
}

/** The poll as one wait: until the task's status line appears or the cap passes, then its check. */
export function waitingPoll(poll: Poll): string {
  const deadline = 'lean_context_until'
  const isDone = `tail -c ${OUTPUT_TAIL_BYTES} '${poll.outputPath}' 2>/dev/null | grep -q '${MARKER_GREP_PATTERN}'`
  return (
    `${deadline}=$((SECONDS + ${BACKGROUND_WAIT_SECONDS})); ` +
    `while [ "$SECONDS" -lt "$${deadline}" ] && ! ${isDone}; do sleep ${LOOK_INTERVAL_SECONDS}; done; ` +
    poll.check
  )
}
