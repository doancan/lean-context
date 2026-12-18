// Notices a command re-run that printed exactly what its previous run printed.
// The model already holds that output, so it gets a short pointer instead of
// the text again. register.ts and bash-pipeline.ts clear the memory on anything that may
// have changed files (a non-read tool or command, a new prompt) and at a
// compaction, which drops the earlier output; the pointer itself claims only
// that the output is identical.

import { PLUGIN_NAME } from './name'



/** Below this an output costs about as much as the pointer, so it is sent again. */
const MIN_REPEAT_CHARS = 1500

export type LastRun = {
  readonly command: string
  readonly hash: string
  readonly callId: string
}

export type RepeatVerdict = {
  readonly last: LastRun
  /** Set when this output repeats the previous run of the same command unchanged. */
  readonly pointer?: string
}

export function checkRepeat(last: LastRun | undefined, command: string, output: string, callId: string): RepeatVerdict {
  const hash = fingerprint(output)
  const isRepeat = last !== undefined && last.command === command && last.hash === hash && output.length >= MIN_REPEAT_CHARS
  if (!isRepeat) return { last: { command, hash, callId } }
  return {
    last,
    pointer:
      `[${PLUGIN_NAME}: this output is byte-for-byte identical to the previous run of this command (call ${last.callId}); read it there. ` +
      'If you changed something meant to affect it, the change did not; if you are waiting for something to change, wait longer between checks.]',
  }
}

/** FNV-1a over the text, with its length: collisions on real outputs are not a practical concern. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${hash.toString(16)}:${text.length}`
}
