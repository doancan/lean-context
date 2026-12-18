// The status line under the prompt (terminal): the session's tally, green
// while it reports a saving, dim otherwise. Drawn by the plugin itself rather
// than as a pinned notice, so it carries no warning mark and names the plugin
// once. Whatever is beneath it (a settings command, other plugins) keeps its rows above.

import type { Register } from 'claude-code'

import { statusLine } from './ledger'
import { isEnabled, readKeptLedger } from './state'

type On = Parameters<Register>[0]

export function registerStatusBar(on: On): void {
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    if (e.props.maxRows === 0) return next(e)
    const line = statusLine(await readKeptLedger($), await isEnabled($))
    const { Box, Text } = $.ui.resolve(e)
    const own = (
      <Text>
        <Text color={line.isSaving ? 'success' : undefined} dimColor={!line.isSaving}>{line.lead}</Text>
        <Text dimColor>{` · ${line.detail}`}</Text>
      </Text>
    )
    // Every plugin shares this site: what is beneath (a settings command, other plugins) keeps its rows above ours.
    const commandRows = e.props.text === null || e.props.isManaged ? 0 : e.props.text.split('\n').length
    if (commandRows >= e.props.maxRows) return next(e)
    return (
      <Box flexDirection="column">
        {await next(e)}
        {own}
      </Box>
    )
  })
}
