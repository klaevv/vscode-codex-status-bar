# Contributing

Read [AGENTS.md](AGENTS.md) for the workflow and `npm run check` for the gate. Use the Node major in [.nvmrc](.nvmrc) (CI reads it too); `nvm use` picks it up.

## Settings that add or remove UI

A setting that changes what the status bar shows (for example the Codex home or the lookback window) needs an on/off/on test: assert the real status-bar text and Show Usage picker content for a known snapshot, then for the no-data placeholder, then for the snapshot again. See `test/settings.test.js`; it uses the shared stub in `test/helpers/vscode.cjs`.

Also cover that unrelated settings change neither the timer nor the UI.
