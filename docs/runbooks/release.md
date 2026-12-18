# Cutting a release

Versions follow [Semantic Versioning](https://semver.org/): a major release for a breaking change, a minor release for new features, a patch release for everything else. The release title is the bare tag, `vX.Y.Z`.

1. **Branch.** Work lands on `release/X.Y.Z` through pull requests; CI must be green on it.
2. **Check against Claude Code.** Move `CLAUDE_CODE_CURRENT` in `.github/workflows/ci.yml` to the newest Claude Code release. If the release uses a newer API, raise `CLAUDE_CODE_MINIMUM` there and the "Requires" line in the README's Install section together; CI fails when the two disagree.
3. **Version.** Set `version` in `.claude-plugin/plugin.json`.
4. **Changelog.** Rename `[Unreleased]` in `CHANGELOG.md` to `[X.Y.Z] - YYYY-MM-DD`, keep only the headings it has entries for, and update the comparison links at the bottom.
5. **Results.** If behaviour that affects cost changed, re-run the benchmark and update `docs/benchmark.md` and the README's results; never carry old numbers over to new behaviour.
6. **Merge.** Merge the release branch into `main` once CI passes there.
7. **Tag and release.**
   ```sh
   git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z
   gh release create vX.Y.Z --title vX.Y.Z --notes-file <the version's changelog section>
   ```
8. **Verify the install path.** In a clean session:
   ```sh
   claude plugin marketplace update lean-context
   claude plugin update lean-context@lean-context
   ```
   Restart, then check `/lean` and the line under the prompt.
