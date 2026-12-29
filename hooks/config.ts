// Names and limits the hooks share. Sizes are bytes unless the name says chars.

import { PLUGIN_NAME } from './name'

export const COMMAND = 'lean'
/** The arguments `/lean` takes; none shows the report. */
export const COMMAND_ARGS = ['on', 'off', 'reset'] as const
export const STORE_ENABLED = 'enabled'
export const STORE_LIFETIME = 'lifetime'
/** The loop key of the main conversation; a subagent's loop is keyed by its id. */
export const MAIN_LOOP = 'main'
/** The folder, inside the session's scratchpad, that holds full logs. */
export const LOG_FOLDER = PLUGIN_NAME
export const LOG_PREFIX = 'bash-'
export const LOG_SUFFIX = '.log'
export const STDERR_DIVIDER = '\n--- stderr ---\n'

// Past this Claude Code keeps a Bash output on disk and shows a short preview;
// output of a command not known as a runner is condensed only past it.
export const OVERSIZED_CHARS = 30_000
// Claude Code shows a failed command's output cut to about this many characters.
export const ERROR_TEXT_CHARS = 10_000
// The longest failure sent whole: the exit code and a loop note must still fit under that cut.
export const MAX_WHOLE_ERROR_CHARS = 9_500
// What Claude Code's preview of a saved output is taken as when its text is missing
// (one measured 2,258 characters; the real preview text is used when present).
export const SAVED_PREVIEW_CHARS = 2_000
// The most one `$.fs.read` returns; a larger saved output is read in ranges.
export const READ_CHUNK_BYTES = 4 * 1024 * 1024
// The most of a saved output read into memory: past it, its head and tail halves.
// Moving bytes into the plugin costs about 0.3 s per MiB, and a hook has 10 s
// before the engine runs on without it, so this stays well inside that.
export const MAX_FULL_OUTPUT_BYTES = 8 * 1024 * 1024
// The exit marker is read from the saved file's last bytes, whatever its size.
export const MARKER_TAIL_BYTES = 4096
// Loops tracked at once (main plus subagents); the oldest is dropped past this.
export const MAX_TRACKED_LOOPS = 64
// Full logs kept in one scratchpad; older ones are removed at session start.
// A footer still in context names one of the newest, so these stay.
export const MAX_KEPT_LOGS = 200
// A subagent's runner (tests, builds) with no timeout of its own gets this one
// instead of Claude Code's two minutes: past that it would move to the
// background, and the subagent polls it, or ends its turn and is woken with a cold cache. The
// engine cuts a background subagent's commands to 180 s; a foreground subagent
// gets the whole 240 s. Both stay inside the prompt cache's five-minute lifetime.
export const SUBAGENT_RUNNER_TIMEOUT_MS = 240_000
// Finished agents remembered with their size; the oldest is forgotten past this.
export const MAX_FINISHED_AGENTS = 256
// Background tasks remembered as marked; the oldest is forgotten past this.
export const MAX_MARKED_TASKS = 256
// Tries of a conditional write of the shared lifetime tally before giving up.
export const LIFETIME_WRITE_TRIES = 3

/** Tools that only read; any other tool may change what a re-run would print. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'Read', 'Grep', 'Glob', 'LS', 'ToolSearch', 'WebSearch', 'WebFetch', 'TodoWrite',
])

export const UNKNOWN_STATUS_NOTE =
  `[${PLUGIN_NAME}: the exit status of this command is unknown (its status line was not found). Treat it as possibly failed and check before relying on it.]\n`
