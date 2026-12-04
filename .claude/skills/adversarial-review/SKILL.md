---
name: adversarial-review
description: Adversarial review loop for a branch or pull request in this repository. Use before reporting a PR ready to merge, or when asked to review changes here.
---

# Adversarial review

Reviewers try to break the change; a verifier tries to break the findings. Only what survives both gets fixed or filed. Keep the merge bar below in view at every step.

## Merge bar

Classify every finding:

1. **Supply chain and release integrity**: CI, workflows, dependencies, scripts, packaging, publishing.
2. **Local data handling**: what is read from `~/.codex/sessions` and the workspace, what is kept, logged or sent, and whether README claims about it are true.
3. **Robustness** against hostile, corrupt or huge input: hangs, memory, CPU.
4. **Ordinary bugs**: wrong output, broken behaviour, stale or wrong status bar state.
5. **Maintainability**: naming, structure, docs drift, test quality.

A confirmed class 1, 2 or 4 finding blocks. Class 3 blocks when the fix is cheap. Class 5 never blocks; fix it only when trivial. This section is the one definition of the bar; other review instructions link here.

## Scope

Pick the scope from the files in the diff, and write it down in step 1.

- **Full review**: any change to `src/`, `package.json`, `package-lock.json`, `tsconfig.json`, `.github/`, `.claude/`, `.vscodeignore`, scripts, tests, or docs that make trust claims (privacy, "no network", what is read or written). Use the three lenses below.
- **Outside-maintainer review**: only ordinary prose (README wording, CONTRIBUTING, comments) and changelog entries, with no trust claim touched. Use the outside-maintainer lens alone.
- **Mixed diff**: full review. When unsure, choose full.

## Steps

1. **Scope.** The change is `git diff origin/main...HEAD` plus the PR body (`gh pr view`). Read `AGENTS.md` and the code the diff touches. Record the scope. Done when you can name every file the diff touches.
2. **Review.** Full: dispatch three subagents in parallel, each with a fresh context and one lens (prompts below). Outside-maintainer: dispatch one. Done when all have reported.
3. **Verify.** Dispatch one subagent with every finding, numbered, and the merge bar. It tries to refute each one and returns CONFIRMED, PLAUSIBLE or REFUTED with evidence, a corrected class, and whether it blocks. Done when every finding has a verdict.
4. **Fix.** For each blocking finding and each cheap class 3 or trivial class 5 fix: write a test that goes red on the bug, then fix it until it goes green. Docs-only fixes need no test. Run `npm run check`. Done when the check passes and each fix commit says what it fixed.
5. **Re-review.** Dispatch one subagent with the lenses of the chosen scope on the fix commits only (`git show <commits>`), then verify its findings as in step 3. Repeat steps 4 and 5 until a round has no confirmed findings, at most three rounds in total. Escalate anything still blocking after round three to the maintainer and do not mark the PR ready.
6. **File.** Most findings should not become issues. File one only if it is CONFIRMED, class 1 to 4, still unfixed, and worth a maintainer's attention: a reproducible scenario with real impact (wrong status bar output, lost or exposed data, a hang, a supply-chain weakness), not a style preference, a hypothetical, or something a reviewer merely would have written differently.
   - Class 1 or 2 findings that could be exploited (a vulnerability, not a plain bug): do not open a public issue. Tell the maintainer, who reports it through a private channel such as a GitHub security advisory.
   - Otherwise open one public issue with the evidence, a suggested fix, and an existing label (`bug`, `enhancement` or `documentation`). Search open issues first and comment on a duplicate instead.
   - Do not file class 5 or PLAUSIBLE findings, trivial or cosmetic ones, or anything an earlier round already fixed. Drop REFUTED ones. List the rest in the PR's Verification section instead. When in doubt, list it, do not file it.
7. **Record.** In the PR's Verification section, list the scope and lenses, the round count, what blocked, the fix commits, the verifier verdicts, what was refuted, the unfiled class 5 and PLAUSIBLE findings, the checks you could not run, and the issue numbers or private references. Then follow `AGENTS.md` for pushing.

## Subagent rules

An agent without subagents runs each lens as its own pass, one after another, rereading the diff fresh for each, and says so in Verification.

Every reviewer and verifier:

- writes probe inputs that mention blocked commands (publish, merge, force push) to a file, because the command guard reads inline shell text.
- is read-only in the working tree. To run code, it copies the repository into a scratch directory and runs `npm ci --ignore-scripts && npm run check` there, so parallel agents never share `out/`.
- reports each finding with `file:line`, a concrete scenario (inputs, then outcome), class, confidence, and whether it was proven by execution.
- lists the areas it checked and found sound, so a quiet review is distinguishable from a shallow one.

## Reviewer lenses

- **Security**: an attacker who controls a rollout file, a workspace folder name or setting, or a pull request to this repo. Hunt reads outside `~/.codex/sessions`, conversation text leaving the process or reaching the log, hangs and memory or CPU exhaustion on huge or corrupt files, prototype pollution from parsed JSON, settings a workspace can flip, new network egress, and supply-chain changes (dependencies, workflows, install scripts, packaged files).
- **Correctness**: hunt wrong output under edge cases: file ordering and mtime ties, date-directory boundaries, partial or truncated lines, missing or reset rate-limit fields, timing and refresh races, state left behind when a setting changes or the extension is reactivated, and tests that pass without testing their claim.
- **Outside maintainer**: reading cold and deciding whether to maintain this for years. Hunt docs that disagree with the code (quote both sides), trust claims that overreach, code that needs the PR history to understand, and tests pinned to implementation.
