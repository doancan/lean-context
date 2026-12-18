// Disk I/O of the Bash pipeline: Claude Code's saved copies of long outputs,
// and the full logs the plugin keeps when it condenses one that was not saved.

import type { BuiltinToolResults, EngineInterface, ToolCallResult } from 'claude-code'

import {
  UNKNOWN_STATUS_NOTE,
  LOG_FOLDER,
  LOG_PREFIX,
  LOG_SUFFIX,
  MARKER_TAIL_BYTES,
  MAX_FULL_OUTPUT_BYTES,
  MAX_KEPT_LOGS,
  READ_CHUNK_BYTES,
} from './config'
import { readExitMarker } from './exit-marker'
import { PLUGIN_NAME } from './name'
import { session } from './state'

type BashResult = BuiltinToolResults['Bash']

export type SavedOutput = {
  readonly text: string
  /** The command's own exit status, from the marker; undefined when the marker was not found. */
  readonly exitCode?: number
}

// A plain loop: about ten times faster than `Uint8Array.from` with a mapper on a 4 MiB range.
function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Reads `length` bytes from `start` in ranges `$.fs.read` takes. */
async function readBytes($: EngineInterface, path: string, start: number, length: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  for (let offset = start; offset < start + length; offset += READ_CHUNK_BYTES) {
    const size = Math.min(READ_CHUNK_BYTES, start + length - offset)
    const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: size })
    parts.push(bytesOf(base64))
  }
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  parts.reduce((at, part) => (joined.set(part, at), at + part.length), 0)
  return joined
}

async function sizeOf($: EngineInterface, result: BashResult, path: string): Promise<number> {
  return result.persistedOutputSize ?? (await $.fs.stat(path)).size
}

/** The exit status the marker at the end of a saved file records; undefined when it is not there. */
export async function markerAtEnd($: EngineInterface, path: string, size: number): Promise<number | undefined> {
  const offset = Math.max(0, size - MARKER_TAIL_BYTES)
  const tail = await $.fs.read(path, { as: 'text', offset, length: MARKER_TAIL_BYTES })
  return readExitMarker(tail).exitCode
}

/**
 * A saved file's text. Bytes are joined before decoding, so a multi-byte
 * character is never split at a range edge. One past MAX_FULL_OUTPUT_BYTES
 * is read as its head and tail halves, so the end a failure sits at is kept.
 */
async function readSavedText($: EngineInterface, path: string, size: number): Promise<string> {
  const decoder = new TextDecoder()
  if (size <= MAX_FULL_OUTPUT_BYTES) return decoder.decode(await readBytes($, path, 0, size))
  const half = MAX_FULL_OUTPUT_BYTES / 2
  const head = decoder.decode(await readBytes($, path, 0, half))
  const tail = decoder.decode(await readBytes($, path, size - half, half))
  return `${head}\n[${PLUGIN_NAME}: ${size - 2 * half} bytes of the middle not read; see ${path}]\n${tail}`
}

/**
 * The whole stdout and, for a marked command, its exit status: from Claude
 * Code's saved copy when it kept one, else from the result.
 */
export async function readOutput($: EngineInterface, result: BashResult, isMarked: boolean): Promise<SavedOutput> {
  const path = result.persistedOutputPath
  if (path === undefined) {
    const marked = readExitMarker(result.stdout)
    return isMarked ? { text: marked.output, exitCode: marked.exitCode } : { text: result.stdout }
  }
  const size = await sizeOf($, result, path)
  const body = readExitMarker(await readSavedText($, path, size)).output
  if (!isMarked) return { text: body }
  return { text: body, exitCode: await markerAtEnd($, path, size) }
}

/**
 * For a marked call whose hook failed: the failure the marker records, as a
 * deny; a pass, without its marker line; else the result as run.
 */
export async function recoverStatus($: EngineInterface, ran: ToolCallResult<'Bash'>): Promise<ToolCallResult<'Bash'>> {
  if (ran.deny !== undefined || ran.isError === true) return ran
  const result = ran.result
  const marked = readExitMarker(result.stdout)
  const path = result.persistedOutputPath
  const exitCode = marked.exitCode
    ?? (path === undefined ? undefined : await markerAtEnd($, path, await sizeOf($, result, path)))
  if (exitCode !== undefined && exitCode !== 0) return { deny: `Exit code ${String(exitCode)}\n${ran.text ?? marked.output}` }
  if (exitCode === undefined) return { result: { ...result, stdout: UNKNOWN_STATUS_NOTE + result.stdout } }
  return { result: { ...result, stdout: marked.output } }
}

/** The folder full logs go in; undefined when the session has no scratchpad. */
async function logFolder($: EngineInterface): Promise<string | undefined> {
  const { scratchpadDir } = await $.session.info()
  return scratchpadDir === undefined ? undefined : `${scratchpadDir}/${LOG_FOLDER}`
}

/**
 * Writes the full output where the model can grep it. Undefined when it could
 * not: with no scratchpad there is no private place for it, and the caller
 * then shows the output whole rather than drop what it could not keep.
 */
export async function keepFullLog($: EngineInterface, callId: string | undefined, full: string): Promise<string | undefined> {
  const folder = await logFolder($)
  if (folder === undefined) return undefined
  session.logSequence += 1
  // Named by the call, so a reload or resume never overwrites a log an earlier footer names.
  const name = callId ?? `${await $.clock.now()}-${session.logSequence}`
  const path = `${folder}/${LOG_PREFIX}${name}${LOG_SUFFIX}`
  try {
    await $.fs.write(path, full)
    return path
  } catch (error) {
    $.ui.log(`${PLUGIN_NAME}: kept the output whole, as the full log could not be written to ${path}: ${String(error)}`)
    return undefined
  }
}

/**
 * Removes all but the newest MAX_KEPT_LOGS of the plugin's own logs. A log that
 * cannot be removed (gone already, locked) is skipped.
 */
export async function pruneLogs($: EngineInterface): Promise<void> {
  const folder = await logFolder($)
  if (folder === undefined || !(await $.fs.exists(folder))) return
  const logs = (await $.fs.list(folder))
    .filter(entry => entry.kind === 'file' && !entry.isLink && entry.name.startsWith(LOG_PREFIX) && entry.name.endsWith(LOG_SUFFIX))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  const stale = logs.slice(MAX_KEPT_LOGS)
  for (const entry of stale) {
    try {
      await $.fs.remove(`${folder}/${entry.name}`)
    } catch (error) {
      $.ui.log(`${PLUGIN_NAME}: could not remove the old log ${entry.name}: ${String(error)}`)
    }
  }
}
