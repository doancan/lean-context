import { describe, expect, test } from 'claude-code/testing'

import { modelReminder, routeAgent } from '../hooks/agent-router'
import { coldAgentNote, coldWakeCost } from '../hooks/cold-agent'
import { asWritten, secondsBeforeCold, withinCache } from '../hooks/cache-deadline'
import { BACKGROUND_WAIT_SECONDS, gaveUpOn, parsePoll, stillRunningNote, waitingPoll } from '../hooks/background-wait'
import { condensePolicy, hidesStatus, isRoutineRun } from '../hooks/command-policy'
import { classify, collapseRepeats, condense, MAX_CONDENSED_CHARS, normalizeLines } from '../hooks/condense'
import { compactAgentListing, compactSkillListing, compactSuperpowers, SUPERPOWERS_PRIMER } from '../hooks/context-diet'
import { advanceContextGuard, compactionFill, NO_CONTEXT_WARNING } from '../hooks/context-guard'
import { canMarkExit, changesDirectory, endsCleanly, isBackgroundMarked, readExitMarker, withBackgroundExitMarker, withExitMarker, withoutExitMarker } from '../hooks/exit-marker'
import { isOutlineable, outline } from '../hooks/read-outline'
import { EMPTY_LEDGER, ledgerFrom, statusLine, turnSummary } from '../hooks/ledger'
import { checkRepeat } from '../hooks/repeat-guard'
import { formatUsage } from '../hooks/usage-report'
import { EMPTY_TRACKER, failureSignature, recordAttempt } from '../hooks/stuck'
import { ERROR_TEXT_CHARS } from '../hooks/config'
import { exitLine, jestFailures } from './helpers'

// What the exit code and a loop note may add to a failure sent whole.
const ROOM_FOR_NOTES = 500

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

  test('failures of one shape all keep their title, place and difference while they fit', () => {
    const raw = `${filler(150).join('\n')}\n${jestFailures(12)}`
    const { text, isCondensed } = condense(raw)
    expect(isCondensed).toBe(true)
    for (let failure = 1; failure <= 12; failure++) {
      expect(text).toContain(`computes total for order ${failure}\n`)
      expect(text).toContain(`total-${failure}.test.ts`)
      expect(text).toContain(`"total": ${1000 + failure},`)
      expect(text).toContain(`"total": ${900 + failure},`)
    }
  })

  test('failures past the budget keep their titles first, and the text stays under the cut of an error', () => {
    const raw = `${filler(150).join('\n')}\n${jestFailures(60)}`
    const { text } = condense(raw)
    const titles = text.match(/● cart › /g) ?? []
    expect(titles.length).toBe(60)
    expect(text).toContain(`"total": ${1000 + 1},`)
    expect(text.length).toBeLessThanOrEqual(MAX_CONDENSED_CHARS)
  })

  test('captured console output does not take the failures\' room', () => {
    const log = Array.from({ length: 100 }, (_, i) => `  ● Console\n\n${`    console.log ${'z'.repeat(i % 9)} rendered\n`.repeat(8)}`).join('\n')
    const { text } = condense(`${log}\n${jestFailures(8)}\n${filler(60).join('\n')}`)
    const totals = Array.from({ length: 8 }, (_, i) => `"total": ${901 + i},`)
    expect(totals.filter(total => !text.includes(total))).toEqual([])
  })

  test('an output that quotes many cut lines keeps only a few', () => {
    const quoting = Array.from({ length: 200 }, (_, i) => `log line ${i}\n... [${i} characters truncated] ...`).join('\n')
    const middle = `${filler(100).join('\n')}\n${quoting}\n${filler(100).join('\n')}`
    expect(condense(middle).text.match(/characters truncated/g)?.length).toBe(3)
  })

  test('a failure Claude Code would cut is condensed however little that saves', () => {
    for (let failures = 24; failures <= 40; failures++) {
      const raw = jestFailures(failures)
      if (raw.length <= ERROR_TEXT_CHARS - ROOM_FOR_NOTES) continue
      const { text, isCondensed } = condense(raw)
      expect(isCondensed).toBe(true)
      expect(text.length).toBeLessThanOrEqual(MAX_CONDENSED_CHARS)
    }
  })

  test('each runner\'s own title line is kept when failures outgrow the room', () => {
    const titles: ((i: number) => string)[] = [
      i => `thread 'suite::case_${i}' (5478${i}) panicked at src/lib.rs:${i}:9:`,
      i => `./main.go:${i}:5: undefined: symbol${i}`,
      i => `/app/CartTests.swift:${i}: error: -[CartTests test${i}] : XCTAssertEqual failed`,
      i => `src/a.c:${i}:3: fatal error: 'part${i}.h' file not found`,
    ]
    for (const title of titles) {
      const raw = Array.from({ length: 60 }, (_, i) => `${title(i + 100)}\n${`  detail ${'y'.repeat(60)}\n`.repeat(4)}`).join('\n')
      const { text } = condense(raw)
      expect(Array.from({ length: 60 }, (_, i) => title(i + 100)).filter(line => !text.includes(line))).toEqual([])
    }
  })

  test('a compiler error past the budget keeps the place given right under its title', () => {
    const errors = Array.from({ length: 60 }, (_, i) =>
      [`error[E0308]: mismatched types in call ${i}`, `   --> src/part_${i}.rs:${i + 10}:9`, '    |', `${i + 10} |     let total: u32 = "${'x'.repeat(200)}";`, '    |                ---   ^^^^ expected `u32`, found `&str`', ''].join('\n'))
    const { text } = condense([...filler(100), ...errors].join('\n'))
    expect(text.match(/^error\[E0308\]/gm)?.length).toBe(60)
    expect(text.match(/--> src\/part_\d+\.rs:\d+:9/g)?.length).toBe(60)
    expect(text.length).toBeLessThanOrEqual(MAX_CONDENSED_CHARS)
  })

  test('long lines at the head, the tail and in errors never pass the limit', () => {
    const wide = Array.from({ length: 300 }, (_, i) => `error ${String.fromCharCode(97 + (i % 26)).repeat(700)}`).join('\n')
    expect(condense(wide).text.length).toBeLessThanOrEqual(MAX_CONDENSED_CHARS)
    const wideWarnings = Array.from({ length: 300 }, (_, i) => `warning ${'v'.repeat(i % 7)} ${'w'.repeat(700)}`).join('\n')
    expect(condense(wideWarnings).text.length).toBeLessThanOrEqual(MAX_CONDENSED_CHARS)
  })

  test("Claude Code's own line about a cut is always kept", () => {
    const cut = `${filler(200).join('\n')}\n\n... [20012 characters truncated] ...\n\n${filler(200).join('\n')}`
    expect(condense(cut).text).toContain('... [20012 characters truncated] ...')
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

describe('a status the command reports itself', () => {
  test('is told from one the shell reports', () => {
    expect(['npm test; echo "exit=$?"', 'make test\necho EXIT=$?', 'npm test || true', 'npm test; echo "s=${?}"', 'npm test; echo done'].filter(command => !hidesStatus(command))).toEqual([])
    expect(['npm test', 'npm test && echo done', 'echo "$?"; npm test', 'npm ci && npm test', 'npm test; exit $?', 'npm test && echo done;', 'echo done'].filter(hidesStatus)).toEqual([])
  })
})

describe('routine runs', () => {
  test('a known test, build, lint or install task is routine', () => {
    const routine = [
      'cargo test --workspace', 'cargo +nightly clippy', 'npm test', 'npm run test:unit', 'npm ci', 'npx tsc --noEmit', 'bunx vitest run',
      'python3 -m pytest -q', 'uv run pytest', 'bundle exec rspec', 'go vet ./...', 'docker compose build', 'terraform init', 'make', 'make check',
      'pnpm --filter web test', 'export CI=1; mkdir -p out && npm test', 'git pull && npm ci',
      './scripts/check.sh', 'cd web && CI=1 npx vitest run', 'timeout 60 swift build; echo "exit=$?"', 'npm test 2>&1', 'pytest -n 4', 'make build &> /dev/null',
    ]
    expect(routine.filter(command => !isRoutineRun(command))).toEqual([])
  })

  test('a runner that prints data, or shares its line with a content read, is not', () => {
    const data = [
      'python3 report.py', 'node -e "print()"', 'cargo tree', 'cargo run', 'cargo metadata', 'npm ls --all', 'npm run report', 'terraform plan',
      'docker compose logs api', 'docker exec db psql', 'go doc fmt', './scripts/report.sh', 'make report',
      'git diff && cargo test', 'sed -n 1,80p a.ts; npm test', 'cargo test; python3 report.py', 'python3 report.py; cargo test', 'git status', 'cargo run test',
      'git status && npm test', './report && npm test', 'cargo build && ./target/debug/report', 'env && npm test',
      'for f in *.md; do cat $f; done; npm test', 'echo "$(cat big.txt)"; npm test',
      'pytest --collect-only', 'jest --listTests', 'cargo test -- --list', 'eslint -f json src', 'xcodebuild -showBuildSettings',
      'cargo build --message-format=json', 'npx tsc --showConfig', 'ruff check --diff', 'ruff format --diff .', 'ruff rule F401', 'pytest --fixtures',
      'make -n build', 'ninja -t targets', 'go test -bench=. ./...', 'npm test & python3 report.py', 'docker compose exec test cat /etc/hosts',
    ]
    expect(data.filter(command => isRoutineRun(command))).toEqual([])
  })
})

describe('agent router', () => {
  test('the report contract tells a subagent which model its own agents need', () => {
    const { prompt } = routeAgent({ prompt: 'p', description: 'Implement parser' })
    expect(prompt).toContain('sonnet for well-specified implementation')
    expect(prompt).toContain('Do not end your turn while a command whose result you need is still running')
  })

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

  test('fewer failing tests are progress, not the same failure', () => {
    const summaries: ((count: number) => string)[] = [
      n => `FAIL src/a.test.ts\nTests:       ${n} failed, 10 passed, ${n + 10} total\nTime: ${n} s`,
      n => `test result: FAILED. 3 passed; ${n} failed; 0 ignored`,
      n => `FAILED tests/a.py::test_b\n=== ${n} failed, 10 passed in 1.${n}s ===`,
      n => `a.py:3: error: bad\nFound ${n} errors in 2 files`,
      n => `error: 'x' is wrong\n ${n} fail\n 12 pass`,
      n => `FAIL src/a.test.ts\n Test Files  1 failed (1)\n      Tests  ${n} failed | 3 passed (20)`,
      n => `Tests:       1 skipped, ${n} failed, 20 total`,
      n => `  12 passing (3s)\n  ${n} failing\n\n  1) cart fails`,
      n => `Failure/Error: x\n40 examples, ${n} failures`,
      n => `40 tests completed, ${n} failed`,
      n => `ERROR tests/a.py\n=== 2 passed, ${n} errors in 0.5s ===`,
      n => `There were failures:\nTests: 40, Assertions: 90, Failures: ${n}.`,
      n => `error: could not compile \`app\` due to ${n} previous errors`,
      n => `ERROR: test_a\nFAILED (failures=${n}, errors=1)`,
      n => `Executed 40 tests, with ${n} failures (0 unexpected) in 0.5 seconds`,
      n => `a.js\n  1:1  error  bad\n✖ ${n + 2} problems (${n} errors, 2 warnings)`,
    ]
    for (const summary of summaries) {
      expect(failureSignature(summary(17))).not.toBe(failureSignature(summary(9)))
      expect(failureSignature(summary(9))).toBe(failureSignature(summary(9)))
    }
  })

  test('a number that only counts tries does not hide a loop', () => {
    const tries: ((n: number) => string)[] = [
      n => `Error: attempt ${n} failed`, n => `2026-01-01 12:00:0${n} ERROR db failed`, n => `12:00:0${n} failed to connect`,
      n => `pid=12${n} failed`, n => `worker:12${n} error`, n => `410${n} ERROR db`,
    ]
    for (const line of tries) expect(failureSignature(line(3))).toBe(failureSignature(line(4)))
  })

  test('one very long line of digits is compared quickly', () => {
    const started = performance.now()
    failureSignature(`error ${'7'.repeat(100_000)}`)
    expect(performance.now() - started).toBeLessThan(500)
  })

  test('waiting for something is not a loop', () => {
    let tracker = EMPTY_TRACKER
    for (let i = 0; i < 6; i++) {
      const verdict = recordAttempt(tracker, { action: 'sleep 60; grep -q done build.log', failure: 'failed' })
      tracker = verdict.tracker
      expect(verdict.nudge).toBeUndefined()
    }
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

describe('commands the marker would change', () => {
  test('one that replaces the shell, sets an exit trap or exits itself is not marked', () => {
    const unsafe = ['exec npm test', 'exec > out.log; npm test', "trap 'rm -f x' EXIT; npm test", 'npm test; exit 0', 'npm test || exit 2', 'if npm test; then exit 0; fi']
    expect(unsafe.filter(command => canMarkExit(command, false))).toEqual([])
    const safe = ['bundle exec rspec', 'docker compose exec web npm test', 'npm run exit-check', 'echo "exec"; npm test']
    expect(safe.filter(command => !canMarkExit(command, false))).toEqual([])
  })

  test('an open heredoc takes no line after it, a closed one does', () => {
    expect(endsCleanly('cat > a.txt <<EOF\nnpm test')).toBe(false)
    expect(endsCleanly("python3 - <<'PY'\nprint(1)\nPY")).toBe(true)
    expect(endsCleanly('cat <<-END\n\tx\n\tEND\nnpm test')).toBe(true)
    expect(['cat <<\\EOF\nnpm test', "cat <<'E-F'\nnpm test", 'cat <<"A B"\nnpm test'].some(endsCleanly)).toBe(false)
    expect(endsCleanly('grep x <<< "$text"')).toBe(true)
  })

  test('a directory change is seen wherever it starts a command', () => {
    const changing = [
      'cd web && npm test', 'pushd web; npm test', 'npm ci && cd web && npm test',
      'if cd web; then npm test; fi', '! cd web; npm test', 'time cd web', 'CI=1 cd web && npm test', 'builtin cd web && npm test',
    ]
    expect(changing.filter(command => !changesDirectory(command))).toEqual([])
    expect(['npm test', 'npm --prefix cd test', 'make -C web cd'].some(changesDirectory)).toBe(false)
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
    const { text: out } = outline(code, 'a.ts')
    expect(out).toContain('2  export function alpha() {}')
    expect(out).toContain('4  class Beta {')
    expect(out).toContain('6  pub fn delta() {}')
    expect(out).not.toContain('const y')
    expect(outline('# Title\ntext\n## Part', 'doc.md').text).toContain('3  ## Part')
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

describe('cache deadline', () => {
  const MINUTE = 60_000
  const agent = (cacheTtl: '5m' | '1h' | undefined, tokenCount = 200_000) => ({
    tokenCount,
    lastRequest: { at: 0, model: 'claude-opus-5-6', ...(cacheTtl === undefined ? {} : { cacheTtl }) },
  })

  test('counts from the start of the last request, short of the lifetime by a margin', () => {
    expect(secondsBeforeCold(agent('5m'), 0)).toBe(270)
    expect(secondsBeforeCold(agent('5m'), 3 * MINUTE)).toBe(90)
    expect(secondsBeforeCold(agent('1h'), 3 * MINUTE)).toBe(3390)
  })

  test('says nothing when the cache is already lost, its lifetime unknown, or the context small', () => {
    expect(secondsBeforeCold(agent('5m'), 5 * MINUTE)).toBeUndefined()
    expect(secondsBeforeCold(agent(undefined), 0)).toBeUndefined()
    expect(secondsBeforeCold(agent('5m', 40_000), 0)).toBeUndefined()
    expect(secondsBeforeCold(undefined, 0)).toBeUndefined()
  })

  test('a leading sleep past the deadline is cut to it and says so; the rest is kept as written', () => {
    const cut = withinCache('sleep 175; gh pr checks 12', 90)
    expect(cut).toContain('sleep 90;')
    expect(cut).toContain('90 of 175 s')
    expect(cut?.endsWith('; gh pr checks 12')).toBe(true)
    expect(withinCache('sleep 175 && tail x.log', 90)?.endsWith(' && tail x.log')).toBe(true)
    expect(withinCache('  sleep 178  ', 90)).toContain('sleep 90;')
    expect(withinCache('sleep 178\nls', 90)?.endsWith('\nls')).toBe(true)
  })

  test('only a check that reads may come early', () => {
    const checks = [
      "sleep 172; gh pr checks 2641 -R a/b 2>/dev/null | cut -f1,2 | grep -E 'pending|fail'",
      'sleep 175; cd /repo && tail -5 "build log.txt" 2>&1',
      "sleep 175; gh api repos/a/b/actions/runs/5 --jq '\"\\(.status) > \\(.conclusion)\"'",
    ]
    for (const command of checks) expect(withinCache(command, 90)).toBeDefined()
    const actions = [
      'sleep 175; npm test', 'sleep 175 && ./retry.sh', 'sleep 175; kill $PID', 'sleep 175; tail x.log; rm x.log',
      'sleep 175; cat a > b', 'sleep 175; gh api -X POST repos/a/b', 'sleep 175; gh api repos/a/b -f state=closed', 'sleep 175; echo "$(./deploy)"',
      'sleep 175; cat `./deploy`', 'sleep 175; grep x <(./deploy)', 'sleep 175; sed -i s/a/b/ x', 'sleep 175; gh pr merge 5',
      // Quotes and comments that hide a step.
      String.raw`sleep 175; echo \"; rm x; echo \"`, String.raw`sleep 175; echo "say \"hi"; rm "x"`, "sleep 175; tail x # don't rush\nkill 5 # don't",
      `sleep 175; echo "don't"; rm x; echo "don't"`,
      // Flags that make a reader write or run something.
      'sleep 175; gh api -XDELETE repos/a/b', 'sleep 175; gh api repos/a/b -fstate=closed', 'sleep 175; gh api "-X" DELETE repos/a/b',
      "sleep 175; sed -n 'w out' x", 'sleep 175; sort --output=x y', 'sleep 175; sort -uo x y', 'sleep 175; uniq a b', 'sleep 175; rg --pre ./run x', 'sleep 175; date -s 10:00',
    ]
    for (const command of actions) expect(withinCache(command, 90)).toBeUndefined()
  })

  test('a cut command is known by what the model wrote', () => {
    for (const command of ['sleep 175; tail -3 x.log', 'sleep 175', 'sleep 175 && date']) {
      expect(asWritten(withinCache(command, 90) ?? '')).toBe(command)
    }
    expect(asWritten('sleep 60; ls')).toBe('sleep 60; ls')
  })

  test('a sleep that fits, one inside a command, and one whose length is not a plain number stay', () => {
    for (const command of ['sleep 60; ls', 'npm test; sleep 175', 'sleep 175 | cat', 'sleep 175 & wait', 'sleep 3m', 'sleep $N', 'sleep 175 200', 'for i in 1 2; do sleep 175; done']) {
      expect(withinCache(command, 90)).toBeUndefined()
    }
  })
})

describe('cold wake', () => {
  const HOUR = 3_600_000
  const finished = { id: 'a1', tokenCount: 225_000, status: 'completed' as const, lastRequest: { at: 0, model: 'claude-opus-5-6', cacheTtl: '5m' as const } }

  test('a finished, large agent past its cache lifetime is a cold wake', () => {
    expect(coldWakeCost(finished, 6 * 60_000)).toContain('225k tokens')
    expect(coldWakeCost({ ...finished, status: 'idle' }, 6 * 60_000)).toBeDefined()
  })

  test('a warm, small, or working agent is not', () => {
    expect(coldWakeCost(finished, 4 * 60_000)).toBeUndefined()
    expect(coldWakeCost({ ...finished, tokenCount: 119_000 }, HOUR)).toBeUndefined()
    expect(coldWakeCost({ ...finished, status: 'running' }, HOUR)).toBeUndefined()
    expect(coldWakeCost({ ...finished, status: 'waiting' }, HOUR)).toBeUndefined()
    expect(coldWakeCost({ ...finished, lastRequest: { ...finished.lastRequest, cacheTtl: '1h' } }, HOUR / 2)).toBeUndefined()
    expect(coldWakeCost(undefined, HOUR)).toBeUndefined()
  })

  test('the report note names the lifetime the agent has', () => {
    expect(coldAgentNote(finished)).toContain('five minutes')
    expect(coldAgentNote({ ...finished, lastRequest: { ...finished.lastRequest, cacheTtl: '1h' } })).toContain('one hour')
  })
})

describe('model reminder on tasks named by their subject', () => {
  const ask = (description: string, prompt: string) => modelReminder({ description, prompt, model: 'opus' })

  test('implementation is read from the task when the description names only the subject', () => {
    expect(ask('Trash for work items, API (#2280)', 'Implement the endpoints. Tests first, then open the PR.')).toBeDefined()
    expect(ask('FILE and --wait over SSH', 'Implement it, tests first.')).toBeDefined()
    expect(ask('FILE and --wait over SSH', 'Read the module, please implement it and open a PR.')).toBeDefined()
    expect(ask('Board columns', 'Steps:\n- Implement the columns')).toBeDefined()
  })

  test('judgment work stays unremarked, whatever its task text says', () => {
    for (const description of ['Review PR #2719 (lost answer)', 'Find why Escape is lost', 'Root cause of WebKit flakes', 'Research v0.21 readiness', 'Visual/contrast panel re-check', 'Animated sign-in prototype']) {
      expect(ask(description, 'Red first, then implement the fix and open the PR.')).toBeUndefined()
    }
    for (const prompt of ['Say what is there.', 'Look at the open PR 12.', 'Say how they implement caching.', 'Do not implement anything.', 'They re-implement caching.', 'Then open PR 12 and list its checks.']) {
      expect(ask('List PR 5b head interactions', prompt)).toBeUndefined()
    }
  })
})
