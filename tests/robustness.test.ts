import type { EngineInterface, On, ToolCallResult } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { MARKER_TAIL_BYTES, READ_CHUNK_BYTES, STORE_ENABLED, STORE_LIFETIME } from '../hooks/config'
import { PLUGIN_NAME } from '../hooks/name'
import { recoverStatus } from '../hooks/saved-output'
import { session, track } from '../hooks/state'
import { exitLine, LOG_DIR, SCRATCH, STATUS_LINE_START, stdoutOf, testOutput } from './helpers'

// The test runner has timers; the plugin's own lib set (no DOM, no Node) does not declare them.
declare function setTimeout(callback: (value?: unknown) => void, ms: number): unknown

/** A versioned store the test can read and change, as another session would. */
function versionedStore(on: On, entries: Record<string, unknown> = {}, conflicts = { lifetime: 0 }) {
  const values = new Map<string, { value: unknown; version: number }>(
    Object.entries(entries).map(([key, value]) => [key, { value, version: 1 }]),
  )
  const writes: string[] = []
  const reads: string[] = []
  on('store.get', (_, e) => {
    const { key, isVersioned } = e as unknown as { key: string; isVersioned?: true }
    reads.push(key)
    const held = values.get(key)
    return (isVersioned ? { value: held?.value, version: held?.version ?? 0 } : { value: held?.value }) as never
  })
  on('store.set', (_, e) => {
    const { key, value, ifVersion } = e as unknown as { key: string; value: unknown; ifVersion?: number }
    if (key === STORE_LIFETIME && ifVersion !== undefined && conflicts.lifetime > 0) {
      // Another session ends first: it adds 10 condensed outputs between our read and our write.
      conflicts.lifetime -= 1
      const theirs = values.get(key)?.value as { condensedCalls?: number } | undefined
      values.set(key, { value: { ...theirs, condensedCalls: (theirs?.condensedCalls ?? 0) + 10 }, version: (values.get(key)?.version ?? 0) + 1 })
    }
    const version = values.get(key)?.version ?? 0
    if (ifVersion !== undefined && ifVersion !== version) return { value: { isSet: false, version } } as never
    values.set(key, { value, version: version + 1 })
    writes.push(key)
    return { value: ifVersion === undefined ? undefined : { isSet: true, version: version + 1 } } as never
  })
  return {
    get: (key: string) => values.get(key)?.value,
    set: (key: string, value: unknown) => values.set(key, { value, version: (values.get(key)?.version ?? 0) + 1 }),
    writes,
    reads,
  }
}

type WorldOptions = {
  store?: Record<string, unknown>
  lifetimeConflicts?: number
  hasScratchpad?: boolean
  isInfoBroken?: boolean
  isLogBroken?: boolean
  /** Claude Code's session figures; by default a session not measured yet. */
  usage?: (args: { breakdown?: string }) => unknown
}

/** The world beneath the plugin, recording what it writes and removes. */
function world(on: On, options: WorldOptions = {}) {
  const store = versionedStore(on, options.store, { lifetime: options.lifetimeConflicts ?? 0 })
  const usage = options.usage ?? (() => ({ startedAt: 0, context: { window: 200000 }, rateLimits: [] }))
  on('session.usage', (_, e) => ({ value: usage(e as { breakdown?: string }) }) as never)
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push(JSON.stringify(e))
    if (options.isLogBroken) throw new Error('transcript gone')
    return { value: undefined } as never
  })
  on('session.info', () => {
    if (options.isInfoBroken) throw new Error('host gone')
    const scratchpadDir = options.hasScratchpad === false ? undefined : SCRATCH
    return { value: { transcriptPath: '', scratchpadDir } } as never
  })
  on('session.id', () => ({ value: 'session-1' }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: 'session-1' }))
  const written = new Map<string, string>()
  on('fs.write', (_, e) => {
    const { path, text } = e as unknown as { path: string; text: string }
    written.set(path, text)
    return { value: undefined } as never
  })
  return { written, store, logs }
}

/** Serves one file's bytes to `$.fs.read`, refusing a read without a length past 4 MiB as the engine does. */
function serveFile(on: On, bytes: Uint8Array, statSize?: number) {
  const reads: Array<{ offset?: number; length?: number }> = []
  on('fs.read', (_, e) => {
    const { offset = 0, length, as } = e as unknown as { offset?: number; length?: number; as?: string }
    reads.push({ offset, length })
    if (length === undefined && bytes.length > READ_CHUNK_BYTES) throw new Error('over 4 MiB')
    const range = bytes.slice(offset, offset + (length ?? bytes.length))
    if (as === 'bytes') {
      let binary = ''
      for (const byte of range) binary += String.fromCharCode(byte)
      return { value: { base64: btoa(binary) } } as never
    }
    return { value: new TextDecoder().decode(range) } as never
  })
  on('fs.stat', () => ({ value: { kind: 'file', size: statSize ?? bytes.length, mtimeMs: 0, isLink: false } }) as never)
  return reads
}


describe('exit status', () => {
  test('a saved output without its size has its status read from a bounded tail', async ($, on) => {
    world(on)
    const whole = new TextEncoder().encode(`${testOutput(4000, [3900])}${exitLine(1)}`)
    const reads = serveFile(on, whole)
    on('tool.run', { tool: 'Bash' }, () => ({
      result: { stdout: 'preview', stderr: '', interrupted: false, persistedOutputPath: '/saved/out.txt' },
    }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(ran.deny ?? ran.text ?? '').toContain('Exit code 1')
    expect(ran.deny ?? ran.text ?? '').toContain('renders 3900')
    expect(reads.every(read => read.length !== undefined)).toBe(true)
  })

  test('a tally that cannot be kept, reported to a transcript that is gone, does not fail the hook', async ($, on) => {
    world(on, { isLogBroken: true })
    on('state.set', () => {
      throw new Error('state gone')
    })
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: `${testOutput(3000)}${exitLine(0)}`, stderr: '', interrupted: false } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(stdoutOf(ran)).toMatch(/\[lean-context: showed \d+ of \d+ lines/)
  })

  test('when the hook fails, a saved failure is still recovered from its tail', async ($, on) => {
    world(on)
    const whole = new TextEncoder().encode(`${testOutput(4000, [3900])}${exitLine(3)}`)
    serveFile(on, whole)
    // A result with no stderr makes the shaping hook throw; only the recovery path answers.
    on('tool.run', { tool: 'Bash' }, () => ({
      result: { stdout: 'preview', interrupted: false, persistedOutputPath: '/saved/out.txt' },
    }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(ran.deny !== undefined || ran.isError === true).toBe(true)
    // Recovery's own answer: the status read from the tail over Claude Code's preview, not the hook's condensed output.
    expect((ran.deny ?? ran.text ?? '').replace(/^Error: /, '')).toBe('Exit code 3\npreview')
  })

  test('when the hook fails on a pass, the status line is taken out', async ($, on) => {
    world(on, { isInfoBroken: true })
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: `${testOutput(300)}${exitLine(0)}`, stderr: '', interrupted: false } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(ran.deny).toBeUndefined()
    expect(stdoutOf(ran)).toContain('case 299 passes')
    expect(stdoutOf(ran)).not.toContain(STATUS_LINE_START)
  })

  test('recovery reads a saved file over 4 MiB with no size given from a bounded tail', async () => {
    const size = 5 * 1024 * 1024
    const tail = `${exitLine(3)}`
    const reads: Array<{ offset?: number; length?: number }> = []
    // Just the two calls recovery makes, refusing an unbounded read past 4 MiB as the engine does.
    const fs = {
      stat: async () => ({ kind: 'file', size, mtimeMs: 0, isLink: false }),
      read: async (_path: string, options: { offset?: number; length?: number } = {}) => {
        reads.push(options)
        const length = options.length ?? size - (options.offset ?? 0)
        if (length > READ_CHUNK_BYTES) throw new Error('over 4 MiB')
        const start = options.offset ?? 0
        return ' '.repeat(Math.max(0, size - tail.length - start)).slice(0, length) + tail.slice(Math.max(0, start - (size - tail.length)))
      },
    }
    const engine = { fs } as unknown as EngineInterface
    const ran = { result: { stdout: 'preview', stderr: '', interrupted: false, persistedOutputPath: '/saved/big.txt' } } as unknown as ToolCallResult<'Bash'>
    const recovered = await recoverStatus(engine, ran)
    expect(recovered.deny ?? '').toContain('Exit code 3')
    expect(reads.every(read => read.length !== undefined && read.length <= MARKER_TAIL_BYTES)).toBe(true)
  })

  test('a marked run with no status line stays "unknown" when the hook throws', async ($, on) => {
    world(on, { isInfoBroken: true })
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(300), stderr: '', interrupted: false } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(stdoutOf(ran)).toContain('exit status of this command is unknown')
  })
})

describe('large saved outputs', () => {
  test('a saved output past the read cap keeps its tail, where the failure is', { timeoutMs: 8000 }, async ($, on) => {
    world(on)
    const size = 40 * 1024 * 1024
    const tail = new TextEncoder().encode(`\nFAIL tail-test > breaks at the end${exitLine(1)}`)
    const tailStart = size - tail.length
    const PATTERN = 'ok\n'
    // Filler "ok\n" lines, encoded by phase so 40 MiB is never built byte by byte.
    const filler = (offset: number, length: number) => {
      const phase = offset % 3
      const rotated = PATTERN.slice(phase) + PATTERN.slice(0, phase)
      const rest = rotated.slice(0, length % 3)
      return btoa(rotated).repeat(Math.floor(length / 3)) + (rest === '' ? '' : btoa(rest))
    }
    const bytesAt = (offset: number, length: number) =>
      Uint8Array.from({ length }, (_, index) => {
        const at = offset + index
        return at >= tailStart ? (tail[at - tailStart] ?? 0) : PATTERN.charCodeAt(at % 3)
      })
    on('fs.read', (_, e) => {
      const { offset = 0, length = 0, as } = e as unknown as { offset?: number; length?: number; as?: string }
      const end = Math.min(size, offset + length)
      if (as !== 'bytes') return { value: new TextDecoder().decode(bytesAt(offset, end - offset)) } as never
      if (end <= tailStart) return { value: { base64: filler(offset, end - offset) } } as never
      // Split at a multiple of three bytes so the two base64 parts join cleanly.
      const plain = Math.floor((tailStart - offset) / 3) * 3
      let binary = ''
      for (const byte of bytesAt(offset + plain, end - offset - plain)) binary += String.fromCharCode(byte)
      return { value: { base64: filler(offset, plain) + btoa(binary) } } as never
    })
    on('tool.run', { tool: 'Bash' }, () => ({
      result: { stdout: 'preview', stderr: '', interrupted: false, persistedOutputPath: '/saved/huge.txt', persistedOutputSize: size },
    }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    const reason = ran.deny ?? ran.text ?? ''
    expect(reason).toContain('Exit code 1')
    expect(reason).toContain('FAIL tail-test > breaks at the end')
  })
})

describe('full logs', () => {
  test('nothing is written outside the session, and a failure is shown whole', async ($, on) => {
    const { written } = world(on, { hasScratchpad: false })
    const stdout = `${testOutput(400, [200])}${exitLine(1)}`
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout, stderr: '', interrupted: false } }) as never)
    const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })
    const reason = ran.deny ?? ran.text ?? ''
    expect(written.size).toBe(0)
    expect(reason).toContain('Exit code 1')
    expect(reason).toContain('case 0 passes')
    expect(reason).toContain('case 399 passes')
  })

  test('session start keeps the newest logs and removes only older logs of its own', async ($, on) => {
    world(on)
    const entry = (name: string, mtimeMs: number, extra: Record<string, unknown> = {}) =>
      ({ name, kind: 'file', size: 10, mtimeMs, isLink: false, ...extra })
    const logs = Array.from({ length: 205 }, (_, index) => entry(`bash-call${index}.log`, 1000 + index))
    const foreign = [entry('notes.md', 1), entry('bash-link.log', 2, { isLink: true, kind: 'other' })]
    on('fs.exists', () => ({ value: true }) as never)
    on('fs.list', () => ({ value: [...foreign, ...logs] }) as never)
    const removed: string[] = []
    on('fs.remove', (_, e) => {
      removed.push((e as unknown as { path: string }).path)
      return { value: undefined } as never
    })
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    expect(removed.sort()).toEqual([0, 1, 2, 3, 4].map(index => `${LOG_DIR}/bash-call${index}.log`).sort())
  })

  test('a missing log folder is not an error', async ($, on) => {
    world(on)
    on('fs.exists', () => ({ value: false }) as never)
    const listed: string[] = []
    on('fs.list', (_, e) => {
      listed.push(String((e as unknown as { path?: string }).path))
      return { value: [] } as never
    })
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    expect(listed).toEqual([])
  })

  test('pruning goes on past a log it could not remove', async ($, on) => {
    world(on)
    const logs = Array.from({ length: 203 }, (_, index) => ({ name: `bash-c${index}.log`, kind: 'file', size: 1, mtimeMs: 1000 + index, isLink: false }))
    on('fs.exists', () => ({ value: true }) as never)
    on('fs.list', () => ({ value: logs }) as never)
    const removed: string[] = []
    on('fs.remove', (_, e) => {
      const { path } = e as unknown as { path: string }
      if (path.endsWith('bash-c2.log')) throw new Error('ENOENT')
      removed.push(path)
      return { value: undefined } as never
    })
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    expect(removed.sort()).toEqual([`${LOG_DIR}/bash-c0.log`, `${LOG_DIR}/bash-c1.log`])
  })
})

describe('switch', () => {
  test('/lean off takes effect at once, and another session\'s switch is seen from the next prompt', async ($, on) => {
    const { store } = world(on)
    const stdout = testOutput(400)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout, stderr: '', interrupted: false } }) as never)
    on('prompt.submit', (_, e) => ({ ...(e as object), isSubmitted: true }) as never)
    await $.command.run({ command: 'lean', args: 'off' } as never)
    expect(stdoutOf(await $.tool.call({ tool: 'Bash', command: 'cat big.log | wc -l && npm test' }))).toBe(stdout)
    store.set(STORE_ENABLED, true)
    await $.prompt.submit({ text: 'go on' } as never).catch(() => undefined)
    const shown = stdoutOf(await $.tool.call({ tool: 'Bash', command: 'npm run lint' }))
    expect(shown).not.toBe(stdout)
  })

  test('the switch is read from the store once, not once per hook', async ($, on) => {
    const { store } = world(on)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(400), stderr: '', interrupted: false } }) as never)
    for (let call = 0; call < 5; call++) await $.tool.call({ tool: 'Bash', command: `npm test -- --shard ${call}` })
    expect(store.reads.filter(key => key === STORE_ENABLED).length).toBe(1)
  })
})

describe('tallies', () => {
  test('session end adds the session tally to the lifetime one, and skips the write when there is none', async ($, on) => {
    const { store, logs } = world(on, { store: { [STORE_LIFETIME]: { condensedCalls: 5, charsBefore: 1000, charsAfter: 100, routedAgents: 1, stuckNudges: 0 } } })
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(400), stderr: '', interrupted: false } }) as never)
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    await $.session.end({ reason: 'other' } as never)
    expect(logs).toEqual([])
    expect((store.get(STORE_LIFETIME) as { condensedCalls: number }).condensedCalls).toBe(6)
    const writesBefore = store.writes.length
    await $.session.end({ reason: 'other' } as never)
    expect(store.writes.length).toBe(writesBefore)
  })

  test('the lifetime merge retries when another session wrote in between, and loses neither tally', async ($, on) => {
    const { store } = world(on, { lifetimeConflicts: 1, store: { [STORE_LIFETIME]: { condensedCalls: 5, charsBefore: 0, charsAfter: 0, routedAgents: 0, stuckNudges: 0 } } })
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(400), stderr: '', interrupted: false } }) as never)
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    await $.session.end({ reason: 'other' } as never)
    expect((store.get(STORE_LIFETIME) as { condensedCalls: number }).condensedCalls).toBe(16)
  })

  test('a corrupt stored tally counts as zero rather than breaking the report', async ($, on) => {
    world(on, { store: { [STORE_LIFETIME]: { condensedCalls: 'many', charsBefore: -3 } } })
    const report = await $.command.run({ command: 'lean', args: '' } as never)
    expect(String((report as { text?: string }).text)).toContain('All sessions: 0 outputs condensed')
  })

  test('the session tally a reload left in state comes back at session start', async ($, on) => {
    world(on)
    const ledger = { condensedCalls: 4, charsBefore: 4000, charsAfter: 400, routedAgents: 2, stuckNudges: 1 }
    on('state.get', () => ({ value: { value: ledger, version: 1 } }) as never)
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    const report = await $.command.run({ command: 'lean', args: '' } as never)
    expect(String((report as { text?: string }).text)).toContain('This session: 4 outputs condensed')
  })

  test('a tally a reload left in state is kept even when a tool finishes before session start', async ($, on) => {
    world(on)
    const ledger = { condensedCalls: 4, charsBefore: 4000, charsAfter: 400, routedAgents: 0, stuckNudges: 0 }
    on('state.get', () => ({ value: { value: ledger, version: 1 } }) as never)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(400), stderr: '', interrupted: false } }) as never)
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).toContain('This session: 5 outputs condensed')
  })

  test('two tools finishing together right after a reload neither lose nor double the restored tally', async ($, on) => {
    world(on)
    let stored: unknown = { condensedCalls: 4, charsBefore: 4000, charsAfter: 400, routedAgents: 0, stuckNudges: 0 }
    let release = () => {}
    const sawWrite = new Promise<void>(resolve => { release = resolve })
    on('state.get', async () => {
      // Answers only after a write lands, or after a short wait when none comes, so a change that does not wait for the restore would overwrite it.
      await Promise.race([sawWrite, new Promise(resolve => setTimeout(resolve, 100))])
      return { value: { value: stored, version: 1 } } as never
    })
    on('state.set', (_, e) => {
      stored = (e as unknown as { value: unknown }).value
      release()
      return { value: { isSet: true, version: 2 } } as never
    })
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(400), stderr: '', interrupted: false } }) as never)
    await Promise.all([
      $.tool.call({ tool: 'Bash', command: 'npm test -- a' }),
      $.tool.call({ tool: 'Bash', command: 'npm test -- b' }),
    ])
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).toContain('This session: 6 outputs condensed')
  })

  test('a marked failure is counted against the cut Claude Code would have shown, not its preview', async ($, on) => {
    world(on)
    const whole = new TextEncoder().encode(`${testOutput(4000, [3900])}${exitLine(1)}`)
    serveFile(on, whole)
    on('tool.run', { tool: 'Bash' }, () => ({
      result: { stdout: 'preview', stderr: '', interrupted: false, persistedOutputPath: '/saved/out.txt', persistedOutputSize: whole.length },
    }) as never)
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).toMatch(/This session: 1 outputs condensed, [\d.k]+ tokens saved, 0 agents routed/)
  })

  test('/lean reports output kept past the preview beside the saving, never as tokens added or a share', async ($, on) => {
    world(on, { store: { [STORE_LIFETIME]: { condensedCalls: 3, charsBefore: 9000, charsAfter: 5000, charsExtra: 2000, routedAgents: 0, stuckNudges: 0 } } })
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).toContain("All sessions: 3 outputs condensed, 1.5k tokens saved, 500 tokens kept past Claude Code's preview, 0 agents routed")
    expect(report).not.toMatch(/added|%/)
  })

  test('a damaged tally claiming more extra than was shown is bounded by what was cut', async ($, on) => {
    world(on, { store: { [STORE_LIFETIME]: { condensedCalls: 1, charsBefore: 4000, charsAfter: 4000, charsExtra: 1e9, routedAgents: 0, stuckNudges: 0 } } })
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).toContain("All sessions: 1 outputs condensed, 1.0k tokens saved, 1.0k tokens kept past Claude Code's preview")
  })

  test('a tally stored before 1.1 that showed more than it cut reads as kept past the preview, not as a saving', async ($, on) => {
    world(on, { store: { [STORE_LIFETIME]: { condensedCalls: 3, charsBefore: 1000, charsAfter: 3000, routedAgents: 0, stuckNudges: 0 } } })
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).toContain("All sessions: 3 outputs condensed, 0 tokens saved, 500 tokens kept past Claude Code's preview, 0 agents routed")
  })

  test('a loop nudge due after the hook was aborted is not counted', async () => {
    const statuses: unknown[] = []
    const engine = {
      ui: { status: (text: unknown) => { statuses.push(text) }, log: () => undefined },
      state: { get: async () => ({ value: undefined, version: 0 }), set: async () => ({ isSet: true, version: 1 }) },
    } as unknown as EngineInterface
    const aborted = { aborted: true } as AbortSignal
    const before = session.ledger.stuckNudges
    let nudge: string | undefined
    for (let attempt = 0; attempt < 3; attempt++) nudge = await track(engine, 'abort-loop', 'make', 'Error: boom', aborted)
    expect(nudge).toBeDefined()
    expect(session.ledger.stuckNudges).toBe(before)
  })
})

describe('/lean report', () => {
  test('the report says when the prompt hooks never ran though tools did', async ($, on) => {
    world(on)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: 'x', stderr: '', interrupted: false } }) as never)
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).toContain('not reached this session')
  })

  test('the report says the guidance applied once the system prompt was composed', async ($, on) => {
    world(on)
    on('prompt.compose', () => ({ sections: [] }) as never)
    await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).toContain('Prompt guidance: applied')
  })

  test('when switched off, /lean does not claim the guidance applied', async ($, on) => {
    world(on, { store: { [STORE_ENABLED]: false } })
    on('prompt.compose', () => ({ sections: [] }) as never)
    await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
    const report = String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(report).not.toContain('applied')
  })

  test('command replies do not repeat the plugin name the host already shows', async ($, on) => {
    world(on)
    for (const args of ['reset', 'off', 'on']) {
      const reply = String(((await $.command.run({ command: 'lean', args } as never)) as { text?: string }).text)
      expect(reply.startsWith(PLUGIN_NAME)).toBe(false)
    }
  })
})

describe('Read outline bounds', () => {
  test('a small source file and a non-source file are read as asked', async ($, on) => {
    world(on)
    const sizes: Record<string, number> = { '/small.ts': 2_000, '/big.log': 900_000 }
    on('fs.stat', (_, e) => {
      const { path } = e as unknown as { path: string }
      return { value: { kind: 'file', size: sizes[path] ?? 0, mtimeMs: 0, isLink: false } } as never
    })
    const reads: Array<Record<string, unknown>> = []
    on('tool.run', { tool: 'Read' }, (_, e) => {
      reads.push(e as unknown as Record<string, unknown>)
      return { result: { type: 'text', file: { filePath: '/x', content: 'x', numLines: 1, startLine: 1, totalLines: 1 } } } as never
    })
    await $.tool.call({ tool: 'Read', file_path: '/small.ts' })
    await $.tool.call({ tool: 'Read', file_path: '/big.log' })
    expect(reads.map(read => read.limit)).toEqual([undefined, undefined])
  })
})

// Claude Code compacts at its own threshold, well below a 1M window: fill is measured against it.
const COMPACT_AT = 200000
const WINDOW = 1000000

/**
 * Claude Code's figures as `$.session.usage` gives them, with the fill (percent
 * of the way to compaction) the test sets; the engine's own percent, of the 1M
 * window, stays small.
 */
function contextFill(threshold: number | 'off' = COMPACT_AT) {
  let tokens = 0
  const breakdown = threshold === 'off'
    ? { rawMaxTokens: 400000, isAutoCompactEnabled: false }
    : { autoCompactThreshold: threshold, rawMaxTokens: 400000, isAutoCompactEnabled: true }
  return {
    usage: () => ({ startedAt: 0, context: { tokens, window: WINDOW, percent: Math.round((100 * tokens) / WINDOW), breakdown }, rateLimits: [] }),
    set: (percent: number) => { tokens = (percent * COMPACT_AT) / 100 },
  }
}

const passingBash = (on: On) =>
  on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }) as never)

describe('context guard', () => {
  test('the fill is read at each main-loop call; the note rides once, never on a subagent result', async ($, on) => {
    const fill = contextFill()
    world(on, { usage: fill.usage })
    passingBash(on)
    fill.set(10)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
    fill.set(73)
    const subagent = await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-1' } as never)
    expect(subagent.context ?? []).toEqual([])
    const first = await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect((first.context ?? []).join('\n')).toContain('73% of the way to auto-compaction')
    fill.set(78)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
  })

  test('a Read result carries the second note', async ($, on) => {
    const fill = contextFill()
    world(on, { usage: fill.usage })
    on('fs.stat', () => ({ value: { kind: 'file', size: 10 } }) as never)
    on('tool.run', { tool: 'Read' }, () =>
      ({ result: { type: 'text', file: { filePath: '/a.ts', content: 'x', numLines: 1, startLine: 1, totalLines: 1 } } }) as never)
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    fill.set(88)
    const read = await $.tool.call({ tool: 'Read', file_path: '/a.ts' })
    expect((read.context ?? []).join('\n')).toContain('will run soon')
  })

  test('a compaction re-arms both notes; the switch does not repeat one', async ($, on) => {
    const fill = contextFill()
    world(on, { usage: fill.usage })
    on('session.compact', () => ({ messages: [{ role: 'user', text: 'summary', toolUses: [] }] }) as never)
    passingBash(on)
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    fill.set(74)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context?.length).toBe(1)
    await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never).catch(() => undefined)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context?.length).toBe(1)
    await $.command.run({ command: 'lean', args: 'off' } as never)
    fill.set(86)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
    await $.command.run({ command: 'lean', args: 'on' } as never)
    const back = await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect((back.context ?? []).join('\n')).toContain('86% of the way')
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
  })

  test('a failed result carries the note too, and only once', async ($, on) => {
    const fill = contextFill()
    world(on, { usage: fill.usage })
    let isDenied = true
    on('tool.run', { tool: 'Bash' }, () =>
      (isDenied ? { deny: 'not allowed' } : { result: { stdout: 'ok', stderr: '', interrupted: false } }) as never)
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    fill.set(75)
    const failed = await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(failed.isError).toBe(true)
    expect((failed.context ?? []).join('\n')).toContain('75% of the way to auto-compaction')
    isDenied = false
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
  })

  test('a threshold that could not be read is tried again at the next call', async ($, on) => {
    const fill = contextFill()
    let isBreakdownBroken = true
    world(on, {
      usage: args => {
        if (args.breakdown !== undefined && isBreakdownBroken) throw new Error('breakdown unavailable')
        return fill.usage()
      },
    })
    passingBash(on)
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    fill.set(73)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
    isBreakdownBroken = false
    const next = await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect((next.context ?? []).join('\n')).toContain('73% of the way')
  })

  test('a new window re-reads the threshold, and a failure to read the fill is logged once', async ($, on) => {
    let window = WINDOW
    let threshold = COMPACT_AT
    let isUsageBroken = false
    const breakdownReads: number[] = []
    const { logs } = world(on, {
      usage: args => {
        if (isUsageBroken) throw new Error('usage unavailable')
        if (args.breakdown !== undefined) breakdownReads.push(window)
        const breakdown = { autoCompactThreshold: threshold, rawMaxTokens: 400000, isAutoCompactEnabled: true }
        return { startedAt: 0, context: { tokens: 150000, window, percent: 15, breakdown }, rateLimits: [] }
      },
    })
    passingBash(on)
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    threshold = 1000000
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(breakdownReads).toEqual([WINDOW])
    window = 200000
    threshold = 160000
    const switched = await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(breakdownReads).toEqual([WINDOW, 200000])
    expect((switched.context ?? []).join('\n')).toContain('94% of the way')
    isUsageBroken = true
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(logs.filter(line => line.includes('not watched for now')).length).toBe(1)
  })

  test('with auto-compaction off, no note is raised', async ($, on) => {
    const fill = contextFill('off')
    world(on, { usage: fill.usage })
    passingBash(on)
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    fill.set(90)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
  })

  test('off, the context is not watched', async ($, on) => {
    const fill = contextFill()
    world(on, { store: { [STORE_ENABLED]: false }, usage: fill.usage })
    passingBash(on)
    await $.session.start({ cwd: '/work', surface: null, source: 'startup' } as never)
    fill.set(90)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
  })

  test('/lean shows the session figures, and a host without them still gets the report', async ($, on) => {
    let isUsageBroken = false
    world(on, {
      usage: () => {
        if (isUsageBroken) throw new Error('no usage here')
        return { startedAt: 0, context: { tokens: 90000, window: WINDOW, percent: 9, breakdown: { autoCompactThreshold: COMPACT_AT, rawMaxTokens: 400000, isAutoCompactEnabled: true } }, rateLimits: [], cost: { usd: 2 } }
      },
    })
    const report = async () => String(((await $.command.run({ command: 'lean', args: '' } as never)) as { text?: string }).text)
    expect(await report()).toContain('Context: 90.0k tokens, 45% of the way to auto-compaction at 200k (1M window)')
    isUsageBroken = true
    const fallback = await report()
    expect(fallback).toContain('This session:')
    expect(fallback).not.toContain('Context:')
  })
})

describe('status line and turn summary', () => {
  const STATUS_LINE = { plugin: PLUGIN_NAME, surface: 'terminal', component: 'StatusLine' } as const
  const TURN_END = { reason: 'answer', answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1' }
  const props = (text: string | null, maxRows = 5) => ({ text, isManaged: false, isWorking: false, maxRows, columns: 120 })

  test('the line says the plugin is on, then shows the saving once an output is trimmed', async ($, on) => {
    world(on)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(400), stderr: '', interrupted: false } }) as never)
    const ui = await $.ui.mount({ ...STATUS_LINE, props: props(null) } as never)
    expect((await ui.find({ text: /nothing to trim yet/ }))?.text).toContain('lean-context ✓ on')
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect((await ui.find({ text: /tokens saved/ }))?.text).toMatch(/^lean-context ✓ ~[\d.]+k? tokens saved · 1 output trimmed$/)
    await ui.unmount()
  })

  test("beside the person's own status command a row is added; a full line is left to that command", async ($, on) => {
    world(on)
    const ui = await $.ui.mount({ ...STATUS_LINE, props: props('main · 3 files changed') } as never)
    expect(await ui.find({ text: /lean-context/ })).toBeDefined()
    await ui.unmount()
    const full = await $.ui.mount({ ...STATUS_LINE, props: props('one\ntwo', 2) } as never)
    expect(await full.find({ text: /lean-context/ })).toBeUndefined()
    await full.unmount()
  })

  test('a main turn that saved 5k tokens or more ends with one dim line; a subagent turn never', async ($, on) => {
    const { logs } = world(on)
    on('turn.complete', () => ({ text: 'done' }) as never)
    on('tool.run', { tool: 'Bash' }, () => ({ result: { stdout: testOutput(3000), stderr: '', interrupted: false } }) as never)
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    await $.turn.complete({ ...TURN_END, agentId: 'agent-1' } as never)
    expect(logs.filter(line => line.includes('this turn'))).toEqual([])
    await $.turn.complete(TURN_END as never)
    expect(logs.filter(line => line.includes('this turn')).length).toBe(1)
    await $.turn.complete(TURN_END as never)
    expect(logs.filter(line => line.includes('this turn')).length).toBe(1)
  })
})
