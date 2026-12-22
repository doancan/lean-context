// Detects a loop that is going nowhere: the same action failing the same way
// again and again. The tracker is an immutable record per agent; state.ts
// keeps the latest one and adds the returned nudge to what the model reads.

import { PLUGIN_NAME } from './name'



const REPEAT_THRESHOLD = 3
const HISTORY_LIMIT = 12
// A command that waits before it looks (`sleep 60; grep -q done log`) is meant to be repeated.
const WAITS_FIRST = /^sleep \d/
// How many failed, in the forms runners' summaries take. Any other number beside
// a failure (a time, a pid, `attempt 3 failed`) changes with each try of a loop.
const FAILURE_COUNT = new RegExp(
  [
    String.raw`^\s*Tests:?\s.*?\b(\d+) failed\b`, // jest, vitest
    String.raw`^[\s=]*(\d+) (?:failed|failing|fail|failures?|errors?)(?=\s*$|,| in | \()`, // pytest, mocha, bun
    String.raw`\b\d+ [a-z]+(?: [a-z]+)?[,;] (\d+) (?:failed|failures?|errors?)\b`, // cargo, rspec, gradle, pytest
    String.raw`\b(?:found|problems? \(|due to|with) ?(\d+) (?:previous )?(?:failures?|errors?)\b`, // mypy, eslint, rustc, XCTest
    String.raw`\bFAILED \((?:failures|errors)=(\d+)`, // unittest
    String.raw`\bFailures: (\d+)`, // PHPUnit
  ].join('|'),
  'i',
)
const MAX_COUNTS = 3
// Enough of a line to tell failures apart; a longer one (a minified file, a blob) is not worth the time.
const MAX_LINE_CHARS = 500

export type Attempt = {
  /** What was tried: a normalized command, or `Edit <path>`. */
  readonly action: string
  /** How it failed; empty when it succeeded. */
  readonly failure: string
}

export type StuckTracker = { readonly history: readonly Attempt[] }

export const EMPTY_TRACKER: StuckTracker = { history: [] }

export type StuckVerdict = {
  readonly tracker: StuckTracker
  /** Set once the same failure repeats REPEAT_THRESHOLD times in a row. */
  readonly nudge?: string
}

export function recordAttempt(tracker: StuckTracker, attempt: Attempt): StuckVerdict {
  const history = [...tracker.history, attempt].slice(-HISTORY_LIMIT)
  const next: StuckTracker = { history }
  if (attempt.failure.length === 0 || WAITS_FIRST.test(attempt.action)) return { tracker: next }

  const repeats = countTrailingRepeats(history)
  // Nudge at the threshold and every further threshold, not on each retry.
  const isDue = repeats >= REPEAT_THRESHOLD && repeats % REPEAT_THRESHOLD === 0
  return isDue ? { tracker: next, nudge: nudgeFor(attempt, repeats) } : { tracker: next }
}

function countTrailingRepeats(history: readonly Attempt[]): number {
  const last = history.at(-1)
  if (last === undefined) return 0
  let count = 0
  for (const attempt of [...history].reverse()) {
    if (attempt.action !== last.action || attempt.failure !== last.failure) break
    count++
  }
  return count
}

function nudgeFor(attempt: Attempt, repeats: number): string {
  return [
    `${PLUGIN_NAME}: "${attempt.action.slice(0, 120)}" has failed ${repeats} times in a row with the same error.`,
    'Retrying unchanged will not help. Stop and diagnose: read the exact error, state one hypothesis,',
    'check it with a single targeted command, then change the approach. If the fix needs a decision',
    "that is the user's, or two different approaches have failed, ask the user instead of looping.",
  ].join(' ')
}

/** A stable action key: whitespace folded, so cosmetic edits count as the same try. */
export function normalizeAction(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * A failure signature that ignores timings, addresses and counters, but not how
 * many tests or checks failed: fewer of them is progress, not a loop.
 */
export function failureSignature(errorText: string): string {
  const failureLines = errorText
    .split('\n')
    .filter(line => /error|fail|exception|panic|not found|denied|cannot/i.test(line))
    .map(line => line.slice(0, MAX_LINE_CHARS))
  const signature = failureLines
    .slice(0, 5)
    .join('\n')
    .replace(/\b0x[0-9a-f]+\b/gi, '#')
    .replace(/\d+(\.\d+)?\s?(ms|s|sec|seconds)\b/g, '#')
    .replace(/\d+/g, '#')
    .slice(0, 400)
  if (signature.length === 0) return errorText.slice(0, 200)
  const counts = failureLines
    .map(line => FAILURE_COUNT.exec(line)?.slice(1).find(count => count !== undefined))
    .filter(count => count !== undefined)
    .slice(-MAX_COUNTS)
  return counts.length === 0 ? signature : `${signature} [${counts.join(',')}]`
}
