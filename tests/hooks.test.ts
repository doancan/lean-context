import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { REPORT_CONTRACT_MARK } from '../hooks/agent-router'
import { stillRunningNote } from '../hooks/background-wait'
import { STORE_ENABLED } from '../hooks/config'
import { EXIT_MARKER_SUFFIX, withBackgroundExitMarker } from '../hooks/exit-marker'
import { PLUGIN_NAME } from '../hooks/name'
import { exitLine, jestFailures, LOG_DIR, SCRATCH, STATUS_LINE_HINT, STATUS_LINE_START, reasonOf, stdoutOf, testOutput } from './helpers'

/** The world beneath the plugin: a store, a scratchpad, a recorded disk. */
function world(on: On, options: { isWriteRefused?: boolean; isInfoBroken?: boolean; store?: Record<string, unknown> } = {}) {
  mock.store(on, options.store)
  on('ui.log', () => ({ value: undefined }) as never)
  const files = new Map<string, string>()
  on('session.info', () => {
    if (options.isInfoBroken) throw new Error('host gone')
    return { value: { transcriptPath: '', scratchpadDir: SCRATCH } } as never
  })
  on('session.id', () => ({ value: 'session-1' }) as never)
  on('fs.write', (_, e) => {
    if (options.isWriteRefused) throw new Error('EACCES')
    const { path, text: data } = e as unknown as { path: string; text: string }
    files.set(path, data)
    return { value: undefined } as never
  })
  return files
}

/** Answers Bash as a shell would: a marked command's stdout ends with its status line. */
function answerBash(on: On, answer: () => unknown) {
  on('tool.run', { tool: 'Bash' }, (_, e) => {
    const answered = answer() as { result?: { stdout?: string }; isError?: boolean }
    const isMarked = e.command.endsWith(EXIT_MARKER_SUFFIX)
    const isBackground = (answered.result as { backgroundTaskId?: string } | undefined)?.backgroundTaskId !== undefined
    if (!isMarked || isBackground || answered.isError === true || answered.result?.stdout === undefined) return answered as never
    return { ...answered, result: { ...answered.result, stdout: `${answered.result.stdout}${exitLine(0)}` } } as never
  })
}

describe('Bash output', () => {
  test('a short output is left untouched', async ($, on) => {
    world(on)
    answerBash(on, () => ({ result: { stdout: 'ok\n', stderr: '', interrupted: false } }))
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect((ran.result as { stdout: string }).stdout).toBe('ok\n')
    expect(ran.deny).toBeUndefined()
  })

  test('a long test run keeps every failure, head and tail, and stores the whole log', async ($, on) => {
    const files = world(on)
    const stdout = testOutput(400, [120, 250])
    answerBash(on, () => ({ result: { stdout, stderr: '', interrupted: false } }))
    const ran = await $.tool.call({ tool: 'Bash', command: 'cd app && npm test' })
    const shown = (ran.result as { stdout: string }).stdout
    expect(shown).toContain('FAIL src/widget.test.ts > renders 120')
    expect(shown).toContain('FAIL src/widget.test.ts > renders 250')
    expect(shown).toContain('case 0 passes')
    expect(shown).toContain('case 399 passes')
    expect(shown).toMatch(new RegExp(`${LOG_DIR}/bash-[\\w-]+\\.log`))
    expect(shown.length).toBeLessThan(stdout.length / 2)
    expect([...files.values()]).toContain(stdout)
  })

  test('output asked for as content is left whole', async ($, on) => {
    world(on)
    const stdout = testOutput(400)
    answerBash(on, () => ({ result: { stdout, stderr: '', interrupted: false } }))
    for (const command of ['cat build.log', 'npm test 2>&1 | tail -400', 'git diff HEAD~3']) {
      const ran = await $.tool.call({ tool: 'Bash', command })
      expect((ran.result as { stdout: string }).stdout).toBe(stdout)
    }
  })

  test('the output stays whole when the full log cannot be kept', async ($, on) => {
    world(on, { isWriteRefused: true })
    const stdout = testOutput(400, [10])
    answerBash(on, () => ({ result: { stdout, stderr: '', interrupted: false } }))
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect((ran.result as { stdout: string }).stdout).toBe(stdout)
  })

  test('a background command is not condensed, and a marked one is told where its status is', async ($, on) => {
    world(on)
    const stdout = testOutput(400)
    answerBash(on, () => ({ result: { stdout, stderr: '', interrupted: false, backgroundTaskId: 'b1' } }))
    const marked = (await $.tool.call({ tool: 'Bash', command: 'npm run dev' })).result as { stdout: string }
    expect(marked.stdout.startsWith(stdout)).toBe(true)
    expect(marked.stdout).toContain(STATUS_LINE_HINT)
    const plain = (await $.tool.call({ tool: 'Bash', command: 'some-server --port 3000' })).result as { stdout: string }
    expect(plain.stdout).toBe(stdout)
  })

  test('a failed long run stays an error and is condensed', async ($, on) => {
    world(on)
    const text = `Exit code 1\n${testOutput(400, [300])}`
    answerBash(on, () => ({ isError: true, result: text, text }))
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    const reason = ran.deny ?? ran.text ?? ''
    expect(ran.deny !== undefined || ran.isError === true).toBe(true)
    expect(reason).toContain('Exit code 1')
    expect(reason).toContain('renders 300')
    expect(reason.length).toBeLessThan(text.length / 2)
  })

  test('when switched off nothing is condensed', async ($, on) => {
    world(on, { store: { enabled: false } })
    const stdout = testOutput(400)
    answerBash(on, () => ({ result: { stdout, stderr: '', interrupted: false } }))
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect((ran.result as { stdout: string }).stdout).toBe(stdout)
  })

  test('a read of a saved failed log is not mistaken for a failure', async ($, on) => {
    world(on)
    const stdout = `${testOutput(200, [50])}${exitLine(1)}`
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout, stderr: '', interrupted: false } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: "sed -n '1,$p' /saved/out.txt" })
    expect(ran.deny).toBeUndefined()
    expect((ran.result as { stdout: string }).stdout).toBe(stdout)
  })
})

describe('exit marker', () => {
  test('data a runner printed on a pass is left whole', async ($, on) => {
    const files = world(on)
    const stdout = Array.from({ length: 200 }, (_, i) => `${i}\tcustomer-${i * 7}\t${i}.50\tregion-${i % 9}`).join('\n')
    answerBash(on, () => ({ result: { stdout, stderr: '', interrupted: false } }))
    for (const command of ['python3 report.py', 'terraform plan', 'git diff && cargo test']) {
      expect(stdoutOf(await $.tool.call({ tool: 'Bash', command }))).toBe(stdout)
    }
    expect(files.size).toBe(0)
  })

  test('a failing script keeps its log: whole while Claude Code would show it whole, condensed past that', async ($, on) => {
    const files = world(on)
    let stdout = testOutput(150, [70])
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: `${stdout}${exitLine(1)}`, stderr: '', interrupted: false } }) as never)
    const short = await $.tool.call({ tool: 'Bash', command: 'python3 report.py' })
    expect(reasonOf(short)).toContain(`Exit code 1\n${stdout}`)
    stdout = testOutput(3000, [1500])
    const long = await $.tool.call({ tool: 'Bash', command: 'python3 report.py --all' })
    expect(reasonOf(long)).toContain('renders 1500')
    expect([...files.values()]).toContain(stdout)
  })

  test('a data runner is condensed only past what Claude Code would show: more for a pass than for a failure', async ($, on) => {
    const files = world(on)
    let code = 0
    const stdout = testOutput(500)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: code < 0 ? stdout : `${stdout}${exitLine(code)}`, stderr: '', interrupted: false } }) as never)
    expect(stdout.length).toBeGreaterThan(10_000)
    expect(stdout.length).toBeLessThan(30_000)
    expect(stdoutOf(await $.tool.call({ tool: 'Bash', command: 'python3 pass.py' }))).toBe(stdout)
    expect(files.size).toBe(0)
    code = 1
    expect(reasonOf(await $.tool.call({ tool: 'Bash', command: 'python3 fail.py' })).length).toBeLessThan(stdout.length)
    expect(files.size).toBe(1)
    code = -1
    expect(stdoutOf(await $.tool.call({ tool: 'Bash', command: 'python3 unknown.py' })).length).toBeLessThan(stdout.length)
    expect(files.size).toBe(2)
  })

  test('a run that prints its own status is shown as a failure would be', async ($, on) => {
    world(on)
    const stdout = `${jestFailures(12)}\n${testOutput(200)}\nexit=1`
    answerBash(on, () => ({ result: { stdout, stderr: '', interrupted: false } }))
    const shown = stdoutOf(await $.tool.call({ tool: 'Bash', command: 'npm test; echo "exit=$?"' }))
    expect(Array.from({ length: 12 }, (_, i) => `"total": ${901 + i},`).filter(total => !shown.includes(total))).toEqual([])
  })

  test('output Claude Code already cut is never called the full output', async ($, on) => {
    world(on)
    const text = `Exit code 2\n${testOutput(150)}\n\n... [20012 characters truncated] ...\n\n${testOutput(150)}`
    answerBash(on, () => ({ isError: true, result: text, text }))
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test || npm run test:retry' })
    const shown = reasonOf(ran)
    expect(shown).toContain('... [20012 characters truncated] ...')
    expect(shown).not.toContain('Full output')
    expect(shown).toContain('already cut')
    expect(shown).toContain(LOG_DIR)
  })

  test('a data runner\'s failure that Claude Code already cut is passed on as it is', async ($, on) => {
    const files = world(on)
    const text = `Exit code 2\n${testOutput(150)}\n\n... [20012 characters truncated] ...\n\n${testOutput(150)}`
    answerBash(on, () => ({ isError: true, result: text, text }))
    expect(reasonOf(await $.tool.call({ tool: 'Bash', command: 'python3 report.py || exit 2' }))).toBe(text)
    expect(files.size).toBe(0)
  })

  test('a directory change is marked in a subagent only, where it does not outlive the call', async ($, on) => {
    world(on)
    const commands: string[] = []
    on('tool.run', { tool: 'Bash' }, (_, e) => {
      commands.push(e.command)
      return { result: { stdout: 'x', stderr: '', interrupted: false } } as never
    })
    await $.tool.call({ tool: 'Bash', command: 'cd app && npm test' })
    await $.tool.call({ tool: 'Bash', command: 'cd app && npm test', agentId: 'agent-1' } as never)
    expect(commands).toEqual(['cd app && npm test', `cd app && npm test${EXIT_MARKER_SUFFIX}`])
  })

  test('a runner command is marked, and a failure past Claude Code\'s cut keeps its error status', async ($, on) => {
    world(on)
    const commands: string[] = []
    const stdout = `${testOutput(3000, [1500])}${exitLine(1)}`
    on('tool.run', { tool: 'Bash' }, (_, e) => {
      commands.push(e.command)
      return { result: { stdout, stderr: '', interrupted: false } } as never
    })
    const ran = await $.tool.call({ tool: 'Bash', command: 'pytest -q' })
    const reason = ran.deny ?? ran.text ?? ''
    expect(commands[0]).toBe(`pytest -q${EXIT_MARKER_SUFFIX}`)
    expect(ran.deny !== undefined || ran.isError === true).toBe(true)
    expect(reason.startsWith('Exit code 1')).toBe(true)
    expect(reason).toContain('renders 1500')
    expect(reason).not.toContain(STATUS_LINE_START)
  })

  test('a passing marked run loses the marker and keeps its output', async ($, on) => {
    world(on)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: `all good${exitLine(0)}`, stderr: '', interrupted: false } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'make check' })
    expect((ran.result as { stdout: string }).stdout).toBe('all good')
  })

  test('content reads and a trailing & are not marked; a background run keeps its own status', async ($, on) => {
    world(on)
    const commands: string[] = []
    on('tool.run', { tool: 'Bash' }, (_, e) => {
      commands.push(e.command)
      return { result: { stdout: 'x', stderr: '', interrupted: false } } as never
    })
    await $.tool.call({ tool: 'Bash', command: 'cat a.txt' })
    await $.tool.call({ tool: 'Bash', command: 'npm run dev &' })
    await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
    expect(commands.slice(0, 2)).toEqual(['cat a.txt', 'npm run dev &'])
    expect(commands[2]).toBe(withBackgroundExitMarker('npm run dev'))
  })

  test('a saved oversized output is read whole from Claude Code\'s file', async ($, on) => {
    world(on)
    const whole = `${testOutput(4000, [3500])}${exitLine(0)}`
    const bytes = new TextEncoder().encode(whole)
    on('fs.read', (_, e) => {
      const { offset = 0, length = bytes.length, as } = e as unknown as { offset?: number; length?: number; as?: string }
      const range = bytes.slice(offset, offset + length)
      if (as === 'bytes') return { value: { base64: btoa(String.fromCharCode(...range)) } } as never
      return { value: new TextDecoder().decode(range) } as never
    })
    on('tool.run', { tool: 'Bash' }, () => ({
      result: {
        stdout: whole.slice(0, 30_000), stderr: '', interrupted: false,
        persistedOutputPath: '/saved/out.txt', persistedOutputSize: new TextEncoder().encode(whole).length,
      },
    }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    const shown = (ran.result as { stdout: string; persistedOutputPath?: string })
    expect(shown.stdout).toContain('renders 3500')
    expect(shown.stdout).toContain('/saved/out.txt')
    expect(shown.persistedOutputPath).toBeUndefined()
  })

  test('a marked command whose status line is missing is reported as unknown, never as a pass', async ($, on) => {
    world(on)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(300), stderr: '', interrupted: false } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect((ran.result as { stdout: string }).stdout).toContain('exit status of this command is unknown')
  })

  test('a failure the marker records survives a hook that throws', async ($, on) => {
    world(on, { isInfoBroken: true })
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: `${testOutput(300, [10])}${exitLine(2)}`, stderr: '', interrupted: false } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(ran.deny !== undefined || ran.isError === true).toBe(true)
    expect(ran.deny ?? ran.text ?? '').toContain('Exit code 2')
  })

  test('a marked command moved to the background tells the model where its status is', async ($, on) => {
    world(on)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b7', timedOutAfterMs: 120000 } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'cargo test' })
    expect(stdoutOf(ran)).toContain(STATUS_LINE_HINT)
  })
})

describe('loop guard', () => {
  test('the third identical failure carries a nudge, the first two do not', async ($, on) => {
    world(on)
    const text = 'Exit code 1\nError: Cannot find module ./config'
    answerBash(on, () => ({ isError: true, result: text, text }))
    const reasons: string[] = []
    for (let attempt = 0; attempt < 3; attempt++) {
      const ran = await $.tool.call({ tool: 'Bash', command: 'node server.js' })
      reasons.push(ran.deny ?? ran.text ?? '')
    }
    expect(reasons[0]).not.toContain(PLUGIN_NAME)
    expect(reasons[1]).not.toContain(PLUGIN_NAME)
    expect(reasons[2]).toContain('failed 3 times in a row')
  })

  test('a success in between resets the count', async ($, on) => {
    world(on)
    let isFailing = true
    const text = 'Exit code 1\nError: boom'
    answerBash(on, () => (isFailing ? { isError: true, result: text, text } : { result: { stdout: 'ok', stderr: '', interrupted: false } }))
    const reasons: string[] = []
    for (const failing of [true, true, false, true]) {
      isFailing = failing
      const ran = await $.tool.call({ tool: 'Bash', command: 'make' })
      reasons.push(ran.deny ?? ran.text ?? '')
    }
    expect(reasons.join('\n')).not.toContain('failed 3 times')
  })

  test('three different failing edits of one file are not a loop', async ($, on) => {
    world(on)
    on('tool.run', { tool: 'Edit' }, () => ({ isError: true, result: 'String to replace not found', text: 'String to replace not found' }) as never)
    const texts: string[] = []
    for (const old of ['a', 'b', 'c']) {
      const ran = await $.tool.call({ tool: 'Edit', file_path: '/x.ts', old_string: old, new_string: 'z' } as never)
      texts.push(ran.deny ?? ran.text ?? '')
    }
    expect(texts.join('\n')).not.toContain('failed 3 times')
  })
})

describe('Agent routing', () => {
  async function route($: Engine, on: On, input: Record<string, unknown>) {
    world(on)
    const seen: Array<Record<string, unknown>> = []
    on('tool.run', { tool: 'Agent' }, (_, e) => {
      seen.push(e as unknown as Record<string, unknown>)
      return { result: { status: 'completed', content: [] } } as never
    })
    await $.tool.call({ tool: 'Agent', description: 'task', prompt: 'do it', ...input } as never)
    return seen[0] ?? {}
  }

  test('a search agent with no model goes to haiku and gets the report contract', async ($, on) => {
    const seen = await route($, on, { description: 'Find config loaders' })
    expect(seen.model).toBe('haiku')
    expect(String(seen.prompt)).toContain(REPORT_CONTRACT_MARK)
  })

  test('an architecture task goes to opus', async ($, on) => {
    const seen = await route($, on, { description: 'Review the architecture' })
    expect(seen.model).toBe('opus')
  })

  test('an explicit model is never changed', async ($, on) => {
    const seen = await route($, on, { subagent_type: 'Explore', model: 'sonnet' })
    expect(seen.model).toBe('sonnet')
  })

  test('typed agents keep their model, a find-and-fix task is not a lookup', async ($, on) => {
    world(on)
    const seen: Array<Record<string, unknown>> = []
    on('tool.run', { tool: 'Agent' }, (_, e) => {
      seen.push(e as unknown as Record<string, unknown>)
      return { result: { status: 'completed', content: [] } } as never
    })
    await $.tool.call({ tool: 'Agent', description: 'Review the change', prompt: 'p', subagent_type: 'feature-dev:code-reviewer' } as never)
    await $.tool.call({ tool: 'Agent', description: 'Find and fix login bug', prompt: 'p' } as never)
    expect(seen[0]?.model).toBeUndefined()
    expect(seen[1]?.model).toBe('sonnet')
  })

  test('an explicit opus on implementation work runs as asked, with a reminder to whoever chose it', async ($, on) => {
    world(on)
    const seen: Array<Record<string, unknown>> = []
    on('tool.run', { tool: 'Agent' }, (_, e) => {
      seen.push(e as unknown as Record<string, unknown>)
      return { result: { status: 'completed', content: [] } } as never
    })
    const main = await $.tool.call({ tool: 'Agent', description: 'Fix network findings', prompt: 'p', model: 'opus' } as never)
    const nested = await $.tool.call({ tool: 'Agent', description: 'Fix network findings', prompt: 'p', model: 'opus', agentId: 'agent-1' } as never)
    const review = await $.tool.call({ tool: 'Agent', description: 'Review the change', prompt: 'p', model: 'opus' } as never)
    expect(seen.map(input => input.model)).toEqual(['opus', 'opus', 'opus'])
    expect((main.context ?? []).join('\n')).toContain('Sonnet')
    expect((nested.context ?? []).join('\n')).toContain('Sonnet')
    expect(review.context).toBeUndefined()
  })
})

describe('agent reports', () => {
  const REPORT = { agentId: 'agent-1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'Outcome: done' }

  async function delivered($: Engine, on: On, agent: Record<string, unknown> | undefined, answer: Record<string, unknown> = { text: REPORT.text, review: 'cleared' }) {
    world(on)
    on('agent.list', () => {
      if (agent === undefined) throw new Error('host gone')
      return { value: [{ id: 'agent-1', ...agent }] } as never
    })
    on('agent.report', () => answer as never)
    return (await $.agent.report(REPORT as never)) as unknown as Record<string, unknown>
  }
  const lastRequest = { at: 0, model: 'claude-opus-5-6', cacheTtl: '5m' }

  test('a large agent\'s report says what a late message to it costs', async ($, on) => {
    const report = await delivered($, on, { tokenCount: 187_400, lastRequest })
    expect(String(report.text).startsWith('Outcome: done\n')).toBe(true)
    expect(report.text).toContain('187k tokens')
    expect(report.review).toBe('cleared')
  })

  test('a small agent\'s is left as it is', async ($, on) => {
    expect((await delivered($, on, { tokenCount: 119_000, lastRequest })).text).toBe('Outcome: done')
  })

  test('an agent cached for an hour is said to be', async ($, on) => {
    expect((await delivered($, on, { tokenCount: 187_400, lastRequest: { ...lastRequest, cacheTtl: '1h' } })).text).toContain('one hour')
  })

  test('a report another plugin took stays taken', async ($, on) => {
    expect(await delivered($, on, { tokenCount: 187_400, lastRequest }, { consumed: 'kept' })).toEqual({ consumed: 'kept' })
  })

  test('nothing is added while the plugin is off', async ($, on) => {
    mock.store(on, { [STORE_ENABLED]: false })
    on('agent.list', () => ({ value: [{ id: 'agent-1', tokenCount: 187_400, lastRequest }] }) as never)
    on('agent.report', () => ({ text: REPORT.text }) as never)
    expect(await $.agent.report(REPORT as never)).toEqual({ text: REPORT.text } as never)
  })

  test('a report that is empty stays empty, so the caller is told of the stop alone', async ($, on) => {
    expect((await delivered($, on, { tokenCount: 187_400, lastRequest }, { text: '' })).text).toBe('')
  })

  test('a failed lookup leaves the report whole', async ($, on) => {
    expect((await delivered($, on, undefined)).text).toBe('Outcome: done')
  })
})

describe('messages to a cold agent', () => {
  const NOW = 10 * 60_000
  const cold = { id: 'a1', name: 'reviewer', status: 'completed', tokenCount: 225_000, startTime: 1, lastRequest: { at: 0, model: 'claude-opus-5-6', cacheTtl: '5m' } }

  function messaging(on: On, agents: () => unknown[], store?: Record<string, unknown>) {
    world(on, store === undefined ? {} : { store })
    on('clock.now', () => ({ value: NOW }) as never)
    on('agent.list', () => ({ value: agents() }) as never)
    const sent: string[] = []
    on('tool.run', { tool: 'SendMessage' }, (_, e) => {
      sent.push(String((e as unknown as { message: string }).message))
      return { result: { success: true, message: 'sent' } } as never
    })
    return sent
  }
  const send = ($: Engine, to: string, message = 'look again') => $.tool.call({ tool: 'SendMessage', to, message } as never)

  test('the first is held with what it costs, and sending it again goes through', async ($, on) => {
    const sent = messaging(on, () => [cold])
    const held = await send($, 'a1')
    expect(reasonOf(held as never)).toContain('225k tokens')
    expect(sent).toEqual([])
    await send($, 'a1')
    expect(sent).toEqual(['look again'])
  })

  test('an agent addressed by name is found; after it ran again and went cold, it is held again', async ($, on) => {
    let agent = cold
    const sent = messaging(on, () => [agent])
    await send($, 'reviewer')
    await send($, 'reviewer')
    expect(sent.length).toBe(1)
    agent = { ...cold, lastRequest: { ...cold.lastRequest, at: 60_000 } }
    await send($, 'reviewer')
    expect(sent.length).toBe(1)
  })

  test('an agent Claude Code no longer lists is known from its report', async ($, on) => {
    let listed: unknown[] = [{ ...cold, status: 'running' }]
    const sent = messaging(on, () => listed)
    on('agent.report', () => ({ text: 'Outcome: done' }) as never)
    await $.agent.report({ agentId: 'a1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'Outcome: done' } as never)
    listed = []
    expect(reasonOf((await send($, 'reviewer')) as never)).toContain('225k tokens')
    listed = [{ ...cold, status: 'running' }]
    await send($, 'a1')
    expect(sent.length).toBe(1)
  })

  test('of two agents with one name the newest is the one addressed', async ($, on) => {
    const warm = { ...cold, id: 'a2', startTime: 2, lastRequest: { ...cold.lastRequest, at: NOW - 1000 } }
    const sent = messaging(on, () => [warm, cold])
    await send($, 'reviewer')
    expect(sent.length).toBe(1)
  })

  test('each sender is told once', async ($, on) => {
    const sent = messaging(on, () => [cold])
    await send($, 'a1')
    const other = await $.tool.call({ tool: 'SendMessage', to: 'a1', message: 'mine', agentId: 'a7' } as never)
    expect(reasonOf(other as never)).toContain('225k tokens')
    await send($, 'a1')
    expect(sent).toEqual(['look again'])
  })

  test('an empty report still tells when the agent last ran', async ($, on) => {
    let listed: unknown[] = [cold]
    const sent = messaging(on, () => listed)
    on('agent.report', (_, e) => ({ text: (e as unknown as { text: string }).text }) as never)
    const report = { agentId: 'a1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'done' }
    await $.agent.report(report as never)
    listed = [{ ...cold, lastRequest: { ...cold.lastRequest, at: NOW - 5000 } }]
    await $.agent.report({ ...report, status: 'stopped', text: '' } as never)
    listed = []
    await send($, 'a1')
    expect(sent.length).toBe(1)
  })

  test('a call without a message, to hear when a session is idle, goes out', async ($, on) => {
    world(on)
    on('agent.list', () => ({ value: [cold] }) as never)
    let calls = 0
    on('tool.run', { tool: 'SendMessage' }, () => { calls++; return { result: { success: true } } as never })
    await $.tool.call({ tool: 'SendMessage', to: 'a1', notify_when_idle: true } as never)
    expect(calls).toBe(1)
  })

  test('warm and unknown receivers, and a switched-off plugin, are never held', async ($, on) => {
    const sent = messaging(on, () => [{ ...cold, lastRequest: { ...cold.lastRequest, at: NOW - 1000 } }])
    await send($, 'a1')
    await send($, 'main')
    expect(sent.length).toBe(2)
  })

  test('off, a cold agent is messaged at once', async ($, on) => {
    const sent = messaging(on, () => [cold], { [STORE_ENABLED]: false })
    await send($, 'a1')
    expect(sent.length).toBe(1)
  })

  test('when the agents cannot be listed the message goes out', async ($, on) => {
    const sent = messaging(on, () => { throw new Error('host gone') })
    await send($, 'a1')
    expect(sent.length).toBe(1)
  })
})

/** The session's count of polls made waits, as `/lean` reports it. */
async function polledWaits($: Engine): Promise<number> {
  const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
  const match = /This session: .*?(\d+) polls made waits/.exec(report)
  if (match === null) throw new Error(`no poll count in: ${report}`)
  return Number(match[1])
}

describe('background waits', () => {
  const OUT = '/t/tasks'
  /** Records every Bash call as the engine runs it, answering with what `answer` gives for it. */
  function recordBash(on: On, answer: (command: string) => Record<string, unknown>) {
    const seen: Array<Record<string, unknown>> = []
    on('tool.run', { tool: 'Bash' }, (_, e) => {
      seen.push(e as unknown as Record<string, unknown>)
      return { result: { stdout: '', stderr: '', interrupted: false, ...answer(e.command) } } as never
    })
    return seen
  }
  const background = (id: string) => ({ backgroundTaskId: id, backgroundOutputPath: `${OUT}/${id}.output` })

  test('a background command gets a status line, and a subagent poll of its output waits for it', async ($, on) => {
    world(on)
    const seen = recordBash(on, command => (command.includes('npm run build') ? background('b9') : {}))
    await $.tool.call({ tool: 'Bash', command: 'npm run build', run_in_background: true, agentId: 'a1' } as never)
    const ran = await $.tool.call({ tool: 'Bash', command: `sleep 60; cat ${OUT}/b9.output`, agentId: 'a1' } as never)
    expect(seen[0]?.command).toBe(withBackgroundExitMarker('npm run build'))
    expect(String(seen[1]?.command)).toContain(`tail -c 512 '${OUT}/b9.output'`)
    expect(String(seen[1]?.command).endsWith(`cat ${OUT}/b9.output`)).toBe(true)
    expect(Number(seen[1]?.timeout)).toBeGreaterThanOrEqual(175_000)
    expect(ran.deny).toBeUndefined()
    expect(await polledWaits($)).toBe(1)
  })

  test('a runner moved to the background by its timeout is waited for too', async ($, on) => {
    world(on)
    const seen = recordBash(on, command => (command.includes('cargo test') ? { ...background('b7'), timedOutAfterMs: 120000 } : {}))
    await $.tool.call({ tool: 'Bash', command: 'cargo test', agentId: 'a1' } as never)
    await $.tool.call({ tool: 'Bash', command: `sleep 90 && tail -20 ${OUT}/b7.output`, agentId: 'a1' } as never)
    expect(String(seen[1]?.command)).toContain('while')
  })

  test('the main loop, an unknown task and a path the engine did not name are left as written', async ($, on) => {
    world(on)
    const seen = recordBash(on, command => (command.includes('build') ? background('b5') : {}))
    await $.tool.call({ tool: 'Bash', command: 'npm run build', run_in_background: true } as never)
    const polls = [
      { tool: 'Bash', command: `sleep 60; cat ${OUT}/b5.output` },
      { tool: 'Bash', command: `sleep 60; cat ${OUT}/other.output`, agentId: 'a1' },
      { tool: 'Bash', command: 'sleep 60; cat "$D/tasks/b5.output"', agentId: 'a1' },
    ]
    for (const poll of polls) await $.tool.call(poll as never)
    expect(seen.slice(1).map(call => call.command)).toEqual(polls.map(poll => poll.command))
    expect(await polledWaits($)).toBe(0)
  })

  test('a wait that reached its cap lets the next poll of that task through as written', async ($, on) => {
    world(on)
    const seen = recordBash(on, command =>
      command.includes('npm run dev') ? background('b4') : { stdout: `${stillRunningNote('b4')}\nlistening` },
    )
    await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true, agentId: 'a1' } as never)
    await $.tool.call({ tool: 'Bash', command: `sleep 60; tail ${OUT}/b4.output`, agentId: 'a1' } as never)
    await $.tool.call({ tool: 'Bash', command: `sleep 60; tail ${OUT}/b4.output`, agentId: 'a1' } as never)
    expect(String(seen[1]?.command)).toContain('while')
    expect(seen[2]?.command).toBe(`sleep 60; tail ${OUT}/b4.output`)
  })

  test('a capped wait whose read fails still lets the next poll through', async ($, on) => {
    world(on)
    const seen: string[] = []
    on('tool.run', { tool: 'Bash' }, (_, e) => {
      seen.push(e.command)
      if (e.command.includes('npm run dev')) return { result: { stdout: '', stderr: '', interrupted: false, ...background('b6') } } as never
      return { deny: `Exit code 1\n${stillRunningNote("b6")}` } as never
    })
    await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true, agentId: 'a1' } as never)
    const poll = `sleep 60; tail -5 ${OUT}/b6.output | grep -q Listening`
    await $.tool.call({ tool: 'Bash', command: poll, agentId: 'a1' } as never)
    await $.tool.call({ tool: 'Bash', command: poll, agentId: 'a1' } as never)
    expect(seen[1]).toContain('while')
    expect(seen[2]).toBe(poll)
  })

  test('a poll the person refuses is not counted', async ($, on) => {
    world(on)
    on('tool.run', { tool: 'Bash' }, (_, e) =>
      (e.command.includes('build') ? { result: { stdout: '', stderr: '', interrupted: false, ...background('b2') } } : { deny: 'no' }) as never,
    )
    await $.tool.call({ tool: 'Bash', command: 'npm run build', run_in_background: true, agentId: 'a1' } as never)
    const ran = await $.tool.call({ tool: 'Bash', command: `sleep 60; cat ${OUT}/b2.output`, agentId: 'a1' } as never)
    expect(ran.deny !== undefined || ran.isError === true).toBe(true)
    expect(await polledWaits($)).toBe(0)
  })

  /** A subagent whose last request began `ago` seconds back, on a five-minute cache. */
  function runningAgent(on: On, ago: number, cacheTtl = '5m') {
    on('clock.now', () => ({ value: 1_000_000 }) as never)
    on('agent.list', () => ({ value: [{ id: 'a1', status: 'running', tokenCount: 220_000, lastRequest: { at: 1_000_000 - ago * 1000, model: 'claude-opus-5-6', cacheTtl } }] }) as never)
  }

  test('a second sleep in one message is cut before the cache is lost', async ($, on) => {
    world(on)
    runningAgent(on, 176)
    const seen = recordBash(on, () => ({}))
    await $.tool.call({ tool: 'Bash', command: 'sleep 175; gh pr checks 12', agentId: 'a1' } as never)
    expect(String(seen[0]?.command)).toContain('sleep 94;')
    expect(String(seen[0]?.command).endsWith('; gh pr checks 12')).toBe(true)
  })

  test('a sleep before a test run is left whole, and the run still marked', async ($, on) => {
    world(on)
    runningAgent(on, 176)
    const seen = recordBash(on, () => ({}))
    await $.tool.call({ tool: 'Bash', command: 'sleep 175; npm test', agentId: 'a1' } as never)
    expect(seen[0]?.command).toBe(`sleep 175; npm test${EXIT_MARKER_SUFFIX}`)
  })

  test('cut waits that fail are no loop', async ($, on) => {
    world(on)
    runningAgent(on, 176)
    on('tool.run', { tool: 'Bash' }, () => ({ isError: true, result: { stdout: '', stderr: '', interrupted: false }, text: 'Exit code 1' }) as never)
    for (let run = 0; run < 4; run++) {
      const ran = await $.tool.call({ tool: 'Bash', command: 'sleep 175; grep -q done x.log', agentId: 'a1' } as never)
      expect(reasonOf(ran as never)).not.toContain('times in a row')
    }
  })

  test('a sleep in time, on a one-hour cache, or in the main loop runs as written', async ($, on) => {
    world(on)
    runningAgent(on, 176, '1h')
    const seen = recordBash(on, () => ({}))
    await $.tool.call({ tool: 'Bash', command: 'sleep 175', agentId: 'a1' } as never)
    await $.tool.call({ tool: 'Bash', command: 'sleep 175' } as never)
    expect(seen.map(call => call.command)).toEqual(['sleep 175', 'sleep 175'])
  })

  test('a wait for a task ends before the cache is lost, and the task is still waited for next time', async ($, on) => {
    world(on)
    runningAgent(on, 200)
    const seen = recordBash(on, command => (command.includes('npm run build') ? background('b8') : { stdout: `${stillRunningNote('b8', 70)}\n` }))
    await $.tool.call({ tool: 'Bash', command: 'npm run build', run_in_background: true, agentId: 'a1' } as never)
    const poll = { tool: 'Bash', command: `sleep 60; cat ${OUT}/b8.output`, agentId: 'a1' }
    await $.tool.call(poll as never)
    await $.tool.call(poll as never)
    expect(String(seen[1]?.command)).toContain('SECONDS + 70')
    expect(String(seen[2]?.command)).toContain('SECONDS + 70')
  })

  test('a subagent runner with no timeout of its own gets the longer one; the main loop keeps the default', async ($, on) => {
    world(on)
    const seen = recordBash(on, () => ({}))
    await $.tool.call({ tool: 'Bash', command: 'swift test', agentId: 'agent-1' } as never)
    await $.tool.call({ tool: 'Bash', command: 'swift test', agentId: 'agent-1', timeout: 60_000 } as never)
    await $.tool.call({ tool: 'Bash', command: 'swift test' })
    expect(seen[0]?.timeout).toBe(240_000)
    expect(seen[1]?.timeout).toBe(60_000)
    expect(seen[2]?.timeout).toBeUndefined()
  })

  test('switched off, nothing is rewritten', async ($, on) => {
    world(on, { store: { enabled: false } })
    const seen = recordBash(on, () => background('b3'))
    await $.tool.call({ tool: 'Bash', command: 'npm run build', run_in_background: true, agentId: 'a1' } as never)
    expect(seen[0]?.command).toBe('npm run build')
  })
})

describe('repeat guard', () => {
  test('a re-run with the same long output gets a pointer, an edit in between clears it', async ($, on) => {
    world(on)
    answerBash(on, () => ({ result: { stdout: testOutput(400, [7]), stderr: '', interrupted: false } }))
    on('tool.run', { tool: 'Edit' }, () => ({ result: { filePath: '/x.ts' } }) as never)
    const first = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    const second = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    await $.tool.call({ tool: 'Edit', file_path: '/x.ts', old_string: 'a', new_string: 'b' } as never)
    const third = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(stdoutOf(first)).toContain('renders 7')
    expect(stdoutOf(second)).toContain('byte-for-byte identical')
    expect(stdoutOf(third)).toContain('renders 7')
  })

  test('a sed -i between two runs clears the repeat memory', async ($, on) => {
    world(on)
    on('tool.run', { tool: 'Bash' }, (_, e) => {
      if (e.command.startsWith('sed')) return { result: { stdout: '', stderr: '', interrupted: false } } as never
      return { result: { stdout: `${testOutput(400, [7])}${exitLine(0)}`, stderr: '', interrupted: false } } as never
    })
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    await $.tool.call({ tool: 'Bash', command: "sed -i '' 's/a/b/' src/x.ts" })
    const third = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(stdoutOf(third)).toContain('renders 7')
  })

  test('a new prompt clears the repeat memory', async ($, on) => {
    world(on)
    answerBash(on, () => ({ result: { stdout: testOutput(400, [7]), stderr: '', interrupted: false } }))
    on('prompt.submit', (_, e) => ({ ...(e as object), isSubmitted: true }) as never)
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    await $.prompt.submit({ text: 'I changed the config, try again' } as never).catch(() => undefined)
    const second = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(stdoutOf(second)).toContain('renders 7')
  })
})

describe('read outline', () => {
  test('a whole read of a long source file shows its head and an outline', async ($, on) => {
    world(on)
    const source = Array.from({ length: 2400 }, (_, i) => (i % 100 === 0 ? `export function f${i}() {` : `  const v${i} = ${i} // padding padding`)).join('\n')
    on('fs.stat', () => ({ value: { kind: 'file', size: source.length } }) as never)
    on('fs.read', () => ({ value: source }) as never)
    const reads: Array<Record<string, unknown>> = []
    on('tool.run', { tool: 'Read' }, (_, e) => {
      reads.push(e as unknown as Record<string, unknown>)
      return { result: { type: 'text', file: { filePath: '/big.ts', content: 'head', numLines: 250, startLine: 1, totalLines: 2400 } } } as never
    })
    const ran = await $.tool.call({ tool: 'Read', file_path: '/big.ts' })
    expect(reads[0]?.limit).toBe(250)
    expect((ran.context ?? []).join('\n')).toContain('801  export function f800() {')
    await $.tool.call({ tool: 'Read', file_path: '/big.ts', offset: 300, limit: 50 })
    expect(reads[1]?.limit).toBe(50)
  })

  test('a file Read shows whole, and one whose outline would name little, are read as asked', async ($, on) => {
    world(on)
    const sources: Record<string, string> = {
      '/mid.ts': `${Array.from({ length: 2000 }, (_, i) => `export function f${i}() { return ${i} }`).join('\n')}\n`,
      '/arrows.ts': Array.from({ length: 2400 }, (_, i) => (i % 20 === 0 ? `const f${i} = () => {` : `  use(${i}) // padding padding`)).join('\n'),
    }
    const sourceOf = (e: unknown) => sources[(e as { path: string }).path] ?? ''
    on('fs.stat', (_, e) => ({ value: { kind: 'file', size: sourceOf(e).length } }) as never)
    on('fs.read', (_, e) => ({ value: sourceOf(e) }) as never)
    const limits: unknown[] = []
    on('tool.run', { tool: 'Read' }, (_, e) => {
      limits.push(e.limit)
      return { result: { type: 'text', file: { filePath: '/x', content: 'x', numLines: 1, startLine: 1, totalLines: 1 } } } as never
    })
    await $.tool.call({ tool: 'Read', file_path: '/mid.ts' })
    await $.tool.call({ tool: 'Read', file_path: '/arrows.ts' })
    expect(limits).toEqual([undefined, undefined])
  })
})

describe('compaction', () => {
  test('a compaction carries the keep-list to the summarizer', async ($, on) => {
    world(on)
    const told: string[] = []
    on('session.compact', (_, e) => {
      told.push(String((e as { instructions?: string }).instructions))
      return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as never
    })
    await $.session.compact({ trigger: 'manual', instructions: 'focus on auth', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never).catch(() => undefined)
    expect(told[0] ?? '').toContain('focus on auth')
    expect(told[0] ?? '').toContain(`${PLUGIN_NAME}: keep`)
  })
})
