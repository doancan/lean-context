// A subagent that has finished keeps its context, but the prompt cache holds it
// for minutes only. A message that comes later makes the whole context be
// written again, at many times the price of reading it. The report of a large
// subagent therefore says so, and the first message to one gone cold is held
// once with what it costs, so its sender decides knowing it.
// Pure numbers in, text out.

import type { AgentInfo } from 'claude-code'

import { type CachedAgent, isCold, LIFETIME_WORDS } from './cache-deadline'
import { PLUGIN_NAME } from './name'

// Below this, writing the context again costs less than a new agent, which
// starts with tens of thousands of tokens of its own and must find its way again.
const LARGE_CONTEXT_TOKENS = 120_000

const thousands = (tokens: number) => `${Math.round(tokens / 1000)}k tokens`

/** The note a finished agent's report ends with; undefined when resuming it late is cheap enough. */
export function coldAgentNote(agent: CachedAgent | undefined): string | undefined {
  const lifetime = agent?.lastRequest?.cacheTtl
  if (agent === undefined || lifetime === undefined || agent.tokenCount < LARGE_CONTEXT_TOKENS) return undefined
  return (
    `[${PLUGIN_NAME}: this agent holds ${thousands(agent.tokenCount)}, cached for ${LIFETIME_WORDS[lifetime]}. A message to it after that pays to write them all again. ` +
    'For later follow-up, start a new agent with this report and the file paths it needs, unless the work depends on details only this agent read.]'
  )
}

// A working agent gets the message in its running turn, with its cache in use.
const AT_REST: ReadonlySet<AgentInfo['status']> = new Set(['idle', 'completed', 'failed', 'killed'])

/** What a message to this agent would cost now, for its sender; undefined when it is not a cold wake of a large one. */
export function coldWakeCost(agent: (CachedAgent & Pick<AgentInfo, 'status'>) | undefined, now: number): string | undefined {
  if (agent === undefined || !AT_REST.has(agent.status) || agent.tokenCount < LARGE_CONTEXT_TOKENS) return undefined
  if (isCold(agent, now) !== true) return undefined
  return (
    `${PLUGIN_NAME}: not sent yet. This agent holds ${thousands(agent.tokenCount)} and its cache has expired, so waking it writes them all again and every later call re-reads them. ` +
    'If the follow-up can be done from its report, the diff and file paths (a re-review, a check, unrelated work), start a new agent with those instead. ' +
    'If it continues work this agent wrote or needs what only it knows, send the message again: it goes through.'
  )
}

/** The agent a message is addressed to: by id, else the newest of that name. */
export function addressee<T extends Pick<AgentInfo, 'id' | 'name' | 'startTime'>>(agents: readonly T[], to: string): T | undefined {
  const byId = agents.find(agent => agent.id === to)
  if (byId !== undefined) return byId
  return agents.filter(agent => agent.name === to).reduce<T | undefined>(
    (newest, agent) => (newest === undefined || agent.startTime > newest.startTime ? agent : newest),
    undefined,
  )
}
