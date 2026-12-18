/** What lean-context saved, as plain numbers; see hooks/ledger.ts. */
export type Ledger = {
  readonly condensedCalls: number
  readonly charsBefore: number
  readonly charsAfter: number
  readonly routedAgents: number
  readonly stuckNudges: number
}

declare module 'claude-code' {
  interface PluginState {
    // The session's tally, kept here so a hot reload of the plugin does not lose it.
    'lean-context': { ledger: Ledger }
  }
}
