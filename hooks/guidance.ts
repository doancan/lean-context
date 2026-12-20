// The one system-prompt section the plugin adds. It is constant text on
// purpose: anything that varies per turn would break the prompt cache and
// cost more than it saves.

import { PLUGIN_NAME } from './name'



export const GUIDANCE_SECTION_ID = `${PLUGIN_NAME}:guidance`

const GUIDANCE_TEXT = `# Working lean and well (${PLUGIN_NAME})
Context is the scarcest resource on long tasks; spend it on signal.
- Long Bash output (tests, builds, installs, logs) reaches you condensed: errors with context, warnings, head and tail. The last line names the full log file: grep or sed that file for more instead of re-running the command.
- Ask for less up front: run the failing test or package, not the whole suite; use quiet reporters; read the part of a large file you need (offset/limit, grep -n first); never re-read a file you already have unchanged.
- Batch independent tool calls in one message. Delegate broad searches; keep their conclusions, not their dumps.
- Most of a session's cost is its subagents: each call re-reads the subagent's whole context. Give a subagent the model its work needs: sonnet for well-specified implementation and fixes, opus for design, review, security and hard debugging, haiku for lookups.
- When the same action fails the same way twice, stop retrying: read the exact error, form one hypothesis, test it with one targeted command, then change the approach. Ask the user when the fix is their decision.
- Quality bar on every change, however small: read the surrounding code and follow its structure; single responsibility; pure core with side effects at the edges; strong types, no escape hatches; named constants; errors handled or propagated with context, never swallowed; tests for new behaviour and for each bug fix (red first). No placeholder code, no TODOs left behind, no "for now" shortcuts.
- Before calling work done, verify it the way it will be used (run it, test the edge cases) and report exactly what was checked.`

export const GUIDANCE_SECTION = {
  id: GUIDANCE_SECTION_ID,
  text: GUIDANCE_TEXT,
  scope: 'session',
} as const

/** Added to what the summarizer is told at a compaction, so the work can go on without re-reading. */
export const COMPACT_INSTRUCTIONS = `${PLUGIN_NAME}: keep, verbatim where short: the task and the user's latest instructions; every decision made and why; the files changed (paths) and what is left to change; failing tests or errors still open, with file:line and the exact message; the commands that verify the work; the paths of any ${PLUGIN_NAME} full-output logs still relevant. Drop file contents and long outputs that can be read again.`
