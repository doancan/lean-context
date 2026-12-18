# 0002. Count savings and extra output apart, and show no share

- Status: Accepted
- Date: 2026-12-18

## Context

The plugin shows the model less than Claude Code would have for most runner outputs, and sometimes more: Claude Code shows a short preview (about 2k characters) of an output it saved to disk, while the plugin shows the errors and the tail of that output, which can be longer than the preview. That is deliberate, since failures are what the model needs.

The first tally kept one net figure: characters Claude Code would have shown, minus characters shown. Two problems followed:

- A session whose net went negative showed "tokens added", which read as a fault, while the plugin had done what it should.
- A saving and an output kept past the preview cancelled each other out, so neither figure was true.

A share ("−40%") had the same weakness: it is a share of the outputs the plugin trimmed, yet it reads as a share of the session.

## Decision

The ledger keeps the characters shown beyond Claude Code's own view as a separate field, `charsExtra`, summed over the outputs where the plugin showed more. The saving is computed from the outputs where it showed less. Both are reported side by side, in the status line and in `/lean`, and neither is subtracted from the other. The word "failure" is never used for them, since a passing run can be one of them too. No share is shown anywhere.

A tally stored by 1.0, which kept only the net, is read conservatively: a net that grew counts as extra, never as a saving. A stored `charsExtra` is capped at what was shown, so a damaged tally cannot inflate the saving.

## Consequences

- Every figure the user sees has one meaning, and a saving is never overstated.
- The stored tally gained a field; older and newer versions read each other's tallies without error.
- Without a percentage, the README's measured results remain the place to compare a session with and without the plugin.
