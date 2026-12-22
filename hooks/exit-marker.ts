// Claude Code shows a failed command's output as a head and tail of ~10,000
// characters taken from its first ~30,000, and keeps no full copy, so the end
// of a longer one (the runner's summary) never reaches the model. A runner command therefore gets
// a read-only `echo` of its exit status appended: the output then travels the
// success path, whose full text Claude Code keeps on disk, and the plugin
// restores the failure from the marker. A missing marker on a marked command
// is reported as an unknown status, never as a pass.

import { PLUGIN_NAME } from './name'

const MARKER_LABEL = `${PLUGIN_NAME} exit`
const MARKER_PATTERN = new RegExp(`\\n?\\[${MARKER_LABEL} (\\d+)\\]\\s*$`)

export const EXIT_MARKER_SUFFIX = `\necho "[${MARKER_LABEL} $?]"`

/** For a marked command moved to the background, whose task reports our echo's exit 0. */
export const BACKGROUND_MARKED_NOTE =
  `${PLUGIN_NAME}: this command now runs in the background with "echo \\"[${MARKER_LABEL} $?]\\"" appended, so its task reports exit 0 whatever happened. Its real exit status is the number in the "[${MARKER_LABEL} N]" line at the end of its output: read that line before treating the run as passed.`

// Where a command starts: the line's start, or after a separator, a bracket, a
// shell keyword, a word that runs the next one, or a variable set for it.
const COMMAND_START =
  String.raw`(?:^|[\n;&|(){}]|\b(?:then|do|else|if|while|until|time|builtin|command)\s|(?:^|[\s;&|(])(?:!|\w+=[^\s;&|(]*)\s)[ \t]*`
// These replace the shell, change where it prints, run after our line or end
// the shell before it: the status would be lost, or the line land elsewhere.
const SHELL_CONTROL = new RegExp(String.raw`${COMMAND_START}(?:exec|trap|exit)\b`)
const DIRECTORY_CHANGE = new RegExp(String.raw`${COMMAND_START}(?:cd|pushd|popd)\b`)

/** Whether a command may carry the marker: not one sent to the background, nor one that controls its own shell. */
export function canMarkExit(command: string, isBackground: boolean): boolean {
  return !isBackground && endsCleanly(command) && !SHELL_CONTROL.test(command)
}

/**
 * Whether the command may leave the shell in another directory. Claude Code
 * carries that to the main conversation's next call only when the command
 * succeeded, and a marked command always does: a failed `cd web && npm test`
 * would leave the next call in `web`.
 */
export function changesDirectory(command: string): boolean {
  return DIRECTORY_CHANGE.test(command)
}

// The end word may be bare, escaped (`<<\EOF`) or quoted, and a quoted one may hold any character.
const HEREDOC_START = /(?<!<)<<(-?)[ \t]*(?:\\?([A-Za-z_][\w.-]*)|'([^'\n]+)'|"([^"\n]+)")/g

/** Whether a heredoc is still open at the end: a line added after it would become its text. */
function hasOpenHeredoc(command: string): boolean {
  const open: { readonly end: string; readonly isIndented: boolean }[] = []
  for (const line of command.split('\n')) {
    const next = open[0]
    if (next === undefined) {
      for (const [, dash, bare, single, double] of line.matchAll(HEREDOC_START)) {
        open.push({ end: bare ?? single ?? double ?? '', isIndented: dash === '-' })
      }
    } else if ((next.isIndented ? line.replace(/^\t+/, '') : line) === next.end) open.shift()
  }
  return open.length > 0
}

/** Whether a line may follow the command: one ending in these would join it, or detach from it. */
export function endsCleanly(command: string): boolean {
  if (hasOpenHeredoc(command)) return false
  const trimmed = command.trimEnd()
  // A trailing `&` backgrounds it; a trailing `\`, `|`, `&&` or `||` would join our line to the command.
  return !/(?:^|[^&])&$/.test(trimmed) && !/(?:\\|\||&&)$/.test(trimmed)
}

// A command sent to the background on purpose reports its exit status as its
// task's, so the marker cannot replace it there: the command runs in a
// subshell, its status is printed as the marker line and then returned
// unchanged. The subshell keeps an `exit`, `exec` or `set -e` inside the
// command from skipping the line; a background task keeps no directory or
// variable change anyway. The line ending the task's output is what a later
// poll waits for.
const BACKGROUND_STATUS = 'lean_context_status'
const BACKGROUND_PREFIX = '( '
const BACKGROUND_SUFFIX =
  `\n); ${BACKGROUND_STATUS}=$?; echo "[${MARKER_LABEL} $${BACKGROUND_STATUS}]"; (exit $${BACKGROUND_STATUS})`

export function withBackgroundExitMarker(command: string): string {
  return BACKGROUND_PREFIX + command.trimEnd() + BACKGROUND_SUFFIX
}

export function isBackgroundMarked(command: string): boolean {
  return command.startsWith(BACKGROUND_PREFIX) && command.endsWith(BACKGROUND_SUFFIX)
}

/** Matches a marker line in the last bytes of a task's output, as `grep` reads it. */
export const MARKER_GREP_PATTERN = `\\[${MARKER_LABEL} [0-9]*\\]`

export function withExitMarker(command: string): string {
  return command.trimEnd() + EXIT_MARKER_SUFFIX
}

/** The command as the model wrote it, the marker stripped. */
export function withoutExitMarker(command: string): string {
  return command.endsWith(EXIT_MARKER_SUFFIX) ? command.slice(0, -EXIT_MARKER_SUFFIX.length) : command
}

export type MarkedOutput = {
  readonly output: string
  /** Absent when the marker line is missing (the command exited before reaching it). */
  readonly exitCode?: number
}

export function readExitMarker(output: string): MarkedOutput {
  const match = MARKER_PATTERN.exec(output)
  if (match === null) return { output }
  return { output: output.slice(0, match.index), exitCode: Number(match[1]) }
}
