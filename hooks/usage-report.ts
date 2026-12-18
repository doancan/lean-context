// The session figures Claude Code keeps (context fill, its cost estimate, the
// prompt cache), shown by `/lean` beside the plugin's own tally. They are
// Claude Code's numbers, labelled so: not savings. Pure data in, lines out.

import type { SessionUsage } from 'claude-code'

import { compactionFill, compactionThreshold } from './context-guard'

const TOKENS_PER_K = 1000
const TOKENS_PER_M = 1000000

function windowSize(tokens: number): string {
  return tokens >= TOKENS_PER_M ? `${Number((tokens / TOKENS_PER_M).toFixed(1))}M` : `${Math.round(tokens / TOKENS_PER_K)}k`
}

function contextLine(context: SessionUsage['context']): string {
  const window = `(${windowSize(context.window)} window)`
  if (context.tokens === undefined) return `  Context: not measured yet ${window}`
  const tokens = `${(context.tokens / TOKENS_PER_K).toFixed(1)}k tokens`
  if (context.breakdown === undefined) return `  Context: ${tokens} ${window}`
  const threshold = compactionThreshold(context.breakdown)
  if (threshold === undefined) return `  Context: ${tokens}; auto-compaction is off ${window}`
  const fill = compactionFill(context.tokens, threshold) ?? 0
  return `  Context: ${tokens}, ${fill}% of the way to auto-compaction at ${windowSize(threshold)} ${window}`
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
