// A subagent that has finished keeps its context, but the prompt cache holds it
// for minutes only. A message that comes later makes the whole context be
// written again, at many times the price of reading it. The report of a large
// subagent therefore says so, where its caller decides how to go on.
// Pure numbers in, text out.

import type { AgentInfo } from 'claude-code'

import { PLUGIN_NAME } from './name'

// Below this, writing the context again costs less than a new agent, which
// starts with tens of thousands of tokens of its own and must find its way again.
const LARGE_CONTEXT_TOKENS = 120_000

/** The note a finished agent's report ends with; undefined when resuming it late is cheap enough. */
export function coldAgentNote(agent: Pick<AgentInfo, 'tokenCount' | 'lastRequest'> | undefined): string | undefined {
  if (agent === undefined || agent.tokenCount < LARGE_CONTEXT_TOKENS || agent.lastRequest?.cacheTtl !== '5m') return undefined
  return (
    `[${PLUGIN_NAME}: this agent holds ${Math.round(agent.tokenCount / 1000)}k tokens, cached for five minutes. A message to it after that pays to write them all again. ` +
    'For later follow-up, start a new agent with this report and the file paths it needs, unless the work depends on details only this agent read.]'
  )
}
