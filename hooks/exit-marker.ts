// Claude Code shows a failed command's output cut to its first ~10,000
// characters and keeps no full copy, so a failure past that point (and the
// runner's summary) never reaches the model. A runner command therefore gets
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

/** Whether a command may carry the marker: not one sent to the background. */
export function canMarkExit(command: string, isBackground: boolean): boolean {
  return !isBackground && endsCleanly(command)
}

/** Whether a line may follow the command: one ending in these would join it, or detach from it. */
export function endsCleanly(command: string): boolean {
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
