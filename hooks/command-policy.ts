// Decides how a Bash command's output may be condensed. Output the model
// asked to read as content (a file, a diff, a query, an already filtered
// stream) is left whole. Output that is a by-product of running a known
// runner (tests, builds, installs, linters) is condensed. Anything else is
// condensed only when it is so long that Claude Code would cut it anyway.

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

/** The program a pipeline stage runs: assignments, wrappers and their arguments stripped. */
function stageProgram(stage: string): string {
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
  const program = (words[index] ?? '').replace(/^.*\//, '')
  const subcommand = words[index + 1] ?? ''
  return `${program} ${subcommand}`.trim()
}

// Commands that only report a status (`echo "exit=$?"`, `true`); a line is judged by the command before them.
const STATUS_PROGRAMS = new Set(['echo', 'printf', 'true', ':', 'exit'])

export function condensePolicy(command: string): CondensePolicy {
  // A compound line (`a && b; c`, or one command per line) is judged by its last
  // command that does more than report a status, whose output ends the stream.
  const commands = command
    .split('\n')
    .filter(line => line.trim().length > 0 && !line.trim().startsWith('#'))
    .flatMap(line => line.split(/&&|\|\||;/))
    .filter(part => part.trim().length > 0)
  const significant = [...commands].reverse().find(part => !STATUS_PROGRAMS.has(lastStageProgram(part)))
  const lastCommand = significant ?? commands.at(-1) ?? command
  const lastStage = lastCommand.split('|').at(-1) ?? lastCommand
  const programAndSub = stageProgram(lastStage)
  const program = programAndSub.split(' ')[0] ?? ''
  const twoWords = programAndSub.split(' ').slice(0, 2).join(' ')
  if (CONTENT_PROGRAMS.has(program) || CONTENT_SUBCOMMANDS.has(twoWords)) return 'never'
  if (RUNNER_PROGRAMS.has(program) || /\.(?:sh|py|ts|js|mjs)$/.test(program)) return 'runner'
  return 'oversized-only'
}

function lastStageProgram(command: string): string {
  return stageProgram(command.split('|').at(-1) ?? command).split(' ')[0] ?? ''
}
