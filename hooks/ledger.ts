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
  routedAgents: 0,
  stuckNudges: 0,
}

const LEDGER_FIELDS = Object.keys(EMPTY_LEDGER) as ReadonlyArray<keyof Ledger>

/** A ledger from stored JSON: a field that is missing, negative or not a number counts as 0. */
export function ledgerFrom(stored: unknown): Ledger {
  if (typeof stored !== 'object' || stored === null) return EMPTY_LEDGER
  const fields = stored as Record<string, unknown>
  const count = (key: keyof Ledger) => {
    const value = fields[key]
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  }
  return Object.fromEntries(LEDGER_FIELDS.map(key => [key, count(key)])) as Ledger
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
  }
}

function savedTokens(ledger: Ledger): number {
  return Math.round((ledger.charsBefore - ledger.charsAfter) / CHARS_PER_TOKEN)
}

function savedPercent(ledger: Ledger): number {
  if (ledger.charsBefore === 0) return 0
  return Math.round((1 - ledger.charsAfter / ledger.charsBefore) * 100)
}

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
  ]
  const detail = done.length > 0 ? done.join(' · ') : 'nothing to trim yet'
  const tokens = savedTokens(ledger)
  if (ledger.condensedCalls === 0 || tokens === 0) return { lead: `${PLUGIN_NAME} ✓ on`, detail, isSaving: false }
  // Shown more than Claude Code's short preview would have: the failure's detail, kept on purpose.
  if (tokens < 0) return { lead: `${PLUGIN_NAME} ✓ ~${formatCount(-tokens)} tokens of extra failure detail kept`, detail, isSaving: false }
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
    `${ledger.routedAgents} agents routed, ${ledger.stuckNudges} loop nudges`
  return [
    `${isEnabled ? 'On' : 'Off'} (${COMMAND_ARGS.map(arg => `/${COMMAND} ${arg}`).join(' · ')})`,
    line('This session', session),
    line('All sessions', lifetime),
    ...notes,
  ].join('\n')
}

export function mergeLedgers(a: Ledger, b: Ledger): Ledger {
  return {
    condensedCalls: a.condensedCalls + b.condensedCalls,
    charsBefore: a.charsBefore + b.charsBefore,
    charsAfter: a.charsAfter + b.charsAfter,
    routedAgents: a.routedAgents + b.routedAgents,
    stuckNudges: a.stuckNudges + b.stuckNudges,
  }
}

/** The change in shown size, signed: −40% when the plugin showed less, +20% when it showed more. */
function signedPercent(ledger: Ledger): string {
  const percent = savedPercent(ledger)
  return percent >= 0 ? `−${percent}%` : `+${-percent}%`
}

// Saved when the plugin showed less than Claude Code would have; added when it
// showed more (a condensed pass with its tail can be longer than a short preview).
function formatSaving(ledger: Ledger): string {
  const tokens = savedTokens(ledger)
  const verb = tokens >= 0 ? 'saved' : 'added'
  return `${formatCount(Math.abs(tokens))} tokens ${verb} (${signedPercent(ledger)} of those outputs)`
}

function formatCount(count: number): string {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count)
}
