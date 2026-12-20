// What the plugin saved, as plain numbers. Tokens are estimated at four
// characters each, the usual rule of thumb for English text and code.

import type { Ledger } from '../types'
import { COMMAND, COMMAND_ARGS } from './config'
import { PLUGIN_NAME } from './name'

export type { Ledger }

const CHARS_PER_TOKEN = 4

export const EMPTY_LEDGER: Ledger = {
  condensedCalls: 0,
  charsBefore: 0,
  charsAfter: 0,
  charsExtra: 0,
  routedAgents: 0,
  stuckNudges: 0,
  polledWaits: 0,
}

const LEDGER_FIELDS = Object.keys(EMPTY_LEDGER) as ReadonlyArray<keyof Ledger>

/**
 * A ledger from stored JSON: a field that is missing, negative or not a number
 * counts as 0. A tally stored before `charsExtra` existed kept only the net, so
 * a net that grew is read as output kept past the preview, never as a saving.
 */
export function ledgerFrom(stored: unknown): Ledger {
  if (typeof stored !== 'object' || stored === null) return EMPTY_LEDGER
  const fields = stored as Record<string, unknown>
  const count = (key: keyof Ledger) => {
    const value = fields[key]
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  }
  const ledger = Object.fromEntries(LEDGER_FIELDS.map(key => [key, count(key)])) as Ledger
  // Never more extra than was shown: a damaged tally must not inflate the saving.
  if ('charsExtra' in fields) return { ...ledger, charsExtra: Math.min(ledger.charsExtra, ledger.charsAfter) }
  return { ...ledger, charsExtra: Math.max(0, ledger.charsAfter - ledger.charsBefore) }
}

export function isEmptyLedger(ledger: Ledger): boolean {
  return LEDGER_FIELDS.every(key => ledger[key] === 0)
}

export function addCondensation(ledger: Ledger, before: number, after: number): Ledger {
  return {
    ...ledger,
    condensedCalls: ledger.condensedCalls + 1,
    charsBefore: ledger.charsBefore + before,
    charsAfter: ledger.charsAfter + after,
    charsExtra: ledger.charsExtra + Math.max(0, after - before),
  }
}

// Saved and extra are kept apart: an output shown in full where Claude Code
// would have shown a short preview is not a saving, and must not hide one.
function savedTokens(ledger: Ledger): number {
  return Math.round(Math.max(0, ledger.charsBefore - ledger.charsAfter + ledger.charsExtra) / CHARS_PER_TOKEN)
}

function extraTokens(ledger: Ledger): number {
  return Math.round(ledger.charsExtra / CHARS_PER_TOKEN)
}

const PAST_PREVIEW = "kept past Claude Code's preview"

/** The status line: a lead (green while it reports a saving) and a dim detail. */
export type StatusLine = { readonly lead: string; readonly detail: string; readonly isSaving: boolean }

// A turn that saved at least this many tokens gets a one-line summary.
const TURN_SUMMARY_MIN_TOKENS = 5000

function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`
}

/**
 * The status line for a session tally. It shows tokens, estimated, and what
 * was done, never a share: the plugin's share is of the outputs it trimmed,
 * which would read as a session-wide figure it is not.
 */
export function statusLine(ledger: Ledger, isOn: boolean): StatusLine {
  if (!isOn) return { lead: `${PLUGIN_NAME} off`, detail: `/${COMMAND} on turns it back on`, isSaving: false }
  const done = [
    ...(ledger.condensedCalls > 0 ? [counted(ledger.condensedCalls, 'output trimmed', 'outputs trimmed')] : []),
    ...(ledger.routedAgents > 0 ? [counted(ledger.routedAgents, 'agent routed', 'agents routed')] : []),
    ...(ledger.stuckNudges > 0 ? [counted(ledger.stuckNudges, 'loop nudge', 'loop nudges')] : []),
    ...(ledger.polledWaits > 0 ? [counted(ledger.polledWaits, 'poll made a wait', 'polls made waits')] : []),
    ...(extraTokens(ledger) > 0 ? [`~${formatCount(extraTokens(ledger))} tokens ${PAST_PREVIEW}`] : []),
  ]
  const detail = done.length > 0 ? done.join(' · ') : 'nothing to trim yet'
  const tokens = savedTokens(ledger)
  if (tokens === 0) return { lead: `${PLUGIN_NAME} ✓ on`, detail, isSaving: false }
  return { lead: `${PLUGIN_NAME} ✓ ~${formatCount(tokens)} tokens saved`, detail, isSaving: true }
}

/** One line for a turn that saved enough to mention; undefined otherwise. */
export function turnSummary(before: Ledger, after: Ledger): string | undefined {
  const tokens = savedTokens(after) - savedTokens(before)
  if (tokens < TURN_SUMMARY_MIN_TOKENS) return undefined
  const trimmed = counted(after.condensedCalls - before.condensedCalls, 'output trimmed', 'outputs trimmed')
  return `${PLUGIN_NAME} saved ~${formatCount(tokens)} tokens this turn (${trimmed})`
}

export function formatReport(session: Ledger, lifetime: Ledger, isEnabled: boolean, notes: readonly string[] = []): string {
  const line = (label: string, ledger: Ledger) =>
    `${label}: ${ledger.condensedCalls} outputs condensed, ` +
    `${formatSaving(ledger)}, ` +
    `${ledger.routedAgents} agents routed, ${ledger.stuckNudges} loop nudges, ${ledger.polledWaits} polls made waits`
  return [
    `${isEnabled ? 'On' : 'Off'} (${COMMAND_ARGS.map(arg => `/${COMMAND} ${arg}`).join(' · ')})`,
    line('This session', session),
    line('All sessions', lifetime),
    ...notes,
  ].join('\n')
}

export function mergeLedgers(a: Ledger, b: Ledger): Ledger {
  return Object.fromEntries(LEDGER_FIELDS.map(key => [key, a[key] + b[key]])) as Ledger
}

// No share: the plugin's share is of the outputs it trimmed, which reads as a
// session-wide figure it is not.
function formatSaving(ledger: Ledger): string {
  const saved = `${formatCount(savedTokens(ledger))} tokens saved`
  const extra = extraTokens(ledger)
  return extra > 0 ? `${saved}, ${formatCount(extra)} tokens ${PAST_PREVIEW}` : saved
}

function formatCount(count: number): string {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count)
}
