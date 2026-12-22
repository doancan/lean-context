// A whole-file Read of a long source file costs its full text on every later
// request. The plugin reads its head instead and adds an outline: each
// declaration with its line number, so the model reads the part it needs with
// offset and limit, in the same turn's next call. Pure text in, text out.

import { PLUGIN_NAME } from './name'



/**
 * Files longer than this are read as head plus outline: about where Claude Code's
 * own Read stops at a first page. A shorter one it shows whole, and a model shown
 * a part of it went on to read the rest anyway.
 */
export const OUTLINE_MIN_LINES = 2000
/** Lines of the head shown with the outline. */
export const OUTLINE_HEAD_LINES = 250
// A file smaller than this cannot reach OUTLINE_MIN_LINES of ordinary code, so it is not read twice.
export const OUTLINE_MIN_BYTES = 48 * 1024
// An outline that names less than one declaration in this many lines hides most of the file.
const MAX_LINES_PER_ENTRY = 100
// The most one engine read returns; a larger file is read as asked.
export const MAX_OUTLINE_READ_BYTES = 4 * 1024 * 1024
const MAX_OUTLINE_ENTRIES = 160
const MAX_ENTRY_CHARS = 140

// Declarations across the usual languages; a line that opens a unit worth jumping to.
const DECLARATION =
  /^\s*(?:export\s+)?(?:default\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:public\s+|private\s+|protected\s+|internal\s+|fileprivate\s+|static\s+|final\s+|abstract\s+|async\s+|override\s+|unsafe\s+|const\s+)*(?:function\*?|func|fn|def|class|struct|enum|interface|trait|impl|protocol|extension|type|module|namespace|actor|record|object|mod)\s+[\w$<]/

const MARKDOWN_HEADING = /^#{1,4}\s+\S/

/** Source and docs files an outline helps with; data files (json, lock, csv) are left to the engine. */
export function isOutlineable(path: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|swift|kt|java|rb|php|cs|c|h|cc|cpp|hpp|scala|ex|exs|md|mdx)$/i.test(path)
}

export type Outline = { readonly text: string; readonly count: number }

/** Whether an outline names enough of a file to find a part of it by. */
export function isOutlineUseful(count: number, totalLines: number): boolean {
  return count * MAX_LINES_PER_ENTRY >= totalLines
}

export function outline(text: string, path: string): Outline {
  const pattern = /\.mdx?$/i.test(path) ? MARKDOWN_HEADING : DECLARATION
  const entries: string[] = []
  text.split('\n').forEach((line, index) => {
    if (!pattern.test(line)) return
    const trimmed = line.trim()
    const entry = trimmed.length > MAX_ENTRY_CHARS ? `${trimmed.slice(0, MAX_ENTRY_CHARS)}…` : trimmed
    entries.push(`${String(index + 1).padStart(5)}  ${entry}`)
  })
  const shown = entries.slice(0, MAX_OUTLINE_ENTRIES)
  const more = entries.length > shown.length ? `\n  … ${entries.length - shown.length} more declarations: grep -n for them.` : ''
  return { text: shown.join('\n') + more, count: entries.length }
}

export function outlineNote(path: string, totalLines: number, body: string): string {
  return [
    `[${PLUGIN_NAME}: ${path} has ${totalLines} lines; you were shown lines 1-${OUTLINE_HEAD_LINES}.`,
    'Read the part you need with offset and limit (the outline below gives line numbers); read the whole file only if you truly need all of it, with offset 1 and a limit past its end.]',
    'Outline:',
    body,
  ].join('\n')
}
