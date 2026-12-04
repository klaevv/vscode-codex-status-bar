# Codex Status Bar glossary

The words this repository uses for what the extension shows and how it is built. Docs, comments and user-facing text use the canonical term; code identifiers keep their current names.

**Rollout**:
A JSONL file in which Codex CLI records one session, at `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (the root follows the Codex home setting). Its format is an undocumented Codex detail.
_Avoid_: session file, log, transcript

**Codex home**:
The directory that holds Codex CLI data; the extension reads rollouts under its `sessions` folder. Set by `codexStatusBar.codexHome` (empty means `~/.codex`) as an absolute local-style path, or `~`/`~/` for your home directory. Only the user or remote machine value counts, never a workspace value.
_Avoid_: Codex directory, data folder

**Rate-limit window**:
One usage allowance Codex reports, with a percent used, a length and a reset. Labeled by length (`5h`, `Day`, `Week`, `Month`, `Year`), falling back to `Usage` or `Secondary`. Example: `Week 10% · 2d 5h`.
_Avoid_: quota, limit, bucket

**Snapshot**:
The newest rate-limit windows found across the recent rollouts, with the captured time and the rollout they came from. Everything the status bar shows comes from the last snapshot.
_Avoid_: usage data, cache

**Captured time**:
When Codex recorded the snapshot's event: the event's timestamp, or the rollout's modified time when the timestamp is missing or invalid. The Show Usage picker prints it as `captured …`.
_Avoid_: updated at, read time

**Reset**:
The moment a rate-limit window's usage returns to zero, as an absolute time (`resets_at`) or relative to the captured time (`resets_in_seconds`). The status bar shows the time remaining (`5h 40% · 3h 10m`); the tooltip (`resets …`) and the picker (`Resets …`) show the exact time.
_Avoid_: renewal, expiry

**Refresh**:
Re-reading recent rollouts to build a new snapshot, on a timer, after a settings change or on the Refresh command. Concurrent requests are coalesced.
_Avoid_: poll, sync, scan

**Pure core**:
Modules that compute from data handed in and do no I/O: no editor, disk or network.
_Avoid_: domain layer, utils

**Shell**:
Modules that wire the pure core to VS Code, the disk and timers.
_Avoid_: adapter, glue

**Invariant**:
A rule no tradeoff overrides; changing one is a boundary change.
_Avoid_: guideline

**Boundary change**:
A change that widens what the extension reaches, stores, reads or runs, or who controls its build and release. It needs the maintainer's sign-off first.
_Avoid_: breaking change
