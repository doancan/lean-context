// What a finished Bash call shows the model: condensed when that saves enough
// (the full text kept on disk), a pointer when it repeats the last run, a
// nudge when it is the same failure again, and always its true exit status.

import type { BuiltinToolResults, EngineInterface, ToolCallInput, ToolCallResult } from 'claude-code'

import { gaveUpOn } from './background-wait'
import { asWritten } from './cache-deadline'
import { condensePolicy, hidesStatus, isRoutineRun } from './command-policy'
import { CLAUDE_CODE_CUT, condense, optionsFor } from './condense'
import {
  ERROR_TEXT_CHARS,
  MAIN_LOOP,
  MAX_WHOLE_ERROR_CHARS,
  OVERSIZED_CHARS,
  SAVED_PREVIEW_CHARS,
  STDERR_DIVIDER,
  UNKNOWN_STATUS_NOTE,
} from './config'
import { BACKGROUND_MARKED_NOTE, isBackgroundMarked, readExitMarker, withoutExitMarker } from './exit-marker'
import { addCondensation } from './ledger'
import { PLUGIN_NAME } from './name'
import { checkRepeat } from './repeat-guard'
import { keepFullLog, markerAtEnd, readOutput, type SavedOutput } from './saved-output'
import { isEnabled, note, rememberMarkedTask, rememberRun, session, track } from './state'
import { failureSignature, normalizeAction } from './stuck'

type BashRun = Extract<ToolCallInput, { readonly tool: 'Bash' }>
type BashResult = BuiltinToolResults['Bash']
type BashAnswer = ToolCallResult<'Bash'>

/**
 * Whether an output may be condensed. A routine run's always may; any other
 * runner or command only past the length Claude Code would cut it at, which is
 * lower for a failure. An unknown status is read as a failure.
 */
function mayCondense(command: string, length: number, exitCode: number | undefined): boolean {
  if (condensePolicy(command) === 'never') return false
  if (isRoutineRun(command)) return true
  return length > (exitCode === 0 ? OVERSIZED_CHARS : MAX_WHOLE_ERROR_CHARS)
}

function footer(path: string, totalLines: number, keptLines: number): string {
  return `\n[${PLUGIN_NAME}: showed ${keptLines} of ${totalLines} lines. Full output: ${path} — grep or sed it rather than re-running.]`
}

/** The footer of an output Claude Code cut before the plugin saw it: the log holds only what was left. */
function cutFooter(path: string, totalLines: number, keptLines: number): string {
  return (
    `\n[${PLUGIN_NAME}: showed ${keptLines} of the ${totalLines} lines Claude Code left: it had already cut this output, and the rest was not kept. ` +
    `What it left: ${path}. For the rest, run the command again with its output sent to a file.]`
  )
}

function withNudge(text: string, nudge: string | undefined): string {
  return nudge === undefined ? text : `${text}\n\n${nudge}`
}

/** Claude Code's preview of an output it saved; undefined when it kept the output in the result. */
function savedPreviewOf(result: BashResult, ran: BashAnswer): string | undefined {
  if (result.persistedOutputPath === undefined) return undefined
  return ran.text ?? result.stdout.slice(0, SAVED_PREVIEW_CHARS)
}

/** The result without Claude Code's saved-copy fields, so core shows the stdout given. */
function unsaved(result: BashResult): Omit<BashResult, 'persistedOutputPath' | 'persistedOutputSize'> {
  const { persistedOutputPath: _path, persistedOutputSize: _size, ...rest } = result
  return rest
}

/**
 * What Claude Code would have shown of this output without the plugin, the
 * baseline the tally counts against. A failure (marked or not) would have
 * taken Claude Code's error path and been cut; a saved pass shows its preview.
 */
function shownWithoutPlugin(outputLength: number, isFailed: boolean, savedPreview: string | undefined): number {
  if (isFailed) return Math.min(outputLength, ERROR_TEXT_CHARS)
  if (savedPreview !== undefined) return Math.min(outputLength, savedPreview.length)
  return outputLength
}

/** Condenses a text when that saves enough; the full text stays on disk. Undefined when kept whole. */
async function condensed(
  $: EngineInterface,
  callId: string | undefined,
  text: string,
  savedPath: string | undefined,
  exitCode: number | undefined,
  footerFor = footer,
): Promise<string | undefined> {
  const out = condense(text, optionsFor(exitCode))
  if (!out.isCondensed) return undefined
  const path = savedPath ?? (await keepFullLog($, callId, text))
  if (path === undefined) return undefined
  return out.text + footerFor(path, out.totalLines, out.keptLines)
}

/** A call that failed before or without its marker: Claude Code already cut this text. */
async function onError(
  $: EngineInterface,
  e: BashRun,
  ran: BashAnswer,
  loop: string,
  action: string,
  command: string,
  signal: AbortSignal | undefined,
): Promise<BashAnswer> {
  const errorText = ran.text ?? ''
  const nudge = await track($, loop, action, failureSignature(errorText) || 'failed', signal)
  // Only a routine run's: anything else is already within what Claude Code shows of a failure.
  const shown = isRoutineRun(command)
    ? await condensed($, e.tool_use_id, errorText, undefined, undefined, CLAUDE_CODE_CUT.test(errorText) ? cutFooter : footer)
    : undefined
  if (shown === undefined && nudge === undefined) return ran
  return { deny: withNudge(shown ?? errorText, nudge) }
}

/**
 * A marked command moved to the background (past its timeout) ends in our echo;
 * one sent there on purpose and marked ends in a status line too. Either task is
 * remembered, so a poll of its output can wait for that line.
 */
function onBackground(result: BashResult, ran: BashAnswer, isMarked: boolean, isMarkedInBackground: boolean): BashAnswer {
  session.lastRuns.clear()
  const { backgroundTaskId: taskId, backgroundOutputPath: outputPath } = result
  if ((isMarked || isMarkedInBackground) && taskId !== undefined && outputPath !== undefined) rememberMarkedTask(taskId, outputPath)
  if (!isMarked) return ran
  const separator = result.stdout.length > 0 ? '\n' : ''
  return { result: { ...unsaved(result), stdout: `${result.stdout}${separator}[${BACKGROUND_MARKED_NOTE}]` } }
}

async function savedOutputOf($: EngineInterface, result: BashResult, isMarked: boolean): Promise<SavedOutput> {
  try {
    return await readOutput($, result, isMarked)
  } catch (error) {
    $.ui.log(`${PLUGIN_NAME}: could not read the saved output, so used the part the result holds: ${String(error)}`)
    const marked = readExitMarker(result.stdout)
    if (!isMarked) return { text: marked.output, exitCode: 0 }
    return { text: marked.output, exitCode: marked.exitCode ?? (await statusFromTail($, result)) }
  }
}

/** The marker at the end of a saved copy, when the body could not be read; undefined when that fails too. */
async function statusFromTail($: EngineInterface, result: BashResult): Promise<number | undefined> {
  const path = result.persistedOutputPath
  if (path === undefined) return undefined
  try {
    return await markerAtEnd($, path, result.persistedOutputSize ?? (await $.fs.stat(path)).size)
  } catch {
    return undefined
  }
}

/**
 * `signal` is the hook's own: once it aborts (time budget spent, interrupted)
 * the engine has already shown the result as run, so nothing is tallied.
 */
export async function shapeBashRun($: EngineInterface, e: BashRun, ran: BashAnswer, signal?: AbortSignal): Promise<BashAnswer> {
  const tally = (before: number, after: number) =>
    signal?.aborted === true ? Promise.resolve() : note($, current => addCondensation(current, before, after))
  // A wait that reached its cap says so; that task may never end (a server), so it is not held again.
  // The read after it may fail (`grep -q` found nothing), so the note is looked for in a failure's text too.
  const givenUp = gaveUpOn(ran.deny ?? (ran.isError === true ? (ran.text ?? '') : ran.result.stdout))
  if (givenUp !== undefined) session.markedTasks.delete(givenUp)
  if (ran.deny !== undefined) return ran
  const unmarked = withoutExitMarker(e.command)
  const isMarked = unmarked !== e.command
  const command = asWritten(unmarked)
  // A call marked before the switch went off is still unmarked here, so its status stays right.
  if (!isMarked && !(await isEnabled($))) return ran
  const loop = e.agentId ?? MAIN_LOOP
  const action = normalizeAction(command)
  const policy = condensePolicy(command)

  if (ran.isError === true) return onError($, e, ran, loop, action, command, signal)
  const result = ran.result
  if (result.backgroundTaskId !== undefined) return onBackground(result, ran, isMarked, isBackgroundMarked(e.command))
  if (result.isImage === true || result.interrupted) return ran
  if (!isMarked && policy === 'never') {
    await track($, loop, action, '', signal)
    // A content read leaves files as they were; anything else (`sed -i`, `>`) may not.
    if (ran.isReadOnly !== true) session.lastRuns.clear()
    return ran
  }

  const saved = await savedOutputOf($, result, isMarked)
  // Unmarked commands ran the success path as written; a marked one without its marker is unknown.
  const exitCode = isMarked ? saved.exitCode : 0
  const isUnknown = exitCode === undefined
  const isFailed = exitCode !== undefined && exitCode !== 0
  const output = result.stderr.length > 0 ? saved.text + STDERR_DIVIDER + result.stderr : saved.text
  const nudge = await track($, loop, action, isFailed ? failureSignature(output) || 'failed' : '', signal)
  const repeat = checkRepeat(session.lastRuns.get(loop), action, output, e.tool_use_id)
  rememberRun(loop, repeat.last)
  if (repeat.pointer !== undefined) {
    const head = (isFailed ? `Exit code ${String(exitCode)}\n` : '') + (isUnknown ? UNKNOWN_STATUS_NOTE : '')
    const pointer = withNudge(head + repeat.pointer, nudge)
    const before = shownWithoutPlugin(output.length, isFailed, savedPreviewOf(result, ran))
    await tally(before, pointer.length)
    if (isFailed) return { deny: pointer }
    return { result: { ...unsaved(result), stdout: pointer, stderr: '' } }
  }

  // A zero that is not the run's own may hide a failure, so its output is given a failure's room.
  const outcome = exitCode === 0 && hidesStatus(command) ? undefined : exitCode
  const shown = mayCondense(command, output.length, exitCode)
    ? await condensed($, e.tool_use_id, output, result.persistedOutputPath, outcome)
    : undefined
  if (shown !== undefined) {
    const before = shownWithoutPlugin(output.length, isFailed, savedPreviewOf(result, ran))
    await tally(before, shown.length)
  }

  if (isFailed) return { deny: withNudge(`Exit code ${String(exitCode)}\n${shown ?? output}`, nudge) }
  if (!isMarked && shown === undefined) return ran
  // Kept whole and too long to show: Claude Code's own preview stands.
  if (shown === undefined && result.persistedOutputPath !== undefined && !isUnknown) return ran
  const unknownNote = isUnknown ? UNKNOWN_STATUS_NOTE : ''
  const stdout = shown ?? (result.persistedOutputPath === undefined ? saved.text : (ran.text ?? ''))
  return {
    // A fresh answer (no `ref`), so core maps this result rather than replaying its own.
    result: { ...unsaved(result), stdout: unknownNote + stdout, stderr: shown === undefined ? result.stderr : '' },
    ...(ran.context === undefined ? {} : { context: ran.context }),
  }
}
