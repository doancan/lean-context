// A subagent's prompt cache lives five minutes from the start of its last
// request (an hour where the person set that). Bash calls of one message
// that are not plain reads run one after another, so three sleeps of 175 s in one message outlast it,
// and the next request then writes the whole context again, at many times the
// price of reading it. A sleep is therefore cut to end inside the lifetime.
// Pure numbers and text in, text out.

import type { AgentInfo } from 'claude-code'

import { PLUGIN_NAME } from './name'

const LIFETIME_SECONDS = { '5m': 300, '1h': 3600 } as const

/** What an agent's cache is, in words, for the notes that speak of it. */
export const LIFETIME_WORDS = { '5m': 'five minutes', '1h': 'one hour' } as const

// Left for the check after the sleep and for the next request to be sent.
const MARGIN_SECONDS = 30
// Below this, writing the context again costs little more than the extra request a cut sleep leads to.
const MIN_CONTEXT_TOKENS = 60_000

export type CachedAgent = Pick<AgentInfo, 'tokenCount' | 'lastRequest'>

/** Whether the cache of an agent's last request has run out; undefined when its lifetime is not known. */
export function isCold(agent: CachedAgent, now: number): boolean | undefined {
  const { lastRequest } = agent
  if (lastRequest?.cacheTtl === undefined) return undefined
  return now - lastRequest.at >= LIFETIME_SECONDS[lastRequest.cacheTtl] * 1000
}

/**
 * How long an agent may still wait before its cache is lost; undefined when
 * nothing is to be kept: it is lost already, of unknown lifetime, or small.
 */
export function secondsBeforeCold(agent: CachedAgent | undefined, now: number): number | undefined {
  if (agent === undefined || agent.tokenCount < MIN_CONTEXT_TOKENS) return undefined
  const { lastRequest } = agent
  if (lastRequest?.cacheTtl === undefined || isCold(agent, now) === true) return undefined
  const elapsed = Math.floor((now - lastRequest.at) / 1000)
  return Math.max(1, LIFETIME_SECONDS[lastRequest.cacheTtl] - MARGIN_SECONDS - elapsed)
}

// Only a sleep that starts the command and is a step of its own: the length in plain seconds, then the end or a separator.
const LEADING_SLEEP = /^\s*sleep\s+(\d+)(?=[ \t]*(?:$|\n|;|&&))/

// What may run earlier than asked: steps that only read, so an early run shows an early state and changes nothing.
// Programs that can also write or run something are allowed only in the forms listed. `Q` stands for a quoted text.
const READING_STEP = new RegExp(
  `^(?:${[
    String.raw`(?:cat|tail|head|grep|egrep|ls|wc|stat|uptime|ps|echo|printf|cut|tr|jq|cd|true)(?:\s.*)?`,
    String.raw`rg(?!.*\s--pre)\s.*`,
    String.raw`sort(?:\s-[bdfhnruV]+)*`,
    String.raw`uniq(?:\s-[cdiu]+)*`,
    String.raw`date(?:\s[+Q]\S*)?`,
    String.raw`gh (?:pr (?:checks|view)|run (?:view|list))(?:\s.*)?`,
    String.raw`gh api(?:\s(?:-q|--jq|--paginate|[^\s-]\S*))+`,
  ].join('|')})$`,
)
// These run another command inside a step, in double quotes too.
const SUBSTITUTION = /\$\(|`|[<>]\(/
const QUOTED = /'[^']*'|"[^"]*"/g
const HARMLESS_REDIRECT = /\d?>&\d|\d?>\s*\/dev\/null/g

/** A quoted text as one letter; one that may be a flag, or whose own escapes could move its end, stays recognisable. */
function withoutQuoted(text: string): string {
  if (text.startsWith('"') && text.includes('\\')) return '\\'
  return text.length === 2 ? '' : text[1] === '-' ? '-Q' : 'Q'
}

/** Whether every step after the sleep only reads; false for anything not plainly so. */
function onlyReads(rest: string): boolean {
  if (SUBSTITUTION.test(rest)) return false
  const plain = rest.replace(QUOTED, withoutQuoted).replace(HARMLESS_REDIRECT, '')
  // An escape or a comment outside quotes could hide where a quote ends.
  if (/[>\\#'"]/.test(plain)) return false
  return plain.split(/[;|&\n]+/).map(step => step.trim()).every(step => step.length === 0 || READING_STEP.test(step))
}

/** The command with its leading sleep cut to `limit` seconds and a line saying so; undefined when it fits as written, or when what follows does more than read. */
export function withinCache(command: string, limit: number): string | undefined {
  const sleep = LEADING_SLEEP.exec(command.trimEnd())
  if (sleep === null || Number(sleep[1]) <= limit) return undefined
  const rest = command.trimEnd().slice(sleep[0].length)
  if (!onlyReads(rest)) return undefined
  const note = `[${PLUGIN_NAME}: slept ${limit} of ${sleep[1]} s, so this context stays cached; sleep again in your next message if you need to]`
  return `{ sleep ${limit}; echo '${note}'; }${rest}`
}

const CUT_SLEEP = new RegExp(`^\\{ sleep \\d+; echo '\\[${PLUGIN_NAME}: slept \\d+ of (\\d+) s[^']*'; \\}`)

/** A cut command as the model wrote it, so the guards that compare commands see its own. */
export function asWritten(command: string): string {
  return command.replace(CUT_SLEEP, 'sleep $1')
}
