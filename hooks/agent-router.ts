// Routes a subagent to a model that fits its task when the caller left the
// model open, and gives every subagent a reporting contract so its handoff
// is short, verifiable and complete. An explicit model is never changed; an
// explicit opus on well-specified implementation work only gets a reminder.

import { PLUGIN_NAME } from './name'



export type AgentModel = 'haiku' | 'sonnet' | 'opus'

export type AgentRequest = {
  readonly prompt: string
  readonly description: string
  readonly subagentType?: string
  readonly model?: string
}

export type AgentRoute = {
  /** Absent when the request already chose, or nothing clearly fits. */
  readonly model?: AgentModel
  readonly prompt: string
}

// Judgment-heavy work: getting it wrong costs more than the model does.
const HARD_WORK =
  /\b(hard to reproduce|intermittent|architect\w*|design|plan|security|vulnerab\w*|audit|root cause|race condition|deadlock|flaky|hard bug|debug\w*|review|migration|concurren\w*|refactor\w* across|trade-?offs?)\b|mimari|tasarım|güvenlik|denetim|kök neden|hata avı|incele/i

// Lookup work: breadth, not depth.
const LOOKUP_WORK =
  /\b(find|search|locate|list|inventory|grep|scan|where is|which files|enumerate|count|summari[sz]e (?:the )?(?:logs?|output))\b|listele|envanter|dosya tara/i

// Well-specified building work.
const BUILD_WORK =
  /\b(implement|write (?:the )?tests?|add (?:a |the )?tests?|fix\b|apply (?:the|these)|wire up|rename)\b|\buygula\b|test yaz|düzelt/i

// Judgment the caller names by its subject; read only for the reminder, never to pick a model.
const OPEN_WORK = /\b(why|hunt|investigat\w*|research|triage|explor\w*|prototype|panel|root[- ]cause)\b/i

// What the task text of building work asks for, when its description names only the subject.
// An order starts its sentence or follows "and" or "then"; "how they implement" and "the open PR 12" are none.
const ORDER_START = String.raw`(?:^|[.:;,!?)\n]\s*|\n\s*[-*]\s+|\b(?:and|then|please|must|should)\s+)`
const BUILD_ORDER = new RegExp(
  String.raw`\b(?:red first|tests? first)\b|${ORDER_START}(?:implement|write the tests?|open (?:a |the |its |one )?(?:draft )?(?:PR|pull request)(?!\s+#?\d))\b`,
  'i',
)

// Agent types with no model of their own, which follow the caller's choice.
const UNTYPED_AGENTS = new Set(['', 'general-purpose', 'claude'])

export const REPORT_CONTRACT_MARK = `[${PLUGIN_NAME} report contract]`

const REPORT_CONTRACT = `

${REPORT_CONTRACT_MARK}
Finish with one report, the only thing your caller reads:
- Outcome: done / partly done / blocked, in one line.
- Evidence: file:line references and the commands you ran with their result; no file dumps or long logs.
- Open issues and anything you could not verify, stated plainly.
Keep it under 300 words unless the task asks for more. Hold the project's quality bar: no shortcuts, no placeholder code.
If the same action fails the same way twice, change approach instead of retrying.
Every tool call re-reads your whole context, so make fewer of them: put independent read-only commands in one Bash call or one message of parallel calls. To wait for a background command, sleep 60 to 110 s before reading its output, not many short polls; a sleep past the Bash timeout (120 s unless set) moves to the background itself. Do not end your turn while a command whose result you need is still running, unless it needs more than half an hour: being woken after five minutes writes your whole context again.
If you start agents of your own, name each one's model: sonnet for well-specified implementation and fixes, haiku for lookups, opus for design, review, security and hard debugging.`

export function routeAgent(request: AgentRequest): AgentRoute {
  const prompt = request.prompt.includes(REPORT_CONTRACT_MARK)
    ? request.prompt
    : request.prompt + REPORT_CONTRACT
  const model = request.model === undefined ? chooseModel(request) : undefined
  return model === undefined ? { prompt } : { model, prompt }
}

function chooseModel(request: AgentRequest): AgentModel | undefined {
  // A typed agent's definition chose its model; routing it could change a reviewer's.
  if (!UNTYPED_AGENTS.has(request.subagentType ?? '')) return undefined
  // The short description states the task's intent; the prompt is mostly context.
  const intent = request.description
  // Strongest need first: a task that finds and fixes is a fix, never a lookup.
  if (HARD_WORK.test(intent)) return 'opus'
  if (BUILD_WORK.test(intent)) return 'sonnet'
  if (LOOKUP_WORK.test(intent)) return 'haiku'
  return undefined
}

// Sonnet 5.6's price per token, input, output and cache alike, is half of Opus 5.6's (5.5 likewise).
const MODEL_REMINDER =
  `${PLUGIN_NAME}: this subagent runs on opus for well-specified implementation work. ` +
  'Sonnet costs less per token (Sonnet 5.6 half of Opus 5.6) and fits such work; keep opus for design, review, security and hard debugging. ' +
  'The choice stands as made.'

/** A reminder for an explicit opus on implementation work an untyped agent does; undefined otherwise. */
export function modelReminder(request: AgentRequest): string | undefined {
  if (request.model === undefined || !/opus/i.test(request.model)) return undefined
  if (!UNTYPED_AGENTS.has(request.subagentType ?? '')) return undefined
  const intent = request.description
  if (HARD_WORK.test(intent) || OPEN_WORK.test(intent)) return undefined
  return BUILD_WORK.test(intent) || BUILD_ORDER.test(request.prompt) ? MODEL_REMINDER : undefined
}
