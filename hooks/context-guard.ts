// Past a point every tool result is carried by every later request, and a
// compaction summary keeps only what was written down. Two one-shot notes tell
// the model where the context stands: from 70%, keep what it adds small; from
// 85%, keep the plan and references written so they survive the summary. Never
// a reason to stop early: auto-compaction exists. Pure numbers in, text out.

import { PLUGIN_NAME } from './name'

/** The level warned at so far; none yet. */
export const NO_CONTEXT_WARNING = 0
// Fill levels (whole percent of the window) that each raise their note once.
const KEEP_SMALL_AT = 70
const COMPACTION_NEAR_AT = 85
// A fill below this means the context was compacted or cleared: both notes may be raised again.
const REARM_BELOW = 40

export type ContextStep = { readonly warnedAt: number; readonly note?: string }

function noteFor(level: number, percent: number): string {
  if (level === COMPACTION_NEAR_AT) {
    return `[${PLUGIN_NAME}: the context is ${percent}% full and will be compacted soon. ` +
      'Keep the plan, open items and key file:line references written down (in your messages or a notes file) so they survive the summary, and keep reads narrow.]'
  }
  return `[${PLUGIN_NAME}: the context is ${percent}% full. From here keep what you add small: ` +
    'locate with grep -n before reading, read ranges rather than whole files, and hand wide searches to a subagent that reports back a summary.]'
}

/** The guard after a measurement: a note when the fill first crosses a level since the last re-arm. */
export function advanceContextGuard(warnedAt: number, percent: number | undefined): ContextStep {
  if (percent === undefined) return { warnedAt }
  if (percent < REARM_BELOW) return { warnedAt: NO_CONTEXT_WARNING }
  const level = percent >= COMPACTION_NEAR_AT ? COMPACTION_NEAR_AT : percent >= KEEP_SMALL_AT ? KEEP_SMALL_AT : NO_CONTEXT_WARNING
  if (level <= warnedAt) return { warnedAt }
  return { warnedAt: level, note: noteFor(level, percent) }
}
