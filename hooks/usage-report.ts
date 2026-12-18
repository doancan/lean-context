// The session figures Claude Code keeps (context fill, its cost estimate, the
// prompt cache), shown by `/lean` beside the plugin's own tally. They are
// Claude Code's numbers, labelled so: not savings. Pure data in, lines out.

import type { SessionUsage } from 'claude-code'

const TOKENS_PER_K = 1000

function contextLine(context: SessionUsage['context']): string {
  const window = `${Math.round(context.window / TOKENS_PER_K)}k`
  if (context.percent === undefined) return `  Context: not measured yet (${window} window)`
  return `  Context: ${context.percent}% of ${window} tokens`
}

function costLine(cost: NonNullable<SessionUsage['cost']>): string {
  // A price Claude Code does not know leaves part of the cost out of its total.
  return `  Cost so far: ${cost.hasUnknownPrice === true ? 'at least ' : ''}$${cost.usd.toFixed(2)} (estimate)`
}

function cacheLine(cache: NonNullable<SessionUsage['promptCache']>): string {
  const state = cache.isWarm ? `warm, ${cache.ttl} TTL` : 'cold'
  const misses = cache.lastMissCauses ?? []
  return `  Prompt cache: ${state}${misses.length > 0 ? `; last misses: ${misses.join(', ')}` : ''}`
}

export function formatUsage(usage: SessionUsage): string[] {
  return [
    "Claude Code's figures for this session (not savings):",
    contextLine(usage.context),
    ...(usage.cost === undefined ? [] : [costLine(usage.cost)]),
    ...(usage.promptCache === undefined ? [] : [cacheLine(usage.promptCache)]),
  ]
}
