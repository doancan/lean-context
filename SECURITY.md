# Security policy

## Supported versions

Security fixes go into the latest release. Update with `claude plugin update lean-context@lean-context`.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**. Do not open a public issue.

Include what an attacker could do, the steps to reproduce it, and the plugin and Claude Code versions. You will get an answer within a week, and credit in the release notes if you want it.

## Scope

lean-context runs inside Claude Code with the permissions Claude Code gives plugins. It makes no network requests. It writes only to Claude Code's store for the plugin and to its own folder in the session's scratchpad; see [docs/architecture/data-and-privacy.md](docs/architecture/data-and-privacy.md). Reports about Claude Code itself belong with Anthropic.
