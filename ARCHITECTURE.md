# Codex Status Bar architecture

The invariants hold in every change; the priorities decide the rest. Terms are in [GLOSSARY.md](GLOSSARY.md). Mark a known deviation with `TODO(#issue)`, naming an issue on the roadmap in [#5](https://github.com/klaevv/vscode-codex-status-bar/issues/5) or a child of one.

## Invariants

1. **Offline.** All shipped behavior works fully offline: activation, refresh, automatic polling and every command. The extension starts no outbound network request, authentication or telemetry, directly or through VS Code APIs or rendered content (no remote images, links that load, or webviews). TODO(#11): the tooltip does not yet escape the rollout path it prints as Markdown. CI, dependency installation and release publishing are separate build-time operations.
2. **Nothing persisted.** The extension writes no file, setting or cache of its own.
3. **Read-only, under the sessions root.** Disk reads are limited to rollout files under `<Codex home>/sessions` for the selected Codex home; nothing is written there. The Codex home comes only from the user (or remote machine) value of the machine-scoped setting, never a workspace value, and is rejected before any read unless it starts with a local absolute prefix (UNC, URL, relative and drive-relative values fail). That is a syntax check only: mounts, mapped drives and `..` segments are not detected. Directory symlinks are currently followed. TODO(#11): the Codex home is not yet checked against symlinks or mount points.
4. **Only rate-limit data is kept.** The in-memory snapshot holds the rate-limit windows, the captured time and the source path; nothing else from a rollout line is retained. TODO(#11): window objects are stored as parsed, so their fields are not yet validated or allowlisted.
5. **Diagnostics are redacted.** Logs carry no rollout content or paths. TODO(#11): a failed read logs the raw error, which can include the rollout path.
6. **Build and release are trusted.** Who can change CI, dependencies, scripts and publishing is controlled by the maintainer. Tracked in [#8](https://github.com/klaevv/vscode-codex-status-bar/issues/8) and [#14](https://github.com/klaevv/vscode-codex-status-bar/issues/14).
7. **Package contents are checked.** The shipped archive holds only what is intended. TODO(#45): no archive check exists yet.

Two user-visible paths involve file locations:

- **Open Sessions Folder** asks the OS to reveal the sessions directory. It runs only when the user invokes the command.
- **The tooltip** shows the full path of the rollout file the snapshot came from (`Source: …`). Nothing else about the path leaves the status bar.

**Design principle.** Prefer offline approaches in every design decision. Keep functionality available without connectivity and remote services out of the runtime design.

## Priorities

Supply chain and release integrity, then local data handling, then robustness, then ordinary bugs; inside the invariants, modularity, then maintainability, then security, then speed ([why](docs/adr/0001-quality-priorities.md)). Extend what exists before adding something new.

## Modularity

- **The pure core computes; the shell wires.** Write logic as a function of bytes, text or a snapshot handed in. The shell connects it to VS Code, the disk and timers. `test/architecture.test.cjs` ([#22](https://github.com/klaevv/vscode-codex-status-bar/issues/22)) assigns every module a side and fails on a module that is unclassified.
- **One concern, one home.** Disk access lives in the reader only.
- **No side effects at module top level.** Registration, timers and I/O happen on activation.

## Maintainability

Keep mechanism details in code and tests, and this file to rules. Use the terms in the glossary in docs, comments and user-facing text.

## Security

The threat is a hostile or corrupt rollout file or setting. It covers conversation text leaving the process, a read outside the sessions root, a refresh that hangs or exhausts resources, and prototype pollution from parsed JSON. TODO(#11): refreshes are not yet bounded by file size or file count. A wrong or stale figure is a bug, not a security issue.

## Speed

Speed is last. The extension does little work: it reads recent rollout files on a timer. Measure activation and refresh before optimising ([#46](https://github.com/klaevv/vscode-codex-status-bar/issues/46)).

## Boundary changes

Anything that widens what the extension reaches, stores, reads or runs, or who controls its build and release, needs the maintainer's sign-off first. That includes network hosts, persistence, dependencies, telemetry, activation, workflows, scripts and `.claude/`. Update the README's Privacy section in the same change. The module map in `test/architecture.test.cjs` is where that boundary is recorded; editing it is a boundary change.

## Verification

`npm run check` passes, and a behavior change gets a regression test. `test/architecture.test.cjs` is a best-effort tripwire for the core/shell split, imports of networking, process and disk modules, module-load side effects, and network calls during a synthetic run. It does not check that the reader never writes, which `vscode` APIs the shell calls, or obfuscated access; review those by hand with the [adversarial review](.claude/skills/adversarial-review/SKILL.md). Exercise host behavior with F5.
