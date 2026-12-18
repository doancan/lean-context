// Whether the prompt-side parts of the plugin took effect this session. A plugin
// seated above user plugins (an organization's policy plugin, for one) can
// answer `prompt.compose` and `prompt.attachment` itself, and then the
// guidance section and the context diet never run: the plugin reports that
// rather than working around it.

export type Reach = {
  /** Tool calls seen: proof the session has made requests. */
  readonly toolCalls: number
  /** Times the system-prompt hook ran. */
  readonly composeRuns: number
  /** Times a listing or injected-context hook ran. */
  readonly attachmentRuns: number
}

export const EMPTY_REACH: Reach = { toolCalls: 0, composeRuns: 0, attachmentRuns: 0 }

const NOT_REACHED =
  'not reached this session: another plugin seated above user plugins (such as an organization policy) may answer it'

/** One line per prompt-side part, for the /lean report; none before the first request. */
export function formatReach(reach: Reach): string[] {
  if (reach.composeRuns > 0) {
    const diet = reach.attachmentRuns > 0 ? 'applied' : 'nothing to slim yet'
    return [`Prompt guidance: applied · context diet: ${diet}`]
  }
  if (reach.toolCalls === 0) return []
  return [`Prompt guidance and context diet: ${NOT_REACHED}. Output condensing, loop guard and agent routing still run.`]
}
