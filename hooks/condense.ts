// Pure core of the plugin: turns a long command output into the lines a reader
// needs to act on (errors with their context, warnings, head and tail) and
// says what it left out. No I/O here; bash-pipeline.ts decides when to call it.

import { MAX_WHOLE_ERROR_CHARS } from './config'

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
  /** The most lines a failure's block takes from its title on; 0 keeps no blocks. */
  readonly maxBlockLines: number
  readonly maxWarningLines: number
  /** How many errors of one shape come before the failures' titles and blocks; more follow only if they still fit. */
  readonly maxSameError: number
  readonly maxLineChars: number
  /** Below this saving the original is kept: a marginal cut is not worth the gaps. */
  readonly minSavingRatio: number
  /** Past this the original would be cut on its way to the model, so any saving is worth it. */
  readonly maxWholeChars: number
}

/** A failed (or unknown) run: room for the failures, their context and the summary. */
const FAILURE_OPTIONS: CondenseOptions = {
  maxLines: 80,
  maxChars: 6000,
  headLines: 10,
  tailLines: 30,
  contextBefore: 2,
  contextAfter: 6,
  maxErrorLines: 400,
  maxErrorChars: 8000,
  maxBlockLines: 25,
  maxWarningLines: 15,
  maxSameError: 3,
  maxLineChars: 400,
  minSavingRatio: 0.25,
  maxWholeChars: MAX_WHOLE_ERROR_CHARS,
}

/** A run that passed: its summary is what matters; stray error-like lines get a small share. */
const SUCCESS_OPTIONS: CondenseOptions = {
  ...FAILURE_OPTIONS,
  headLines: 5,
  tailLines: 20,
  contextAfter: 2,
  maxErrorLines: 20,
  maxErrorChars: 1500,
  maxBlockLines: 0,
  maxWarningLines: 6,
  maxWholeChars: Number.POSITIVE_INFINITY,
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

/**
 * A condensed text's upper limit. Claude Code cuts an error past 10,000
 * characters again; the exit code, the footer and a loop note need the rest.
 */
export const MAX_CONDENSED_CHARS = 9000
// Shares of the limit the head and tail may take, so long lines there leave room for errors.
const MAX_HEAD_CHARS = 1500
const MAX_TAIL_CHARS = 4000

/** The line Claude Code puts where it cut an output. */
export const CLAUDE_CODE_CUT = /^\.\.\. \[\d+ characters truncated\] \.\.\.$/m
// Claude Code cuts an output once; more such lines are the output quoting others.
const MAX_CUT_LINES = 3

// The line a runner opens one failure with; what follows, up to the next, explains it.
const FAILURE_TITLE =
  /^\s*(?:● (?!Console\b)\S|FAIL\b|FAILED\b|--- FAIL:|\(fail\)|[✗✘✕×] |_{3,} .+ _{3,}|(?:fatal )?error(?:\[\w+\])?:|thread '.+'(?: \(\d+\))? panicked|\S+\.go:\d+:\d+: |\S.*(?:\(\d+,\d+\):|:\d+(?::| -)) (?:fatal )?error\b)/

// A place named on the line right under a title, as rustc does; it is the title's other half.
const PLACE_UNDER_TITLE = /^\s*-->\s|^\s*(?:at |File )?\S+:\d+(?::\d+)?\)?$/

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
  const { text, kept } = fitted(collapsed, options)
  const isWorthIt = raw.length > options.maxWholeChars || text.length <= raw.length * (1 - options.minSavingRatio)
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

type Selection = { readonly text: string; readonly kept: ReadonlySet<number> }

/** What there is to choose from, found once however often the choice is made again. */
type Findings = {
  readonly frame: ReadonlySet<number>
  readonly kinds: readonly LineKind[]
  readonly errors: ErrorIndexes
  readonly blocks: readonly (readonly number[])[]
}

/**
 * The selection rendered within MAX_CONDENSED_CHARS. The lines that stand for a
 * gap cost too, and how many there are is known only once chosen, so the share
 * of the errors, then of the warnings, shrinks until the text fits.
 */
function fitted(lines: readonly string[], options: CondenseOptions): Selection {
  const kinds = lines.map(classify)
  const findings: Findings = {
    frame: frameLines(lines, options),
    kinds,
    errors: splitByShape(lines, kinds, options.maxSameError),
    blocks: failureBlocks(lines, options.maxBlockLines),
  }
  let { maxErrorChars, maxWarningLines } = options
  for (;;) {
    const kept = selectLines(lines, findings, { ...options, maxErrorChars, maxWarningLines })
    const text = render(lines, kinds, kept, options)
    const excess = text.length - MAX_CONDENSED_CHARS
    const isSpent = maxErrorChars === 0 && maxWarningLines === 0
    if (excess <= 0 || isSpent) return { text, kept }
    if (maxErrorChars > 0) maxErrorChars = Math.max(0, maxErrorChars - excess)
    else maxWarningLines = Math.floor(maxWarningLines / 2)
  }
}

/** Head, tail and Claude Code's own cut lines: kept whatever the errors take. */
function frameLines(lines: readonly string[], options: CondenseOptions): Set<number> {
  const kept = new Set<number>()
  const total = lines.length
  const cost = (index: number) => Math.min((lines[index] ?? '').length, options.maxLineChars) + 1
  let headChars = MAX_HEAD_CHARS
  for (let index = 0; index < Math.min(options.headLines, total) && cost(index) <= headChars; index++) {
    headChars -= cost(index)
    kept.add(index)
  }
  let tailChars = MAX_TAIL_CHARS
  for (let index = total - 1; index >= Math.max(0, total - options.tailLines) && cost(index) <= tailChars; index--) {
    tailChars -= cost(index)
    kept.add(index)
  }
  let cutLines = 0
  lines.forEach((line, index) => {
    if (cutLines >= MAX_CUT_LINES || !CLAUDE_CODE_CUT.test(line)) return
    cutLines += 1
    kept.add(index)
  })
  return kept
}

/** Each failure from its title to the next, a passing line or the block limit. */
function failureBlocks(lines: readonly string[], maxBlockLines: number): number[][] {
  if (maxBlockLines <= 0) return []
  const blocks: number[][] = []
  let block: number[] | undefined
  lines.forEach((line, index) => {
    if (FAILURE_TITLE.test(line) && !BENIGN_PATTERN.test(line)) {
      block = [index]
      blocks.push(block)
    } else if (block !== undefined && block.length < maxBlockLines && !PASS_PATTERN.test(line)) block.push(index)
    else block = undefined
  })
  return blocks
}

function selectLines(lines: readonly string[], { frame, kinds, errors, blocks }: Findings, options: CondenseOptions): Set<number> {
  const kept = new Set(frame)
  let errorLines = options.maxErrorLines
  let errorChars = options.maxErrorChars
  /** Keeps all the lines given, or none when they do not fit. */
  const take = (indexes: readonly number[]): boolean => {
    const missing = indexes.filter(index => !kept.has(index))
    const cost = missing.reduce((sum, index) => sum + Math.min((lines[index] ?? '').length, options.maxLineChars) + 1, 0)
    if (missing.length > errorLines || cost > errorChars) return false
    for (const index of missing) kept.add(index)
    errorLines -= missing.length
    errorChars -= cost
    return true
  }

  // First a few errors of each shape and every failure's title, so a run with
  // many failures names as many as fit; then whole failures, then the lines
  // around other errors, and last the errors whose shape was already shown.
  for (const index of errors.first) take([index])
  for (const [title = 0, under] of blocks) {
    const isPlace = under !== undefined && PLACE_UNDER_TITLE.test(lines[under] ?? '')
    take(isPlace ? [title, under] : [title])
  }
  for (const block of blocks) take(block)
  for (const index of errors.first) {
    const to = Math.min(lines.length - 1, index + options.contextAfter)
    for (let near = Math.max(0, index - options.contextBefore); near <= to; near++) take([near])
  }
  for (const index of errors.more) take([index])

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

type ErrorIndexes = { readonly first: readonly number[]; readonly more: readonly number[] }

/**
 * The error lines, those of one shape (digits, paths and quoted names folded)
 * past the first `maxSame` apart: a failure repeated across hundreds of tests
 * must not crowd out the others.
 */
function splitByShape(lines: readonly string[], kinds: readonly LineKind[], maxSame: number): ErrorIndexes {
  const seen = new Map<string, number>()
  const first: number[] = []
  const more: number[] = []
  kinds.forEach((kind, index) => {
    if (kind !== 'error') return
    const shape = errorShape(lines[index] ?? '')
    const count = seen.get(shape) ?? 0
    seen.set(shape, count + 1)
    if (count < maxSame) first.push(index)
    else more.push(index)
  })
  return { first, more }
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
  kinds: readonly LineKind[],
  kept: ReadonlySet<number>,
  options: CondenseOptions,
): string {
  const out: string[] = []
  let gapStart = -1
  const closeGap = (end: number) => {
    if (gapStart < 0) return
    out.push(describeGap(kinds.slice(gapStart, end)))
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

function describeGap(skipped: readonly LineKind[]): string {
  const errors = skipped.filter(kind => kind === 'error').length
  const warnings = skipped.filter(kind => kind === 'warning').length
  const parts = [`${skipped.length} lines omitted`]
  if (errors > 0) parts.push(`${errors} more error-like`)
  if (warnings > 0) parts.push(`${warnings} warnings`)
  return `    … [${parts.join(', ')}] …`
}

function clipLine(line: string, maxChars: number): string {
  if (line.length <= maxChars) return line
  return `${line.slice(0, maxChars)}…[+${line.length - maxChars} chars]`
}
