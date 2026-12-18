// Shrinks the context every request carries again: the skill and agent
// listings, the using-superpowers primer, and the schemas of tools a session
// rarely calls. Every skill, agent and tool stays reachable by name; only the
// prose about it gets shorter. Pure text in, text out.

/** Tools a session rarely calls, moved behind ToolSearch: their schemas load when asked for. */
export const RARELY_USED_TOOLS: ReadonlySet<string> = new Set([
  'Workflow',
  'ScheduleWakeup',
  'ListAgents',
])

const SKILL_DESCRIPTION_CHARS = 110
// A skill whose description insists on when it must load keeps more of that rule.
const INSISTENT_SKILL_CHARS = 220
const INSISTENT = /\bTRIGGER\b|\bMUST\b|\bmandatory\b|\bALWAYS\b/
const AGENT_DESCRIPTION_CHARS = 150
const AGENT_TOOLS_CHARS = 60

// The sentence that says when a skill applies is the one worth keeping.
const WHEN_SENTENCE = /\b(?:use (?:this |it )?(?:when|for|before|whenever|to)|triggers?|triggered|load before|read (?:this )?before|invoke)\b/i
// A sentence that says when a skill must not run keeps it from firing on the wrong task.
const NOT_SENTENCE = /\b(?:do not use|don't use|not for|skip (?:it|this) when|never use)\b/i

// `- name: …` and `- plugin:skill: …`; a name holds no spaces.
const LISTING_LINE = /^(- [^\s:]+(?::[^\s:]+)*): (.+)$/

/** `- name: long description` lines get the first sentence plus the "use when" one. */
export function compactSkillListing(text: string): string {
  return text
    .split('\n')
    .map(line => {
      const match = LISTING_LINE.exec(line)
      if (match === null) return line
      const description = match[2] ?? ''
      const limit = INSISTENT.test(description) ? INSISTENT_SKILL_CHARS : SKILL_DESCRIPTION_CHARS
      return `${match[1]}: ${shortDescription(description, limit)}`
    })
    .join('\n')
}

/** `- type: description (Tools: ...)` lines keep a short description and a short tool list. */
export function compactAgentListing(text: string): string {
  return text
    .split('\n')
    .map(line => {
      const match = LISTING_LINE.exec(line)
      if (match === null) return line
      const body = match[2] ?? ''
      const toolsAt = body.lastIndexOf(' (Tools: ')
      const description = toolsAt < 0 ? body : body.slice(0, toolsAt)
      const tools = toolsAt < 0 ? '' : ` ${clip(body.slice(toolsAt + 1), AGENT_TOOLS_CHARS, ')')}`
      return `${match[1]}: ${shortDescription(description, AGENT_DESCRIPTION_CHARS)}${tools}`
    })
    .join('\n')
}

const SUPERPOWERS_MARK = 'You have superpowers.'

export const SUPERPOWERS_PRIMER = `You have superpowers: skills, listed by name. Before acting on a task, including before clarifying questions, check whether a listed skill applies, even partly. If one does, load it with the Skill tool, say "Using <skill> to <purpose>", and follow it; a checklist in it becomes todos. Process skills (brainstorming, systematic-debugging) come before implementation skills. A subagent dispatched for a specific task skips this. The user's own instructions (CLAUDE.md, direct requests) override skills.`

const SUPERPOWERS_BLOCK = /<EXTREMELY_IMPORTANT>\s*You have superpowers\.[\s\S]*?<\/EXTREMELY_IMPORTANT>/

/** The using-superpowers primer, replaced by its rules alone; every other part of the text stays. */
export function compactSuperpowers(text: string): string {
  if (!text.includes(SUPERPOWERS_MARK)) return text
  return SUPERPOWERS_BLOCK.test(text) ? text.replace(SUPERPOWERS_BLOCK, SUPERPOWERS_PRIMER) : text
}

function shortDescription(description: string, limit: number): string {
  // A sentence ends at . ! or ? followed by a capital: a "?" inside a quote does not split.
  const sentences = description.split(/(?<!\b(?:e\.g|i\.e|etc|vs))(?<=[.!?])\s+(?=[A-Z])/)
  const first = (sentences[0] ?? '').trim()
  const rest = sentences.slice(1)
  const when = WHEN_SENTENCE.test(first) ? undefined : rest.find(sentence => WHEN_SENTENCE.test(sentence))?.trim()
  const not = rest.find(sentence => NOT_SENTENCE.test(sentence))?.trim()
  const head = clip([first, when].filter(Boolean).join(' '), limit, '')
  // The exclusion is kept whole beyond the limit: dropping it would change when the skill fires.
  return not === undefined || head.includes(not) ? head : `${head} ${not}`
}

/** Cuts at a word boundary and marks the cut; `closing` is kept at the end. */
function clip(text: string, limit: number, closing: string): string {
  if (text.length <= limit) return text
  const cut = text.slice(0, limit - closing.length - 1)
  const atWord = cut.slice(0, Math.max(cut.lastIndexOf(' '), Math.floor(limit / 2)))
  return `${atWord.trimEnd()}…${closing}`
}
