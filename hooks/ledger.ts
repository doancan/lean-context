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

export function formatStatus(ledger: Ledger): string | undefined {
  if (ledger.condensedCalls === 0) return undefined
  const tokens = savedTokens(ledger)
  const verb = tokens >= 0 ? 'saved' : 'added'
  return `${PLUGIN_NAME} ${signedPercent(ledger)} · ${formatCount(Math.abs(tokens))} tok ${verb}`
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
