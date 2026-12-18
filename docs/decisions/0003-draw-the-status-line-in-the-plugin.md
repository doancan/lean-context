# 0003. Draw the status line in the plugin

- Status: Accepted
- Date: 2026-12-18

## Context

The tally used to go through `$.ui.status(text)`. Claude Code draws that as a pinned notice: a warning mark, then the plugin's name, then the text. The result read as a warning, showed the name twice ("⚠ lean-context: lean-context …"), and could not use colour. It appeared only after the first saving, so a session where nothing was trimmed showed no sign the plugin was on.

## Decision

The plugin draws its own row through a `ui.render` hook on the `StatusLine` component: a lead in the theme's success colour while it reports a saving, dim otherwise, then a dim detail of what was done. The row is there from the start of the session. It is drawn below the rows that come before it (a settings `statusLine` command, other plugins), always passes the event on with `next(e)`, and steps aside when the person's own status command already fills every row.

## Consequences

- The line reads as status, not as a warning, and states the plugin's name once.
- It is a terminal feature: surfaces without a status line show nothing, and `/lean` reports the same figures everywhere.
- The plugin now owns its layout, so a change in how Claude Code lays out the status line can affect it; the tests mount the component to catch that.
