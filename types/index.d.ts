/** What lean-context saved, as plain numbers; see hooks/ledger.ts. */
export type Ledger = {
  readonly condensedCalls: number
  readonly charsBefore: number
  readonly charsAfter: number
  // How much more than Claude Code's own view the plugin showed, summed over the
  // outputs where it showed more (errors and a tail kept past a short preview).
  readonly charsExtra: number
  readonly routedAgents: number
  readonly stuckNudges: number
  // Polls of a background task the plugin turned into one wait for it.
  readonly polledWaits: number
}

declare module 'claude-code' {
  interface PluginState {
    // The session's tally, kept here so a hot reload of the plugin does not lose it.
    'lean-context': { ledger: Ledger }
  }
}
