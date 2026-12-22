// Decides how a Bash command's output may be condensed. Output the model
// asked to read as content (a file, a diff, a query, an already filtered
// stream) is left whole. A known runner's output keeps its exit status and its
// full log; it is condensed when the run is routine (tests, builds, installs,
// linters), whose output is a by-product, while a runner that prints data
// (`python3 report.py`, `terraform plan`) is treated like any other command:
// condensed only when so long that Claude Code would cut it anyway.

export type CondensePolicy = 'never' | 'runner' | 'oversized-only'

const CONTENT_PROGRAMS = new Set([
  'cat', 'bat', 'less', 'more', 'head', 'tail', 'sed', 'awk', 'grep', 'rg', 'ag',
  'jq', 'yq', 'cut', 'sort', 'uniq', 'wc', 'diff', 'nl', 'xxd', 'od', 'tree',
  'ls', 'find', 'fd', 'echo', 'printf', 'column', 'tr', 'stat', 'file',
  'curl', 'wget', 'http', 'xh', 'psql', 'mysql', 'sqlite3', 'redis-cli', 'mongosh',
])

/** Two-word commands whose output is content: `git diff`, `gh pr diff` read as `gh pr`. */
const CONTENT_SUBCOMMANDS = new Set([
  'git diff', 'git show', 'git log', 'git blame', 'git cat-file', 'git grep',
  'gh pr', 'gh issue', 'gh api', 'gh run', 'gh repo',
  'docker logs', 'docker inspect', 'kubectl logs', 'kubectl get', 'kubectl describe',
])

const RUNNER_PROGRAMS = new Set([
  'cargo', 'go', 'swift', 'xcodebuild', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'bunx',
  'node', 'deno', 'tsc', 'eslint', 'biome', 'jest', 'vitest', 'playwright', 'mocha',
  'python', 'python3', 'pytest', 'tox', 'uv', 'pip', 'poetry', 'ruff', 'mypy',
  'make', 'cmake', 'ninja', 'gradle', 'gradlew', 'mvn', 'dotnet', 'mix', 'rake',
  'bundle', 'rspec', 'composer', 'phpunit', 'terraform', 'docker', 'just', 'turbo', 'nx',
])

/** Wrappers that run the next word as the command; the value says how many arguments they take. */
const WRAPPERS = new Map<string, number>([
  ['sudo', 0], ['time', 0], ['env', 0], ['command', 0], ['exec', 0], ['xargs', 0],
  ['nice', 0], ['nohup', 0], ['timeout', 1], ['gtimeout', 1],
])

// Wrapper flags whose value is the next word (`timeout -s KILL 60 cmd`).
const FLAGS_WITH_VALUE = new Set(['-s', '-k', '--signal', '--kill-after'])

// Runners whose every run is a check or a build.
const ROUTINE_PROGRAMS = new Set([
  'tsc', 'eslint', 'biome', 'jest', 'vitest', 'playwright', 'mocha', 'pytest', 'tox', 'ruff', 'mypy', 'ninja', 'rspec', 'phpunit', 'xcodebuild',
])

/** The tasks that make a run routine: `cargo test`, `npm run build:web`. */
const ROUTINE_TASK =
  /^(?:tests?|t|e2e|nextest|build|compile|assemble\w*|check|clippy|lint|vet|typecheck|type-check|fmt|format|validate|verify|install|ci|i|add|update|upgrade|sync|restore|init|pull)(?:[:-].*)?$/i
/** A script run by its file is routine only when its name is the task alone: `check.sh`, not `check-prices.py`. */
const ROUTINE_SCRIPT = /^(?:tests?|build|check|lint|install|ci|verify)$/i
const SCRIPT_FILE = /\.(?:sh|py|ts|js|mjs)$/

// Words between a runner and its task (`npm run test`, `docker compose build`, `python3 -m pip install`).
const TASK_LAUNCHERS = new Set(['run', 'exec', 'compose', 'x', 'dlx', 'tool', 'pip'])
// Here `run` or `exec` starts a program of the project's own, whose output is data.
const CODE_RUNNERS = new Set(['cargo', 'go', 'swift', 'dotnet', 'deno', 'docker'])
// Runner flags whose value is the next word (`pnpm --filter web test`).
const TASK_FLAGS_WITH_VALUE = new Set(['-C', '-f', '--prefix', '--filter', '--cwd', '--dir'])
const PROGRAM_LAUNCHERS = new Set(['run', 'exec'])

// Words that make a check answer a question instead of running (`pytest --collect-only`), or print its result as data.
const QUERY_WORD =
  /^(?:-{1,2}(?:h|help|V|version|list\w*|list-\S+|co|collect-only|show\S*|print-config|dry-run|diff|fixtures\S*|markers|bench\S*|json\S*)|help|version|list|show|json)$|=json/

// The same, in words that mean something else to other runners (`pytest -n 4`).
const QUERY_WORDS_OF = new Map<string, string>([['make', '-n'], ['ninja', '-t'], ['ruff', 'rule']])

// Commands that print nothing worth reading when they stand beside a run.
const SILENT_PROGRAMS = new Set([
  'cd', 'pushd', 'popd', 'export', 'set', 'unset', 'local', 'source', '.', 'mkdir', 'rm', 'cp', 'mv', 'ln', 'touch', 'chmod',
  'sleep', 'wait', 'kill', 'test', '[', '[[',
])
// Alone, these print every variable.
const PRINTS_WHEN_BARE = new Set(['export', 'set'])
const SILENT_GIT_SUBCOMMANDS = new Set(['add', 'checkout', 'switch', 'fetch', 'pull', 'stash', 'commit'])
const ASSIGNMENTS_ONLY = /^\s*\w+=\S*(?:\s+\w+=\S*)*\s*$/
const COMMAND_SUBSTITUTION = /\$\(|`/
// A lone `&` (not `&&`, `2>&1` or `&>`) runs what follows at the same time.
const BACKGROUND_SEPARATOR = /(?<![&>])&(?![&>])/

/** The words of a pipeline stage from the program on: assignments, wrappers and their arguments stripped. */
function stageWords(stage: string): string[] {
  const words = stage.trim().split(/\s+/).filter(word => word.length > 0)
  let index = 0
  // Positional arguments a wrapper still takes (`timeout 60`), skipped after its flags.
  let pendingArgs = 0
  while (index < words.length) {
    const word = words[index] ?? ''
    const wrapperArgs = WRAPPERS.get(word)
    if (FLAGS_WITH_VALUE.has(word)) index += 2
    else if (/^\w+=/.test(word) || word.startsWith('-')) index += 1
    else if (pendingArgs > 0) {
      pendingArgs -= 1
      index += 1
    } else if (wrapperArgs !== undefined) {
      pendingArgs = wrapperArgs
      index += 1
    } else break
  }
  return [baseName(words[index] ?? ''), ...words.slice(index + 1)]
}

function baseName(path: string): string {
  return path.replace(/^.*\//, '')
}

function isRoutineName(word: string): boolean {
  const name = baseName(word)
  if (SCRIPT_FILE.test(name)) return ROUTINE_SCRIPT.test(name.replace(SCRIPT_FILE, ''))
  return ROUTINE_PROGRAMS.has(name) || ROUTINE_TASK.test(word)
}

/** Whether a runner's words name a test, build, lint or install task. */
function isRoutineTask([program = '', ...args]: readonly string[]): boolean {
  if (args.some(word => QUERY_WORD.test(word) || word === QUERY_WORDS_OF.get(program))) return false
  if (ROUTINE_PROGRAMS.has(program) || SCRIPT_FILE.test(program)) return isRoutineName(program)
  for (let index = 0; index < args.length; index++) {
    const word = args[index] ?? ''
    if (TASK_FLAGS_WITH_VALUE.has(word)) index += 1
    else if (PROGRAM_LAUNCHERS.has(word) && CODE_RUNNERS.has(program)) return false
    else if (!/^[-+]/.test(word) && !TASK_LAUNCHERS.has(word)) return isRoutineName(word)
  }
  return program === 'make'
}

// Commands that only report a status (`echo "exit=$?"`, `true`); a line is judged by the command before them.
const STATUS_PROGRAMS = new Set(['echo', 'printf', 'true', ':', 'exit'])

/** The commands of a compound line (`a && b; c`, or one per line), without comments. */
function commandsOf(command: string): string[] {
  return command
    .split('\n')
    .filter(line => line.trim().length > 0 && !line.trim().startsWith('#'))
    .flatMap(line => line.split(/&&|\|\||;/))
    .filter(part => part.trim().length > 0)
}

/** The words of the stage whose output a command shows: the last of its pipeline. */
function lastStageWords(command: string): string[] {
  return stageWords(command.split('|').at(-1) ?? command)
}

function policyOf(words: readonly string[]): CondensePolicy {
  const [program = '', subcommand = ''] = words
  if (CONTENT_PROGRAMS.has(program) || CONTENT_SUBCOMMANDS.has(`${program} ${subcommand}`)) return 'never'
  return RUNNER_PROGRAMS.has(program) || SCRIPT_FILE.test(program) ? 'runner' : 'oversized-only'
}

function reportsStatusOnly(command: string): boolean {
  return STATUS_PROGRAMS.has(lastStageWords(command)[0] ?? '')
}

/**
 * Whether the line ends in a command that puts its own exit status in the run's
 * place (`npm test; echo "exit=$?"`, `npm test || true`). After `&&` it runs only
 * on a pass, and `exit` passes a status on.
 */
export function hidesStatus(command: string): boolean {
  const commands = commandsOf(command)
  const last = commands.at(-1) ?? ''
  if (commands.length < 2 || !reportsStatusOnly(last) || lastStageWords(last)[0] === 'exit') return false
  return !command.replace(/[\s;]+$/, '').endsWith(`&&${last.trimEnd()}`)
}

export function condensePolicy(command: string): CondensePolicy {
  // A compound line is judged by its last command that does more than report
  // a status, whose output ends the stream.
  const commands = commandsOf(command)
  const significant = [...commands].reverse().find(part => !reportsStatusOnly(part))
  return policyOf(lastStageWords(significant ?? commands.at(-1) ?? command))
}

/** Whether a command beside a run adds nothing to the output: `cd web`, `export CI=1`, `git pull`. */
function isSilent(command: string): boolean {
  if (reportsStatusOnly(command)) return !COMMAND_SUBSTITUTION.test(command)
  if (ASSIGNMENTS_ONLY.test(command)) return true
  const [program = '', ...args] = lastStageWords(command)
  if (program === 'git') return SILENT_GIT_SUBCOMMANDS.has(args[0] ?? '') && !args.some(word => QUERY_WORD.test(word))
  return SILENT_PROGRAMS.has(program) && !(PRINTS_WHEN_BARE.has(program) && args.length === 0)
}

function isRoutineCommand(command: string): boolean {
  const words = lastStageWords(command)
  return policyOf(words) === 'runner' && isRoutineTask(words)
}

/**
 * Whether all the command prints is the by-product of a test, build, lint or
 * install. One other command that may print is enough to say no: its text
 * cannot be told from the rest.
 */
export function isRoutineRun(command: string): boolean {
  if (condensePolicy(command) !== 'runner' || BACKGROUND_SEPARATOR.test(command)) return false
  return commandsOf(command).every(part => isRoutineCommand(part) || isSilent(part))
}
