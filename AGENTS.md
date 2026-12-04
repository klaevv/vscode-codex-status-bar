# AGENTS.md

VS Code extension (TypeScript) that reads Codex rollout JSONL files under `~/.codex/sessions/YYYY/MM/DD` and shows rate-limit usage in the status bar. This file is the only agent instruction entry point.

## Read first

1. [ARCHITECTURE.md](ARCHITECTURE.md): read it before changing code; invariants and priorities. Terms are in [GLOSSARY.md](GLOSSARY.md), the ranking rationale in [docs/adr/0001-quality-priorities.md](docs/adr/0001-quality-priorities.md). Read `src/` for mechanism; it is small.
2. The issue you are working on, including its Acceptance and Verify sections.

## Commands

- `npm ci` installs dependencies.
- `npm run check` is the gate. Today it compiles and runs the tests. Epic #9 will extend it; keep it the single command to run.
- Debug in the editor: press F5 ("Run Extension"). An install/reload workflow will be documented with epic #15.

## Decision rules

- Work on a feature branch, one issue per branch and PR. Never commit to `main`.
- Fix lint findings in the code. Add a disable comment only with a reason and a mention of the maintainer in the PR.
- Add or update tests with each behavior change. Keep `src/` free of runtime dependencies unless the issue says otherwise.
- Do not weaken a check, test or setting to make something pass. Report the failure instead.
- Run the [adversarial review](.claude/skills/adversarial-review/SKILL.md) before marking a PR ready. It defines the merge bar and what to record under Verification.

## Reporting

Report which checks passed and which you could not run or verify. Do not write "all checks pass" if any was skipped.

## After pushing

1. Push the feature branch.
2. Update the PR's Verification section right away with the head SHA (`gh pr view --json headRefOid`) and the checks you ran.
3. Run `gh pr checks --watch`. If no checks have registered yet, wait and retry.
4. Treat no checks, or checks on an older SHA than the head, as pending, not as passing.
5. Record the final head SHA and results in Verification.

## Reserved for the maintainer

Merge, tags, publishing (Marketplace/Open VSX) and repository settings (branch protection, secrets, environments). Ask instead of doing them.
