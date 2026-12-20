import { describe, expect, test } from 'claude-code/testing'

import { modelReminder, routeAgent } from '../hooks/agent-router'
import { BACKGROUND_WAIT_SECONDS, gaveUpOn, parsePoll, stillRunningNote, waitingPoll } from '../hooks/background-wait'
import { condensePolicy } from '../hooks/command-policy'
import { classify, collapseRepeats, condense, normalizeLines } from '../hooks/condense'
import { compactAgentListing, compactSkillListing, compactSuperpowers, SUPERPOWERS_PRIMER } from '../hooks/context-diet'
import { advanceContextGuard, compactionFill, NO_CONTEXT_WARNING } from '../hooks/context-guard'
import { canMarkExit, isBackgroundMarked, readExitMarker, withBackgroundExitMarker, withExitMarker, withoutExitMarker } from '../hooks/exit-marker'
import { isOutlineable, outline } from '../hooks/read-outline'
import { EMPTY_LEDGER, ledgerFrom, statusLine, turnSummary } from '../hooks/ledger'
import { checkRepeat } from '../hooks/repeat-guard'
import { formatUsage } from '../hooks/usage-report'
import { EMPTY_TRACKER, failureSignature, recordAttempt } from '../hooks/stuck'
import { exitLine } from './helpers'

const filler = (count: number) => Array.from({ length: count }, (_, i) => `compiling crate_${i} v0.1.${i}`)

describe('condense', () => {
  test('strips colour codes and keeps what a progress bar ended on', () => {
    expect(normalizeLines('\x1b[31mred\x1b[0m\n10%\r50%\r100%')).toEqual(['red', '100%'])
  })

  test('folds a run of identical lines into one with its count', () => {
    expect(collapseRepeats(['a', 'b', 'b', 'b', 'b', 'c', 'c'])).toEqual(['a', 'b  [×4]', 'c', 'c'])
  })

  test('reads summary counts as benign and real failures as errors', () => {
    expect(classify('Tests: 0 failed, 42 passed')).toBe('plain')
    expect(classify('error[E0308]: mismatched types')).toBe('error')
    expect(classify('  --> src/main.rs:12:5')).toBe('error')
    expect(classify('warning: unused variable: `x`')).toBe('warning')
  })

  test('keeps Turkish and other Unicode text intact', () => {
    const lines = [...filler(200), 'HATA: dosya bulunamadı — ğüşıöç İ', 'error: başarısız', ...filler(200)]
    const out = condense(lines.join('\n'))
    expect(out.isCondensed).toBe(true)
    expect(out.text).toContain('HATA: dosya bulunamadı — ğüşıöç İ')
    expect(out.text).toContain('error: başarısız')
  })

  test('an empty output and a small one are returned as given', () => {
    expect(condense('').isCondensed).toBe(false)
    expect(condense('one\ntwo').text).toBe('one\ntwo')
  })

  test('a single huge line is clipped, not dropped', () => {
    const out = condense(`${'x'.repeat(50_000)}\n${filler(100).join('\n')}`)
    expect(out.text).toContain('…[+')
    expect(out.text.length).toBeLessThan(10_000)
  })

  test('the omission marker counts what it hid', () => {
    const out = condense(filler(400).join('\n'))
    expect(out.text).toMatch(/… \[\d+ lines omitted\] …/)
  })
})

describe('command policy', () => {
  test('runners are condensed, content reads never, the rest only when oversized', () => {
    expect(condensePolicy('cargo test --workspace')).toBe('runner')
    expect(condensePolicy('cd web && CI=1 npx vitest run')).toBe('runner')
    expect(condensePolicy('timeout 120 bun test src')).toBe('runner')
    expect(condensePolicy('./scripts/check.sh')).toBe('runner')
    expect(condensePolicy('cat package.json')).toBe('never')
    expect(condensePolicy('timeout 60 cat big.log')).toBe('never')
    expect(condensePolicy('npm test 2>&1 | grep FAIL')).toBe('never')
    expect(condensePolicy('git log --oneline -50')).toBe('never')
    expect(condensePolicy('gh pr diff 12')).toBe('never')
    expect(condensePolicy('curl -s https://example.test/api')).toBe('never')
    expect(condensePolicy('kubectl logs api-0')).toBe('never')
    expect(condensePolicy('git status')).toBe('oversized-only')
    expect(condensePolicy('some-tool --report')).toBe('oversized-only')
  })
})

describe('agent router', () => {
  test('the report contract is added once', () => {
    const once = routeAgent({ prompt: 'p', description: 'Implement parser' })
    const twice = routeAgent({ prompt: once.prompt, description: 'Implement parser' })
    expect(twice.prompt).toBe(once.prompt)
    expect(once.model).toBe('sonnet')
  })

  test('a Turkish intent is routed too', () => {
    expect(routeAgent({ prompt: 'p', description: 'Mimari incelemesi' }).model).toBe('opus')
    expect(routeAgent({ prompt: 'p', description: 'Arayüz metnini güncelle' }).model).toBeUndefined()
  })

  test('a typed agent keeps the model its definition chose', () => {
    expect(routeAgent({ prompt: 'p', description: 'List the files', subagentType: 'my-auditor' }).model).toBeUndefined()
    expect(routeAgent({ prompt: 'p', description: 'List the files', subagentType: 'Explore' }).model).toBeUndefined()
    expect(routeAgent({ prompt: 'p', description: 'Find config loaders' }).model).toBe('haiku')
  })
})

describe('model reminder', () => {
  test('an explicit opus on well-specified implementation work gets a reminder', () => {
    expect(modelReminder({ prompt: 'p', description: 'Fix network and SSH findings', model: 'opus' })).toContain('Sonnet')
    expect(modelReminder({ prompt: 'p', description: 'Implement the picker', model: 'claude-opus-5-5' })).toBeDefined()
  })

  test('judgment work, other models, typed agents and open intents get none', () => {
    expect(modelReminder({ prompt: 'p', description: 'Review PRs 455 457', model: 'opus' })).toBeUndefined()
    expect(modelReminder({ prompt: 'p', description: 'Fix the flaky upload test', model: 'opus' })).toBeUndefined()
    expect(modelReminder({ prompt: 'p', description: 'Fix network findings', model: 'sonnet' })).toBeUndefined()
    expect(modelReminder({ prompt: 'p', description: 'Fix network findings' })).toBeUndefined()
    expect(modelReminder({ prompt: 'p', description: 'Fix it', model: 'opus', subagentType: 'rust-specialist' })).toBeUndefined()
    expect(modelReminder({ prompt: 'p', description: 'Homebrew tab redesign', model: 'opus' })).toBeUndefined()
  })
})

describe('background wait', () => {
  test('a background command keeps its status and gains a status line', () => {
    const wrapped = withBackgroundExitMarker('npm test')
    expect(isBackgroundMarked(wrapped)).toBe(true)
    expect(isBackgroundMarked('npm test')).toBe(false)
    expect(wrapped.startsWith('( npm test\n)')).toBe(true)
    expect(wrapped.endsWith('(exit $lean_context_status)')).toBe(true)
  })

  test('a sleep of a waiting length before reading a task output is a poll', () => {
    const path = '/private/tmp/claude-501/proj/s1/tasks/b0nruhr7r.output'
    expect(parsePoll(`sleep 170; cat ${path}`)).toEqual({ taskId: 'b0nruhr7r', check: `cat ${path}` })
    expect(parsePoll(`sleep 30 && tail -5 "${path}" | grep -E "error"`)?.taskId).toBe('b0nruhr7r')
    expect(parsePoll(`sleep 600; cat ${path}`)?.taskId).toBe('b0nruhr7r')
  })

  test('a short sleep, a bare sleep or a read of another file is not a poll', () => {
    expect(parsePoll('sleep 60')).toBeUndefined()
    expect(parsePoll('sleep 5; tail -3 /t/tasks/b1.output')).toBeUndefined()
    expect(parsePoll('sleep 60; tail -5 /scratch/build.log')).toBeUndefined()
    expect(parsePoll('npm test; cat /t/tasks/b1.output')).toBeUndefined()
  })

  test('the wait reads the path it is given, ends at the cap with a note naming the task, then runs the check', () => {
    const poll = parsePoll('sleep 60; tail -3 /t/tasks/b1.output')
    if (poll === undefined) throw new Error('not a poll')
    const command = waitingPoll(poll, "/t/it's/tasks/b1.output")
    expect(command).toContain(`+ ${BACKGROUND_WAIT_SECONDS}`)
    expect(command).toContain(`'/t/it'\\''s/tasks/b1.output'`)
    expect(command.endsWith('tail -3 /t/tasks/b1.output')).toBe(true)
    expect(gaveUpOn(`${stillRunningNote('b1')}\nbuilding…`)).toBe('b1')
    expect(gaveUpOn('build finished')).toBeUndefined()
  })

  test('a tally stored before polls were counted reads them as none', () => {
    expect(ledgerFrom({ condensedCalls: 2, charsBefore: 10, charsAfter: 5, charsExtra: 0 }).polledWaits).toBe(0)
  })
})

describe('loop signature', () => {
  test('timings and counters do not make a repeat look new', () => {
    expect(failureSignature('Error: timeout after 312 ms at 0x7ffe'))
      .toBe(failureSignature('Error: timeout after 5120 ms at 0x1a2b'))
  })

  test('the nudge comes again at the sixth repeat, not every time', () => {
    let tracker = EMPTY_TRACKER
    const nudges: boolean[] = []
    for (let i = 0; i < 6; i++) {
      const verdict = recordAttempt(tracker, { action: 'make', failure: 'boom' })
      tracker = verdict.tracker
      nudges.push(verdict.nudge !== undefined)
    }
    expect(nudges).toEqual([false, false, true, false, false, true])
  })
})

describe('exit marker parsing', () => {
  test('the marker is read off the end and the command restored', () => {
    expect(readExitMarker(`out${exitLine(2)}`)).toEqual({ output: 'out', exitCode: 2 })
    expect(readExitMarker('no marker')).toEqual({ output: 'no marker' })
    expect(withoutExitMarker(withExitMarker('npm test  '))).toBe('npm test')
    expect(canMarkExit('npm run dev &', false)).toBe(false)
    expect(canMarkExit('a && b', false)).toBe(true)
    expect(canMarkExit('make \\', false)).toBe(false)
  })
})

describe('context diet', () => {
  test('a skill line keeps its name, first sentence and its "use when" sentence', () => {
    const listing = [
      'Skills you can call:',
      '- swiftui-pro: Comprehensively reviews SwiftUI code. It has many words about history and more filler text here. Use when reading or reviewing SwiftUI projects.',
      '- find-skills: Helps users discover skills when they ask questions like "how do I do X", "is there a skill that can...", or express interest.',
    ].join('\n')
    const out = compactSkillListing(listing).split('\n')
    expect(out[0]).toBe('Skills you can call:')
    expect(out[1]).toBe('- swiftui-pro: Comprehensively reviews SwiftUI code. Use when reading or reviewing SwiftUI projects.')
    expect(out[2]?.startsWith('- find-skills: Helps users discover skills')).toBe(true)
  })

  test('an insistent skill keeps more of its rule, a long one is cut at a word', () => {
    const insistent = `- claude-api: Reference for the API. TRIGGER when ${'the prompt names a model, '.repeat(20)}`
    const long = `- plain: ${'word '.repeat(80)}`
    expect((compactSkillListing(insistent).length)).toBeGreaterThan(200)
    expect(compactSkillListing(long).length).toBeLessThan(170)
    expect(compactSkillListing(long).endsWith('…')).toBe(true)
  })

  test('an agent line keeps a short tool list with its closing parenthesis', () => {
    const line = `- Explore: Read-only search agent. ${'More detail. '.repeat(20)}(Tools: All tools except Agent, Artifact, ArtifactComments, ArtifactData, ExitPlanMode, Edit, Write)`
    const out = compactAgentListing(line)
    expect(out.startsWith('- Explore: Read-only search agent.')).toBe(true)
    expect(out.endsWith('…)')).toBe(true)
  })

  test('only the superpowers primer is replaced', () => {
    const block = '<EXTREMELY_IMPORTANT>\nYou have superpowers.\n...long...\n</EXTREMELY_IMPORTANT>'
    expect(compactSuperpowers(block)).toBe(SUPERPOWERS_PRIMER)
    expect(compactSuperpowers(`other hook said hi\n${block}`)).toBe(`other hook said hi\n${SUPERPOWERS_PRIMER}`)
    expect(compactSuperpowers('other hook context')).toBe('other hook context')
  })
})

describe('listings and commands', () => {
  test('plugin:skill lines are compacted and a "Do NOT use" rule is kept', () => {
    const line = `- superpowers:brainstorming: Explores ideas first. ${'Filler words here. '.repeat(15)}Use before any creative work. Do NOT use for trivial edits.`
    const out = compactSkillListing(line)
    expect(out.length).toBeLessThan(line.length)
    expect(out.startsWith('- superpowers:brainstorming: Explores ideas first.')).toBe(true)
    expect(out).toContain('Do NOT use for trivial edits.')
  })

  test('a multi-line command is judged by its last line; timeout flags are skipped', () => {
    expect(condensePolicy('npm run build\ncat dist/report.json')).toBe('never')
    expect(condensePolicy('timeout -s KILL 60 npm test')).toBe('runner')
    expect(condensePolicy('python3 gen.py ok; echo "exit1=$?"; python3 gen.py ok; echo "exit2=$?"')).toBe('runner')
    expect(condensePolicy('cat a.txt; echo done')).toBe('never')
    expect(condensePolicy('echo hello')).toBe('never')
    expect(canMarkExit('npm test |', false)).toBe(false)
  })
})

describe('repeat guard', () => {
  const big = 'x'.repeat(2000)
  test('the same command with the same output in a row gets a pointer', () => {
    const first = checkRepeat(undefined, 'npm test', big, 'c1')
    expect(first.pointer).toBeUndefined()
    const second = checkRepeat(first.last, 'npm test', big, 'c2')
    expect(second.pointer).toContain('call c1')
  })
  test('a changed output, another command or a short output is sent again', () => {
    const first = checkRepeat(undefined, 'npm test', big, 'c1')
    expect(checkRepeat(first.last, 'npm test', `${big}y`, 'c2').pointer).toBeUndefined()
    expect(checkRepeat(first.last, 'make', big, 'c2').pointer).toBeUndefined()
    const small = checkRepeat(undefined, 'ls', 'a', 'c1')
    expect(checkRepeat(small.last, 'ls', 'a', 'c2').pointer).toBeUndefined()
  })
})

describe('read outline', () => {
  test('declarations are listed with line numbers; markdown gets headings', () => {
    const code = ['import x', 'export function alpha() {}', '  const y = 1', 'class Beta {', '  private async gamma() {}', 'pub fn delta() {}'].join('\n')
    const out = outline(code, 'a.ts')
    expect(out).toContain('2  export function alpha() {}')
    expect(out).toContain('4  class Beta {')
    expect(out).toContain('6  pub fn delta() {}')
    expect(out).not.toContain('const y')
    expect(outline('# Title\ntext\n## Part', 'doc.md')).toContain('3  ## Part')
    expect(isOutlineable('data.json')).toBe(false)
    expect(isOutlineable('src/app.swift')).toBe(true)
  })
})

describe('context guard', () => {
  const step = (warnedAt: number, percent: number | undefined) => advanceContextGuard(warnedAt, percent)

  test('warns once as the context crosses 70% and once at 85%', () => {
    expect(step(NO_CONTEXT_WARNING, 50).note).toBeUndefined()
    const at72 = step(NO_CONTEXT_WARNING, 72)
    expect(at72.note).toContain('72% of the way to auto-compaction')
    expect(step(at72.warnedAt, 78).note).toBeUndefined()
    const at86 = step(at72.warnedAt, 86)
    expect(at86.note).toContain('will run soon')
    expect(step(at86.warnedAt, 93).note).toBeUndefined()
  })

  test('a jump past both levels gives only the later note, and a compaction re-arms both', () => {
    const jump = step(NO_CONTEXT_WARNING, 91)
    expect(jump.note).toContain('will run soon')
    expect(step(jump.warnedAt, 55).warnedAt).toBe(jump.warnedAt)
    const compacted = step(jump.warnedAt, 22)
    expect(compacted.warnedAt).toBe(NO_CONTEXT_WARNING)
    expect(step(compacted.warnedAt, 71).note).toContain('71% of the way')
  })

  test('fill is measured against the compaction threshold, not the window', () => {
    expect(compactionFill(280000, 367000)).toBe(76)
    expect(compactionFill(undefined, 367000)).toBeUndefined()
    expect(compactionFill(280000, undefined)).toBeUndefined()
    expect(compactionFill(280000, 0)).toBeUndefined()
  })

  test('an unmeasured context changes nothing, and no note tells the model to stop', () => {
    expect(step(70, undefined)).toEqual({ warnedAt: 70 })
    for (const percent of [72, 88]) expect(step(NO_CONTEXT_WARNING, percent).note).not.toMatch(/wrap up|stop|finish/i)
  })
})

describe('usage report', () => {
  const breakdown = (threshold: number | undefined) =>
    ({ autoCompactThreshold: threshold, rawMaxTokens: 400000, isAutoCompactEnabled: threshold !== undefined }) as never

  test('shows Claude Code figures, labelled as such, with fill against the compaction threshold', () => {
    const lines = formatUsage({
      startedAt: 0,
      context: { tokens: 39400, window: 1000000, percent: 4, breakdown: breakdown(367000) },
      rateLimits: [],
      cost: { usd: 1.234 },
      promptCache: { isWarm: true, ttl: '1h', lastMissCauses: ['ttl_expired_5m', 'tools_changed'] },
    })
    expect(lines.join('\n')).toContain("Claude Code's figures")
    expect(lines).toContain('  Context: 39.4k tokens, 11% of the way to auto-compaction at 367k (1M window)')
    expect(lines).toContain('  Cost so far: $1.23 (estimate)')
    expect(lines).toContain('  Prompt cache: warm, 1h TTL; last misses: ttl_expired_5m, tools_changed')
  })

  test('says what is not known rather than inventing it', () => {
    const unmeasured = formatUsage({ startedAt: 0, context: { window: 1000000 }, rateLimits: [], cost: { usd: 0.5, hasUnknownPrice: true } })
    expect(unmeasured).toContain('  Context: not measured yet (1M window)')
    expect(unmeasured).toContain('  Cost so far: at least $0.50 (estimate)')
    expect(unmeasured.join('\n')).not.toContain('Prompt cache')
    const noBreakdown = formatUsage({ startedAt: 0, context: { tokens: 1500, window: 200000, percent: 1 }, rateLimits: [] })
    expect(noBreakdown).toContain('  Context: 1.5k tokens (200k window)')
    const autoOff = formatUsage({ startedAt: 0, context: { tokens: 1500, window: 200000, percent: 1, breakdown: breakdown(undefined) }, rateLimits: [] })
    expect(autoOff).toContain('  Context: 1.5k tokens; auto-compaction is off (200k window)')
  })
})

describe('status line', () => {
  const ledger = (fields: Partial<typeof EMPTY_LEDGER>) => ({ ...EMPTY_LEDGER, ...fields })

  test('says the plugin is on before anything is trimmed, and how to turn it back on when off', () => {
    expect(statusLine(EMPTY_LEDGER, true)).toEqual({ lead: 'lean-context ✓ on', detail: 'nothing to trim yet', isSaving: false })
    expect(statusLine(ledger({ condensedCalls: 3, charsBefore: 9000, charsAfter: 1000 }), false))
      .toEqual({ lead: 'lean-context off', detail: '/lean on turns it back on', isSaving: false })
  })

  test('shows tokens saved as an estimate, with what was done, and no share that could read as session-wide', () => {
    const line = statusLine(ledger({ condensedCalls: 7, charsBefore: 60000, charsAfter: 10400, routedAgents: 2 }), true)
    expect(line).toEqual({ lead: 'lean-context ✓ ~12.4k tokens saved', detail: '7 outputs trimmed · 2 agents routed', isSaving: true })
    expect(`${line.lead} ${line.detail}`).not.toContain('%')
  })

  test('shows what was saved, and separately what was kept past the preview, never netting one against the other', () => {
    const line = statusLine(ledger({ condensedCalls: 3, charsBefore: 42000, charsAfter: 13912, charsExtra: 3912 }), true)
    expect(line).toEqual({
      lead: 'lean-context ✓ ~8.0k tokens saved',
      detail: "3 outputs trimmed · ~978 tokens kept past Claude Code's preview",
      isSaving: true,
    })
  })

  test('an output fuller than the preview alone is no saving and no failure, only a neutral count', () => {
    const line = statusLine(ledger({ condensedCalls: 1, charsBefore: 2000, charsAfter: 5912, charsExtra: 3912 }), true)
    expect(line).toEqual({ lead: 'lean-context ✓ on', detail: "1 output trimmed · ~978 tokens kept past Claude Code's preview", isSaving: false })
    expect(`${line.lead} ${line.detail}`).not.toMatch(/fail|added|warn/i)
  })

  test('counts in the singular and leaves out what did not happen', () => {
    const line = statusLine(ledger({ routedAgents: 1, stuckNudges: 1 }), true)
    expect(line).toEqual({ lead: 'lean-context ✓ on', detail: '1 agent routed · 1 loop nudge', isSaving: false })
  })
})

describe('turn summary', () => {
  const before = { ...EMPTY_LEDGER, condensedCalls: 2, charsBefore: 10000, charsAfter: 2000 }

  test('a turn that saved 5k tokens or more gets one line', () => {
    const after = { ...before, condensedCalls: 5, charsBefore: 50000, charsAfter: 9200 }
    expect(turnSummary(before, after)).toBe('lean-context saved ~8.2k tokens this turn (3 outputs trimmed)')
  })

  test('a smaller saving, or only output kept past the preview, gets none', () => {
    expect(turnSummary(before, { ...before, condensedCalls: 3, charsBefore: 20000, charsAfter: 3000 })).toBeUndefined()
    expect(turnSummary(before, { ...before, condensedCalls: 3, charsBefore: 12000, charsAfter: 30000, charsExtra: 20000 })).toBeUndefined()
  })

  test('output kept past the preview in the same turn does not shrink the saving it reports', () => {
    const after = { ...before, condensedCalls: 5, charsBefore: 52000, charsAfter: 19200, charsExtra: 8000 }
    expect(turnSummary(before, after)).toBe('lean-context saved ~8.2k tokens this turn (3 outputs trimmed)')
  })
})
