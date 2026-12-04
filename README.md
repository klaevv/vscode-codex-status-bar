# Codex Status Bar

A lightweight VS Code extension that shows OpenAI Codex CLI rate-limit
usage in the status bar. Reads local rollout files only — no network calls, no
auth.

## Features

- Shows each rate-limit window Codex reports (5h, daily, weekly, monthly, ...)
  with usage percent and time to reset.
- Click the status bar item for a quick-pick summary with exact reset times.
- Warns (yellow) at 75% used and errors (red) at 90% used.

## How it works

Codex CLI writes rollout files to:

```text
~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
```

The extension scans recent rollouts and uses the latest `token_count` event
with rate-limit data. It never writes to these files or calls out to the
network.

The rollout JSONL structure and its `rate_limits` field are undocumented Codex
CLI implementation details, not a stable public API. They may change without
notice and break this extension. See the official [Codex CLI documentation](https://learn.chatgpt.com/docs/codex/cli)
and [documentation index](https://learn.chatgpt.com/docs/llms.txt).

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `codexStatusBar.codexHome` | `""` | Absolute path to the Codex home directory. `~` or a leading `~/` uses your home directory (`~` alone means your home, not `~/.codex`; `~user` is not supported). Empty means `~/.codex`. Set this in User Settings, or Remote Settings in a remote window; workspace values are ignored. |
| `codexStatusBar.refreshIntervalSeconds` | `60` | How often to re-read the latest rollout file, in whole seconds (5–86400). |
| `codexStatusBar.lookbackDays` | `7` | How many days back to search for rollout files (1–365). |

## Commands

| Command | Description |
| --- | --- |
| **Codex Status Bar: Refresh** | Re-scan and update the status bar. |
| **Codex Status Bar: Show Usage** | Show the usage summary quick-pick. |
| **Codex Status Bar: Open Sessions Folder** | Reveal the `sessions` folder of the Codex home in the OS. |

## Development

```sh
npm install
npm run compile
npm test
```

Press `F5` to launch an Extension Development Host.

## Privacy

The extension reads the Codex home setting at user scope on the extension host.
It rejects UNC paths, URLs, and relative paths before reading rollouts or
revealing the sessions folder; `..` segments are not rejected.

The extension works fully offline and makes no network requests, authentication
or telemetry. It reads rollout files under the Codex home's `sessions` folder
and writes no files of its own. Only rate-limit data, the captured time and
the rollout path are kept, in memory. The status bar tooltip shows that rollout path. See
[ARCHITECTURE.md](ARCHITECTURE.md) for the invariants and [GLOSSARY.md](GLOSSARY.md)
for the terms; known gaps are marked `TODO(#…)` there.

## Limitations

- Choose a Codex home on local storage. The path check is syntax only: it
  cannot identify network mounts, mapped drives, or links to remote storage.
  On Windows, a user profile that is itself a UNC path cannot supply the
  default or `~`; set an absolute drive path instead.
- A Codex home set only in workspace settings is ignored, and an invalid value
  leaves the status bar on its placeholder; Show Usage explains why.
- Codex `exec` mode may emit `rate_limits: null`; those events are skipped.
- Usage only updates as often as Codex writes new rollout data.
- Codex CLI rollout formats can change without notice because they are not a
  supported integration API.
