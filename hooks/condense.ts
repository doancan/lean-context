// Pure core of the plugin: turns a long command output into the lines a reader
// needs to act on (errors with their context, warnings, head and tail) and
// says what it left out. No I/O here; bash-pipeline.ts decides when to call it.

export type CondenseOptions = {
  /** Outputs at or under both limits are returned untouched. */
  readonly maxLines: number
  readonly maxChars: number
  readonly headLines: number
  readonly tailLines: number
  readonly contextBefore: number
  readonly contextAfter: number
  /** Cap on error lines plus their context; the rest is counted, not shown. */
  readonly maxErrorLines: number
  /** Cap on the characters error lines and their context take, whatever their count. */
  readonly maxErrorChars: number
  readonly maxWarningLines: number
  /** How many times one error message is shown before the rest are only counted. */
  readonly maxSameError: number
  readonly maxLineChars: number
  /** Below this saving the original is kept: a marginal cut is not worth the gaps. */
  readonly minSavingRatio: number
}

/** A failed (or unknown) run: room for the failures, their context and the summary. */
const FAILURE_OPTIONS: CondenseOptions = {
  maxLines: 80,
  maxChars: 6000,
  headLines: 10,
  tailLines: 30,
  contextBefore: 2,
  contextAfter: 6,
  maxErrorLines: 200,
  maxErrorChars: 8000,
  maxWarningLines: 15,
  maxSameError: 3,
  maxLineChars: 400,
  minSavingRatio: 0.25,
}

/** A run that passed: its summary is what matters; stray error-like lines get a small share. */
const SUCCESS_OPTIONS: CondenseOptions = {
  ...FAILURE_OPTIONS,
  headLines: 5,
  tailLines: 20,
  contextAfter: 2,
  maxErrorLines: 20,
  maxErrorChars: 1500,
  maxWarningLines: 6,
}


/** The profile for a run's outcome; an unknown outcome is read as a failure, the safe side. */
export function optionsFor(exitCode: number | undefined): CondenseOptions {
  return exitCode === 0 ? SUCCESS_OPTIONS : FAILURE_OPTIONS
}

export type CondenseResult = {
  readonly text: string
  readonly isCondensed: boolean
  readonly totalLines: number
  readonly keptLines: number
}

// CSI and OSC escape sequences (colors, cursor moves, hyperlinks).
const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

const ERROR_PATTERN =
  /\b(?:error|errors|fail|failed|failure|failures|failing|panic|panicked|exception|traceback|assert|assertion|expected|received|fatal|segmentation fault|undefined reference|cannot find|no such file|not found|timed out|timeout|unhandled|uncaught|mismatch|diff)\b|✗|✘|✕|×|❌|\bFAIL\b|\bERR!|^\s*at .+[:(]\d+|^\s*-->\s|^\s*File ".+", line \d+|^[\w./\\-]+\.\w+:\d+(?::\d+)?/i

const WARNING_PATTERN = /\bwarn(?:ing|ings)?\b|⚠/i

// Lines that report counts ("0 failed", "no errors") are summaries, not failures.
const BENIGN_PATTERN =
  /\b0 (?:failed|failures|errors?|fail)\b|\bno (?:errors?|failures?)\b|\berrors?: 0\b|\bfailed: 0\b/i

// Lines a runner marks as passing, whatever words the test's name holds.
// Progress lines ("started", "RUN") name a test before it has any outcome.
const PASS_PATTERN =
  /^\s*(?:✔|✓|√|ok\b|PASS\b|\(pass\)|--- PASS:|◇|▶|=== (?:RUN|PAUSE|CONT|NAME)\b)|\bpassed\b(?! *: *0)|\bstarted\.?$/

const MAX_SAME_WARNING = 2

type LineKind = 'error' | 'warning' | 'plain'

export function condense(
  raw: string,
  options: CondenseOptions = FAILURE_OPTIONS,
): CondenseResult {
  const lines = normalizeLines(raw)
  const isSmall = lines.length <= options.maxLines && raw.length <= options.maxChars
  if (isSmall) {
    return { text: raw, isCondensed: false, totalLines: lines.length, keptLines: lines.length }
  }

  const collapsed = collapseRepeats(lines)
  const kept = selectLines(collapsed, options)
  const text = render(collapsed, kept, options)
  const isWorthIt = text.length <= raw.length * (1 - options.minSavingRatio)
  if (!isWorthIt) {
    return { text: raw, isCondensed: false, totalLines: lines.length, keptLines: lines.length }
  }

  return { text, isCondensed: true, totalLines: lines.length, keptLines: kept.size }
}

/** Strips escapes and keeps only what a carriage-return progress bar ended on. */
export function normalizeLines(raw: string): string[] {
  return raw
    .replace(ANSI_PATTERN, '')
    .split('\n')
    .map(line => {
      const segments = line.split('\r').filter(segment => segment.length > 0)
      return (segments.at(-1) ?? '').trimEnd()
    })
}

/** Folds runs of identical lines into one line with a count. */
export function collapseRepeats(lines: readonly string[]): string[] {
  const out: string[] = []
  let runLine: string | undefined
  let runCount = 0
  const flush = () => {
    if (runLine === undefined) return
    if (runCount > 2) out.push(`${runLine}  [×${runCount}]`)
    else for (let copy = 0; copy < runCount; copy++) out.push(runLine)
  }
  for (const line of lines) {
    if (line === runLine) {
      runCount++
      continue
    }
    flush()
    runLine = line
    runCount = 1
  }
  flush()
  return out
}

export function classify(line: string): LineKind {
  if (line.trim().length === 0) return 'plain'
  if (PASS_PATTERN.test(line) && !/\bfail(?:ed|ure)?\b|✘|✗/i.test(line)) return 'plain'
  if (ERROR_PATTERN.test(line) && !BENIGN_PATTERN.test(line)) return 'error'
  if (WARNING_PATTERN.test(line)) return 'warning'
  return 'plain'
}

function selectLines(lines: readonly string[], options: CondenseOptions): Set<number> {
  const kept = new Set<number>()
  const total = lines.length
  for (let index = 0; index < Math.min(options.headLines, total); index++) kept.add(index)
  for (let index = Math.max(0, total - options.tailLines); index < total; index++) kept.add(index)

  let errorLines = options.maxErrorLines
  let errorChars = options.maxErrorChars
  const kinds = lines.map(classify)
  const errorIndexes = distinctErrors(lines, kinds, options.maxSameError)
  const take = (index: number): boolean => {
    if (kept.has(index)) return true
    const cost = Math.min((lines[index] ?? '').length, options.maxLineChars) + 1
    if (errorLines <= 0 || cost > errorChars) return false
    kept.add(index)
    errorLines--
    errorChars -= cost
    return true
  }

  // Errors themselves first, so a run with hundreds of failures still lists
  // as many as fit; their context only from what budget is left.
  for (const index of errorIndexes) {
    if (!take(index)) break
  }
  for (const index of errorIndexes) {
    const from = Math.max(0, index - options.contextBefore)
    const to = Math.min(total - 1, index + options.contextAfter)
    for (let near = from; near <= to; near++) {
      if (!take(near)) return withWarnings(lines, kinds, kept, options.maxWarningLines)
    }
  }

  return withWarnings(lines, kinds, kept, options.maxWarningLines)
}

/** Adds warnings without context, each distinct one twice at most, up to `budget`. */
function withWarnings(
  lines: readonly string[],
  kinds: readonly LineKind[],
  kept: Set<number>,
  budget: number,
): Set<number> {
  let left = budget
  const seen = new Map<string, number>()
  kinds.forEach((kind, index) => {
    if (kind !== 'warning' || left <= 0 || kept.has(index)) return
    const shape = errorShape(lines[index] ?? '')
    const count = seen.get(shape) ?? 0
    seen.set(shape, count + 1)
    if (count >= MAX_SAME_WARNING) return
    kept.add(index)
    left--
  })

  return kept
}

/**
 * The error lines worth showing: each distinct message (digits and quoted
 * names folded) at most `maxSame` times, so a failure repeated across
 * hundreds of tests reads as a few lines, the rest counted in the gaps.
 */
function distinctErrors(lines: readonly string[], kinds: readonly LineKind[], maxSame: number): number[] {
  const seen = new Map<string, number>()
  const picked: number[] = []
  kinds.forEach((kind, index) => {
    if (kind !== 'error') return
    const signature = errorShape(lines[index] ?? '')
    const count = seen.get(signature) ?? 0
    seen.set(signature, count + 1)
    if (count < maxSame) picked.push(index)
  })
  return picked
}

function errorShape(line: string): string {
  return line
    .replace(/(["'`‘’“”]).*?\1/g, 'Q')
    .replace(/[\w.~-]*\/[\w./@+-]+/g, 'P')
    .replace(/\[[\d.]+m?s\]/g, '')
    .replace(/\d+/g, '#')
    .replace(/\s+>\s+.*$/, ' > …')
    .trim()
}

function render(
  lines: readonly string[],
  kept: ReadonlySet<number>,
  options: CondenseOptions,
): string {
  const out: string[] = []
  let gapStart = -1
  const closeGap = (end: number) => {
    if (gapStart < 0) return
    const skipped = lines.slice(gapStart, end)
    out.push(describeGap(skipped))
    gapStart = -1
  }

  lines.forEach((line, index) => {
    if (!kept.has(index)) {
      if (gapStart < 0) gapStart = index
      return
    }
    closeGap(index)
    out.push(clipLine(line, options.maxLineChars))
  })
  closeGap(lines.length)

  return out.join('\n')
}

function describeGap(skipped: readonly string[]): string {
  const errors = skipped.filter(line => classify(line) === 'error').length
  const warnings = skipped.filter(line => classify(line) === 'warning').length
  const parts = [`${skipped.length} lines omitted`]
  if (errors > 0) parts.push(`${errors} more error-like`)
  if (warnings > 0) parts.push(`${warnings} warnings`)
  return `    … [${parts.join(', ')}] …`
}

function clipLine(line: string, maxChars: number): string {
  if (line.length <= maxChars) return line
  return `${line.slice(0, maxChars)}…[+${line.length - maxChars} chars]`
}
