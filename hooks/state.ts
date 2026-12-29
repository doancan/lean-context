// The one home of the plugin's in-memory state. Module variables start over at
// a hot reload; the session tally is mirrored in `$.state` so it survives one,
// and the switch and lifetime tally live in `$.store`, shared by sessions.

import type { AgentInfo, EngineInterface } from 'claude-code'

import {
  LIFETIME_WRITE_TRIES,
  MAX_FINISHED_AGENTS,
  MAX_MARKED_TASKS,
  MAX_TRACKED_LOOPS,
  STORE_ENABLED,
  STORE_LIFETIME,
} from './config'
import { advanceContextGuard, compactionFill, compactionThreshold, NO_CONTEXT_WARNING } from './context-guard'
import { EMPTY_LEDGER, isEmptyLedger, type Ledger, ledgerFrom, mergeLedgers, turnSummary } from './ledger'
import { PLUGIN_NAME } from './name'
import { EMPTY_REACH, type Reach } from './reach'
import type { LastRun } from './repeat-guard'
import { EMPTY_TRACKER, recordAttempt, type StuckTracker } from './stuck'

export const session = {
  ledger: EMPTY_LEDGER,
  /** The tally when the last main turn ended, for the turn summary. */
  turnStart: EMPTY_LEDGER,
  trackers: new Map<string, StuckTracker>(),
  /** The last non-read command each loop ran, for the repeat guard. */
  lastRuns: new Map<string, LastRun>(),
  logSequence: 0,
  reach: EMPTY_REACH,
  /** The one restore of the tally a reload left in `$.state`; every change waits for it. */
  restoring: undefined as Promise<void> | undefined,
  /** The switch as last read from the store; undefined until read. */
  enabled: undefined as boolean | undefined,
  /** The context level last warned at (see context-guard). */
  contextWarnedAt: NO_CONTEXT_WARNING,
  /** A context note waiting for the next main-loop Bash or Read result. */
  pendingContextNote: undefined as string | undefined,
  /** The compaction threshold as last read, keyed by the window it was read for. */
  compaction: undefined as { readonly window: number; readonly threshold: number | undefined } | undefined,
  /** Background tasks whose output will end with a status line, by id, with that output's path. */
  markedTasks: new Map<string, string>(),
  /** Agents that reported, as they were then: Claude Code drops a finished agent from its list, but a message still wakes it. */
  finishedAgents: new Map<string, AgentInfo>(),
  /** Messages held once because they would wake a cold agent: sender and agent, with the request the agent's cache dates from. */
  heldWakes: new Map<string, number>(),
  /** Whether a failure to read the context fill was logged, so it is logged once. */
  isFillFailureLogged: false,
}

// A literal, as `$.state` requires; it must equal PLUGIN_NAME (the engine refuses another plugin's key).
const LEDGER_REF = { plugin: 'lean-context', key: 'ledger' } as const

/** The switch, read from the store once and then from memory until `forgetEnabled`. */
export async function isEnabled($: EngineInterface): Promise<boolean> {
  if (session.enabled === undefined) session.enabled = (await $.store.get(STORE_ENABLED)) !== false
  return session.enabled
}

/** Drops the remembered switch, so the next hook reads it again (another session may have turned it). */
export function forgetEnabled(): void {
  session.enabled = undefined
}

export async function setEnabled($: EngineInterface, isOn: boolean): Promise<void> {
  await $.store.set(STORE_ENABLED, isOn)
  session.enabled = isOn
  // The status line reads the switch too; it is not a `$.state` value, so redraw it here.
  $.ui.invalidate('ui.render')
}

export function noteReach(change: (current: Reach) => Reach): void {
  session.reach = change(session.reach)
}

/**
 * Brings back the session tally a hot reload left in `$.state`, once per load,
 * before the first change: a change written first would overwrite it.
 */
export function restoreLedger($: EngineInterface): Promise<void> {
  session.restoring ??= takeBackLedger($)
  return session.restoring
}

async function takeBackLedger($: EngineInterface): Promise<void> {
  try {
    const { value } = await $.state.get(LEDGER_REF)
    session.ledger = mergeLedgers(ledgerFrom(value), session.ledger)
    session.turnStart = session.ledger
  } catch (error) {
    // Never rejects: this promise is shared by every later change.
    await Promise.resolve($.ui.log(`${PLUGIN_NAME}: the session tally was not restored: ${String(error)}`)).catch(() => undefined)
  }
}

/** Changes the session tally and keeps it in `$.state`, where the status line reads it. */
export async function note($: EngineInterface, change: (current: Ledger) => Ledger): Promise<void> {
  await restoreLedger($)
  session.ledger = change(session.ledger)
  await keepForReload($, session.ledger)
}

/** The tally as kept in `$.state`; read while drawing, it redraws the reader on each change. */
export async function readKeptLedger($: EngineInterface): Promise<Ledger> {
  const { value } = await $.state.get(LEDGER_REF)
  return ledgerFrom(value)
}

/** The summary of the main turn that just ended, when it saved enough to mention. */
export function takeTurnSummary(): string | undefined {
  const summary = turnSummary(session.turnStart, session.ledger)
  session.turnStart = session.ledger
  return summary
}

async function keepForReload($: EngineInterface, ledger: Ledger): Promise<boolean> {
  try {
    await $.state.set(LEDGER_REF, ledger)
    return true
  } catch (error) {
    $.ui.log(`${PLUGIN_NAME}: the session tally could not be kept for a reload: ${String(error)}`)
    return false
  }
}

export async function readLifetime($: EngineInterface): Promise<Ledger> {
  return ledgerFrom(await $.store.get(STORE_LIFETIME))
}

/**
 * Adds this session's tally to the lifetime one. Sessions share the store, so
 * the write is conditional on the version read and tried again when another
 * session wrote in between. The copy kept for a reload is cleared first, so a
 * later reload can never add the same numbers twice; if the lifetime write
 * does not land, that copy is put back.
 */
export async function flushLedger($: EngineInterface): Promise<void> {
  await restoreLedger($)
  const pending = session.ledger
  if (isEmptyLedger(pending)) return
  if (!(await keepForReload($, EMPTY_LEDGER))) return
  for (let attempt = 0; attempt < LIFETIME_WRITE_TRIES; attempt++) {
    const { value, version } = await $.store.get(STORE_LIFETIME, { isVersioned: true })
    const { isSet } = await $.store.set(STORE_LIFETIME, mergeLedgers(ledgerFrom(value), pending), { ifVersion: version })
    if (isSet) {
      session.ledger = EMPTY_LEDGER
      session.turnStart = EMPTY_LEDGER
      return
    }
  }
  await keepForReload($, pending)
  $.ui.log(`${PLUGIN_NAME}: the lifetime tally was busy, so this session's numbers were not added to it`)
}

export async function resetLedger($: EngineInterface): Promise<void> {
  session.restoring = Promise.resolve()
  session.ledger = EMPTY_LEDGER
  session.turnStart = EMPTY_LEDGER
  await keepForReload($, EMPTY_LEDGER)
}

/** Records one try for the loop it ran in and answers the nudge, if one is due. */
export async function track(
  $: EngineInterface,
  loop: string,
  action: string,
  failure: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const verdict = recordAttempt(session.trackers.get(loop) ?? EMPTY_TRACKER, { action, failure })
  session.trackers.delete(loop)
  session.trackers.set(loop, verdict.tracker)
  const oldest = session.trackers.keys().next().value
  if (session.trackers.size > MAX_TRACKED_LOOPS && oldest !== undefined) session.trackers.delete(oldest)
  // Past an abort the engine already showed the result as run, so the nudge never reached the model.
  if (verdict.nudge !== undefined && signal?.aborted !== true) {
    await note($, current => ({ ...current, stuckNudges: current.stuckNudges + 1 }))
  }
  return verdict.nudge
}

/** Remembers a loop's last run for the repeat guard, within the cap on loops. */
export function rememberRun(loop: string, run: LastRun): void {
  if (!session.lastRuns.has(loop) && session.lastRuns.size >= MAX_TRACKED_LOOPS) session.lastRuns.clear()
  session.lastRuns.set(loop, run)
}

/** Follows the context fill; a level crossed queues its note, a fill below the re-arm level drops a stale one. */
function noteContextFill(percent: number | undefined): void {
  const step = advanceContextGuard(session.contextWarnedAt, percent)
  session.contextWarnedAt = step.warnedAt
  if (step.note !== undefined) session.pendingContextNote = step.note
  else if (step.warnedAt === NO_CONTEXT_WARNING) session.pendingContextNote = undefined
}

/** The queued context note, handed out once. */
export function takeContextNote(): string | undefined {
  const pending = session.pendingContextNote
  session.pendingContextNote = undefined
  return pending
}

/** Forgets the levels warned at and any queued note: after a compaction, or at a new session. */
function resetContextGuard(): void {
  session.contextWarnedAt = NO_CONTEXT_WARNING
  session.pendingContextNote = undefined
}

/**
 * Claude Code's auto-compaction threshold, read once per window (a model change
 * moves it) from its locally estimated breakdown, which sends no request.
 * Undefined when auto-compaction is off or the host gives no breakdown.
 */
export async function compactionThresholdFor($: EngineInterface, window: number): Promise<number | undefined> {
  if (session.compaction?.window === window) return session.compaction.threshold
  // A failed read throws to the caller and is not kept, so the next call tries again.
  const { context } = await $.session.usage({ breakdown: 'summary' })
  const threshold = context.breakdown === undefined ? undefined : compactionThreshold(context.breakdown)
  session.compaction = { window, threshold }
  return threshold
}

/**
 * A new session (a resume or `/clear` included) or a compaction reads the
 * threshold afresh (auto-compaction may have been turned off) and starts unwarned.
 */
export function forgetCompaction(): void {
  session.compaction = undefined
  session.isFillFailureLogged = false
  resetContextGuard()
}

/**
 * Reads the context fill as of the last response and queues a note for a level
 * crossed. Called at each main-loop Bash or Read call: Claude Code measures the
 * session only at the end of a user turn, too late inside a long one.
 * `$.session.usage()` without a breakdown is free.
 */
export async function followContextFill($: EngineInterface): Promise<void> {
  try {
    const { context } = await $.session.usage()
    noteContextFill(compactionFill(context.tokens, await compactionThresholdFor($, context.window)))
  } catch (error) {
    if (session.isFillFailureLogged) return
    session.isFillFailureLogged = true
    $.ui.log(`${PLUGIN_NAME}: the context fill or compaction threshold was not available, so the context is not watched for now: ${String(error)}`)
  }
}

/** Remembers a background task whose output, at `outputPath`, will end with a status line. */
export function rememberMarkedTask(taskId: string, outputPath: string): void {
  session.markedTasks.delete(taskId)
  session.markedTasks.set(taskId, outputPath)
  if (session.markedTasks.size <= MAX_MARKED_TASKS) return
  const oldest = session.markedTasks.keys().next().value
  if (oldest !== undefined) session.markedTasks.delete(oldest)
}

/**
 * Whether a message to a cold agent is to be held: each sender's first one
 * since the agent last ran is, its next goes through. An agent whose cache dates from a
 * later request has run since, so its next cold wake is a new choice.
 */
export function holdsWake(sender: string, agentId: string, lastRequestAt: number): boolean {
  const pair = `${sender} ${agentId}`
  if (session.heldWakes.get(pair) === lastRequestAt) return false
  session.heldWakes.delete(pair)
  session.heldWakes.set(pair, lastRequestAt)
  const oldest = session.heldWakes.keys().next().value
  if (session.heldWakes.size > MAX_TRACKED_LOOPS && oldest !== undefined) session.heldWakes.delete(oldest)
  return true
}

/** Remembers an agent that reported, so a later message to it can be priced. */
export function rememberFinished(agent: AgentInfo): void {
  session.finishedAgents.delete(agent.id)
  session.finishedAgents.set(agent.id, agent)
  const oldest = session.finishedAgents.keys().next().value
  if (session.finishedAgents.size > MAX_FINISHED_AGENTS && oldest !== undefined) session.finishedAgents.delete(oldest)
}

/** The agents a message can reach: those listed now, and those that finished and left the list. */
export function reachableAgents(listed: readonly AgentInfo[]): AgentInfo[] {
  const listedIds = new Set(listed.map(agent => agent.id))
  return [...listed, ...[...session.finishedAgents.values()].filter(agent => !listedIds.has(agent.id))]
}
