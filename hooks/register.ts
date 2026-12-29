// Wiring only: which event each part of the plugin hooks, and in what order.
// The behaviour lives in the modules it imports.

import type { EngineInterface, Register, ToolCallInput, ToolCallResult } from 'claude-code'

import { modelReminder, routeAgent } from './agent-router'
import { BACKGROUND_WAIT_SECONDS, BACKGROUND_WAIT_TIMEOUT_MS, parsePoll, waitingPoll } from './background-wait'
import { shapeBashRun } from './bash-pipeline'
import { secondsBeforeCold, withinCache } from './cache-deadline'
import { addressee, coldAgentNote, coldWakeCost } from './cold-agent'
import { registerStatusBar } from './status-bar'
import { condensePolicy } from './command-policy'
import {
  COMMAND,
  COMMAND_ARGS,
  MAIN_LOOP,
  READ_ONLY_TOOLS,
  STORE_LIFETIME,
  SUBAGENT_RUNNER_TIMEOUT_MS,
  UNKNOWN_STATUS_NOTE,
} from './config'
import {
  compactAgentListing,
  compactSkillListing,
  compactSuperpowers,
  RARELY_USED_TOOLS,
} from './context-diet'
import { canMarkExit, changesDirectory, endsCleanly, withBackgroundExitMarker, withExitMarker, withoutExitMarker } from './exit-marker'
import { COMPACT_INSTRUCTIONS, GUIDANCE_SECTION, GUIDANCE_SECTION_ID } from './guidance'
import { EMPTY_LEDGER, formatReport, mergeLedgers } from './ledger'
import { PLUGIN_NAME } from './name'
import { formatReach } from './reach'
import {
  isOutlineable,
  isOutlineUseful,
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
  holdsWake,
  isEnabled,
  note,
  noteReach,
  reachableAgents,
  readLifetime,
  rememberFinished,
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
  const totalLines = text.replace(/\n$/, '').split('\n').length
  if (totalLines <= OUTLINE_MIN_LINES) return undefined
  const found = outline(text, path)
  return isOutlineUseful(found.count, totalLines) ? outlineNote(path, totalLines, found.text) : undefined
}

/** The note on a finished agent's context; none when the host cannot tell its size, so the report always arrives. */
async function coldNoteFor($: EngineInterface, agentId: string): Promise<string | undefined> {
  try {
    const agent = (await $.agent.list()).find(({ id }) => id === agentId)
    if (agent === undefined) return undefined
    // It may still read as running while its report is on its way.
    rememberFinished({ ...agent, status: 'completed' })
    return coldAgentNote(agent)
  } catch (error) {
    $.ui.log(`${PLUGIN_NAME}: the size of a finished agent was not available: ${String(error)}`)
    return undefined
  }
}

/** What to tell the sender of a message that would wake a cold agent; none when it goes out, as it does when the host cannot list the agents. */
async function heldWakeNote($: EngineInterface, sender: string, to: string): Promise<string | undefined> {
  try {
    const agent = addressee(reachableAgents(await $.agent.list()), to)
    const cost = coldWakeCost(agent, await $.clock.now())
    if (cost === undefined || agent?.lastRequest === undefined) return undefined
    return holdsWake(sender, agent.id, agent.lastRequest.at) ? cost : undefined
  } catch (error) {
    $.ui.log(`${PLUGIN_NAME}: whether a message wakes a cold agent was not checked: ${String(error)}`)
    return undefined
  }
}

// A command that may wait: only for these is a subagent's cache looked up.
const WAITS = /^\s*sleep\s/

/** How long a subagent's waiting command may take before its cache is lost; undefined when that sets no limit. */
async function waitLimit($: EngineInterface, e: BashCall): Promise<number | undefined> {
  if (e.agentId === undefined || e.run_in_background === true || !WAITS.test(e.command)) return undefined
  try {
    const agent = (await $.agent.list()).find(({ id }) => id === e.agentId)
    return secondsBeforeCold(agent, await $.clock.now())
  } catch (error) {
    $.ui.log(`${PLUGIN_NAME}: how long a subagent may wait was not available: ${String(error)}`)
    return undefined
  }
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

type BashCall = Extract<ToolCallInput, { readonly tool: 'Bash' }>

/**
 * The Bash call as the plugin runs it: a subagent's poll of a marked task made
 * one wait for it; a background command marked so a poll can tell it ended; a runner
 * marked for its exit status, and in a subagent given time to finish in the
 * foreground. A wait ends within `limit` seconds, when there is one.
 */
function plannedBash(e: BashCall, limit: number | undefined): { readonly call: BashCall; readonly isPollWait: boolean } {
  // Only a subagent polls: the main loop is told when a task ends, and the person may be waiting on it.
  const poll = e.agentId === undefined || e.run_in_background === true ? undefined : parsePoll(e.command)
  const outputPath = poll === undefined ? undefined : session.markedTasks.get(poll.taskId)
  // The check must read the output the engine named, not a path that merely shares the task id.
  if (poll !== undefined && outputPath !== undefined && poll.check.includes(outputPath)) {
    const seconds = Math.min(BACKGROUND_WAIT_SECONDS, limit ?? BACKGROUND_WAIT_SECONDS)
    const timeout = Math.max(e.timeout ?? 0, BACKGROUND_WAIT_TIMEOUT_MS)
    return { call: { ...e, command: waitingPoll(poll, outputPath, seconds), timeout }, isPollWait: true }
  }
  const cut = limit === undefined ? undefined : withinCache(e.command, limit)
  if (cut !== undefined) return { call: { ...e, command: cut }, isPollWait: false }
  if (e.run_in_background === true) {
    return { call: endsCleanly(e.command) ? { ...e, command: withBackgroundExitMarker(e.command) } : e, isPollWait: false }
  }
  if (condensePolicy(e.command) !== 'runner' || !canMarkExit(e.command, false)) return { call: e, isPollWait: false }
  // A subagent's directory change ends with its call, so only the main loop's is left unmarked.
  if (e.agentId === undefined && changesDirectory(e.command)) return { call: e, isPollWait: false }
  const isSubagentDefault = e.agentId !== undefined && e.timeout === undefined
  const marked = { ...e, command: withExitMarker(e.command) }
  return { call: isSubagentDefault ? { ...marked, timeout: SUBAGENT_RUNNER_TIMEOUT_MS } : marked, isPollWait: false }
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
    const request = { prompt: e.prompt, description: e.description, subagentType: e.subagent_type, model: e.model }
    const route = routeAgent(request)
    if (route.model !== undefined) await note($, current => ({ ...current, routedAgents: current.routedAgents + 1 }))
    const ran = await next({ ...e, prompt: route.prompt, ...(route.model === undefined ? {} : { model: route.model }) })
    // To a subagent too: most of a session's spending is agents that agents started.
    const reminder = modelReminder(request)
    if (reminder === undefined || ran.deny !== undefined) return ran
    return { ...ran, context: [...(ran.context ?? []), reminder] }
  })

  // Held once, never refused: the sender may know why only this agent will do.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    // Without a message the call only asks to hear when a session is idle; it wakes nobody.
    const message: string | undefined = e.message
    if (!message || !(await isEnabled($))) return next(e)
    const held = await heldWakeNote($, e.agentId ?? MAIN_LOOP, String(e.to))
    return held === undefined ? next(e) : { deny: held }
  })

  on('agent.report', async ($, e, next) => {
    if (!(await isEnabled($))) return next(e)
    // Before anything else, and whatever the report holds: this is when the agent's size and last request are known.
    const coldNote = await coldNoteFor($, e.agentId)
    const reported = await next(e)
    if (reported.consumed !== undefined || reported.text.length === 0) return reported
    return coldNote === undefined ? reported : { ...reported, text: `${reported.text}\n\n${coldNote}` }
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const site = { agentId: e.agentId, origin: next.origin.plugin }
    if (!(await isEnabled($))) return withContextNote($, await next(e), site)
    const planned = plannedBash(e, await waitLimit($, e))
    const ran = await next(planned.call)
    // Counted once the wait ran; a tally that cannot be written never fails the call.
    if (planned.isPollWait && ran.deny === undefined && ran.isError !== true) {
      await note($, current => ({ ...current, polledWaits: current.polledWaits + 1 })).catch((error: unknown) =>
        $.ui.log(`${PLUGIN_NAME}: a poll made a wait was not counted: ${String(error)}`),
      )
    }
    return withContextNote($, ran, site)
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
