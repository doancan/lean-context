// Wiring only: which event each part of the plugin hooks, and in what order.
// The behaviour lives in the modules it imports.

import type { EngineInterface, Register, ToolCallResult } from 'claude-code'

import { routeAgent } from './agent-router'
import { shapeBashRun } from './bash-pipeline'
import { registerStatusBar } from './status-bar'
import { condensePolicy } from './command-policy'
import {
  COMMAND,
  COMMAND_ARGS,
  MAIN_LOOP,
  READ_ONLY_TOOLS,
  STORE_LIFETIME,
  UNKNOWN_STATUS_NOTE,
} from './config'
import {
  compactAgentListing,
  compactSkillListing,
  compactSuperpowers,
  RARELY_USED_TOOLS,
} from './context-diet'
import { canMarkExit, withExitMarker, withoutExitMarker } from './exit-marker'
import { COMPACT_INSTRUCTIONS, GUIDANCE_SECTION, GUIDANCE_SECTION_ID } from './guidance'
import { EMPTY_LEDGER, formatReport, mergeLedgers } from './ledger'
import { PLUGIN_NAME } from './name'
import { formatReach } from './reach'
import {
  isOutlineable,
  MAX_OUTLINE_READ_BYTES,
  OUTLINE_HEAD_LINES,
  OUTLINE_MIN_BYTES,
  OUTLINE_MIN_LINES,
  outline,
  outlineNote,
} from './read-outline'
import { pruneLogs, recoverStatus } from './saved-output'
import {
  followContextFill,
  flushLedger,
  forgetCompaction,
  forgetEnabled,
  isEnabled,
  note,
  noteReach,
  readLifetime,
  resetLedger,
  restoreLedger,
  session,
  setEnabled,
  takeTurnSummary,
  takeContextNote,
  track,
} from './state'
import { failureSignature, normalizeAction } from './stuck'
import { formatUsage } from './usage-report'

// Who made a tool call: the model's own calls come from the engine; a plugin's
// own `$.tool.call` never shows the model its context, so it must not take the note.
const MODEL_CALL_ORIGIN = 'engine'

/** Where the call was made: by the model (engine origin) in the main loop, or elsewhere. */
type CallSite = { readonly agentId: string | undefined; readonly origin: string }

/** A Bash or Read result of the model's main loop carries the queued context note, once; a subagent's never does. */
async function withContextNote<T extends string>(
  $: EngineInterface,
  ran: ToolCallResult<T>,
  site: CallSite,
): Promise<ToolCallResult<T>> {
  const isModelMainLoop = site.agentId === undefined && site.origin === MODEL_CALL_ORIGIN
  if (ran.deny !== undefined || !isModelMainLoop || !(await isEnabled($))) return ran
  await followContextFill($)
  const contextNote = takeContextNote()
  if (contextNote === undefined) return ran
  return { ...ran, context: [...(ran.context ?? []), contextNote] }
}

/** Claude Code's session figures for `/lean`; none when the host cannot give them. */
async function usageLines($: EngineInterface): Promise<string[]> {
  try {
    return formatUsage(await $.session.usage({ breakdown: 'summary' }))
  } catch (error) {
    $.ui.log(`${PLUGIN_NAME}: the session figures were not available: ${String(error)}`)
    return []
  }
}

/** The outline note for a whole-file Read worth one, else undefined. */
async function outlineFor($: EngineInterface, path: string): Promise<string | undefined> {
  if (!isOutlineable(path)) return undefined
  const { size } = await $.fs.stat(path)
  if (size < OUTLINE_MIN_BYTES || size > MAX_OUTLINE_READ_BYTES) return undefined
  const text = await $.fs.read(path)
  const totalLines = text.split('\n').length
  return totalLines > OUTLINE_MIN_LINES ? outlineNote(path, totalLines, outline(text, path)) : undefined
}

async function runCommand($: EngineInterface, args: string): Promise<{ text: string; isTextDisplayOnly?: true }> {
  const action = args.trim().toLowerCase()
  if (action === 'on' || action === 'off') {
    await setEnabled($, action === 'on')
    return { text: `Turned ${action}. The system-prompt section follows from the next request.` }
  }
  if (action === 'reset') {
    await resetLedger($)
    await $.store.set(STORE_LIFETIME, EMPTY_LEDGER)
    return { text: 'Tallies reset.' }
  }
  const lifetime = mergeLedgers(await readLifetime($), session.ledger)
  const isOn = await isEnabled($)
  // Off, the prompt-side parts stand down on purpose, so whether they were reached says nothing.
  const report = formatReport(session.ledger, lifetime, isOn, isOn ? formatReach(session.reach) : [])
  return { text: [report, ...(await usageLines($))].join('\n'), isTextDisplayOnly: true }
}

/** Housekeeping that must never stop a session from starting: each part logs its own failure. */
async function startSession($: EngineInterface): Promise<void> {
  forgetEnabled()
  forgetCompaction()
  await restoreLedger($)
  await pruneLogs($).catch(error => $.ui.log(`${PLUGIN_NAME}: old full logs were not cleaned up: ${String(error)}`))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: `${PLUGIN_NAME}: show tokens saved, or turn it on/off`,
      argumentHint: `[${COMMAND_ARGS.join('|')}]`,
    })
    await startSession($)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await flushLedger($).catch(error => $.ui.log(`${PLUGIN_NAME}: the lifetime tally was not updated: ${String(error)}`))
    return next(e)
  })

  on('command.run', { command: COMMAND }, ($, e) => runCommand($, e.args))

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    noteReach(reach => ({ ...reach, composeRuns: reach.composeRuns + 1 }))
    const isPresent = composed.sections.some(section => section.id === GUIDANCE_SECTION_ID)
    if (isPresent || !(await isEnabled($))) return composed
    return { sections: [...composed.sections, GUIDANCE_SECTION] }
  })

  on('prompt.attachment', { type: 'skill_listing' }, async ($, e, next) => {
    const injected = await next(e)
    noteReach(reach => ({ ...reach, attachmentRuns: reach.attachmentRuns + 1 }))
    if (injected.text === null || !(await isEnabled($))) return injected
    return { text: compactSkillListing(injected.text) }
  })

  on('prompt.attachment', { type: 'agent_listing_delta' }, async ($, e, next) => {
    const injected = await next(e)
    noteReach(reach => ({ ...reach, attachmentRuns: reach.attachmentRuns + 1 }))
    if (injected.text === null || !(await isEnabled($))) return injected
    return { text: compactAgentListing(injected.text) }
  })

  on('prompt.attachment', { type: 'hook_additional_context' }, async ($, e, next) => {
    const injected = await next(e)
    noteReach(reach => ({ ...reach, attachmentRuns: reach.attachmentRuns + 1 }))
    if (injected.text === null || !(await isEnabled($))) return injected
    return { text: compactSuperpowers(injected.text) }
  })

  on('tool.describe', async ($, e, next) => {
    const described = await next(e)
    if (!RARELY_USED_TOOLS.has(e.tool) || described.isDeferred === true || !(await isEnabled($))) return described
    return { ...described, isDeferred: true }
  })

  // Any tool that may change files, and each new prompt (the person may have edited), ends a repeat.
  // At the check, which runs nothing: a run hook on every tool would turn off their background moves.
  on('tool.check', async ($, e, next) => {
    noteReach(reach => ({ ...reach, toolCalls: reach.toolCalls + 1 }))
    if (!READ_ONLY_TOOLS.has(String(e.tool)) && e.tool !== 'Bash') session.lastRuns.clear()
    return next(e)
  })

  // One store read per turn, so another session's `/lean off` is seen from the next prompt.
  on('prompt.submit', async ($, e, next) => {
    session.lastRuns.clear()
    forgetEnabled()
    return next(e)
  })

  // One dim line after a main turn that saved enough to mention.
  on('turn.complete', async ($, e, next) => {
    const answered = await next(e)
    if (e.agentId === undefined && (await isEnabled($))) {
      const summary = takeTurnSummary()
      if (summary !== undefined) $.ui.log(summary)
    }
    return answered
  })

  registerStatusBar(on)

  on('session.compact', async ($, e, next) => {
    // The earlier outputs are gone after this, so a repeat is no longer one.
    session.lastRuns.delete(e.agentId ?? MAIN_LOOP)
    // A queued context note speaks of the fill before the summary.
    if (e.agentId === undefined) forgetCompaction()
    if (!(await isEnabled($))) return next(e)
    const instructions = [e.instructions, COMPACT_INSTRUCTIONS].filter(Boolean).join('\n\n')
    return next({ ...e, instructions })
  })

  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const isWholeFile = e.offset === undefined && e.limit === undefined && e.pages === undefined && e.allow_large !== true
    if (!isWholeFile || !(await isEnabled($))) return withContextNote($, await next(e), { agentId: e.agentId, origin: next.origin.plugin })
    const outlineText = await outlineFor($, e.file_path).catch(() => undefined)
    if (outlineText === undefined) return withContextNote($, await next(e), { agentId: e.agentId, origin: next.origin.plugin })
    const ran = await next({ ...e, offset: 1, limit: OUTLINE_HEAD_LINES })
    if (ran.deny !== undefined || ran.isError === true) return ran
    return withContextNote($, { ...ran, context: [...(ran.context ?? []), outlineText] }, { agentId: e.agentId, origin: next.origin.plugin })
  })

  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (!(await isEnabled($))) return next(e)
    const route = routeAgent({
      prompt: e.prompt,
      description: e.description,
      subagentType: e.subagent_type,
      model: e.model,
    })
    if (route.model === undefined) return next({ ...e, prompt: route.prompt })
    await note($, current => ({ ...current, routedAgents: current.routedAgents + 1 }))
    return next({ ...e, prompt: route.prompt, model: route.model })
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const isMarkable =
      condensePolicy(e.command) === 'runner' && canMarkExit(e.command, e.run_in_background === true)
    if (!isMarkable || !(await isEnabled($))) return withContextNote($, await next(e), { agentId: e.agentId, origin: next.origin.plugin })
    return withContextNote($, await next({ ...e, command: withExitMarker(e.command) }), { agentId: e.agentId, origin: next.origin.plugin })
  })

  on('tool.run', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || !(await isEnabled($))) return ran
    const isFailed = ran.isError === true
    const failure = isFailed ? failureSignature(ran.text ?? '') || 'failed' : ''
    // Keyed by the text replaced, so three different edits of one file are not one loop.
    const nudge = await track($, e.agentId ?? MAIN_LOOP, `Edit ${e.file_path} ${normalizeAction(e.old_string).slice(0, 80)}`, failure)
    if (!isFailed) session.lastRuns.delete(e.agentId ?? MAIN_LOOP)
    if (nudge === undefined || !isFailed) return ran
    return { deny: `${ran.text ?? 'Edit failed.'}\n\n${nudge} Re-read the file before the next edit.` }
  })

  // A file written between two runs is a new attempt, not a repeat of the last one.
  on('tool.run', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true) {
      await track($, e.agentId ?? MAIN_LOOP, `Write ${e.file_path}`, '')
      session.lastRuns.delete(e.agentId ?? MAIN_LOOP)
    }
    return ran
  })

  on('tool.run', { tool: 'Bash' }, async ($, e, next) => shapeBashRun($, e, await next(e), next.signal))
    .catch(async ($, e, next) => {
      // The hook failed: never let a marked command's failure pass as success.
      if (!next.called) return next(e)
      const ran = await next(e)
      if (withoutExitMarker(e.command) === e.command) return ran
      try {
        return await recoverStatus($, ran)
      } catch (error) {
        $.ui.log(`${PLUGIN_NAME}: the exit status of a marked command could not be recovered: ${String(error)}`)
        if (ran.deny !== undefined || ran.isError === true) return ran
        return { result: { ...ran.result, stdout: UNKNOWN_STATUS_NOTE + ran.result.stdout } }
      }
    })
}
