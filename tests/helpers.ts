// Shared by the test files: sample runner output and the plugin's own lines.

import { LOG_FOLDER } from '../hooks/config'
import { PLUGIN_NAME } from '../hooks/name'

export const SCRATCH = '/scratch'
export const LOG_DIR = `${SCRATCH}/${LOG_FOLDER}`

/** The hint the plugin gives for a command whose status line arrives later. */
export const STATUS_LINE_HINT = `[${PLUGIN_NAME} exit N]`
/** The start of any status line, to check one was taken out. */
export const STATUS_LINE_START = `[${PLUGIN_NAME} exit`

/** The status line a marked command prints last, as the shell would. */
export function exitLine(code: number): string {
  return `\n${STATUS_LINE_START} ${code}]\n`
}

/** A runner's output: one passing line per case, a failure with its assertion at each index given. */
export function testOutput(lines: number, failingAt: number[] = []): string {
  return Array.from({ length: lines }, (_, index) =>
    failingAt.includes(index)
      ? `FAIL src/widget.test.ts > renders ${index}\n  AssertionError: expected 3 to be 4`
      : `  ✓ case ${index} passes (3 ms)`,
  ).join('\n')
}

export const stdoutOf = (ran: { result?: unknown }) => (ran.result as { stdout: string }).stdout
