const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createVscodeStub } = require("./helpers/vscode.cjs");

const fixture = path.join(__dirname, "fixtures", "newer-event.jsonl");
const HOME = "codexStatusBar.codexHome";
const LOOKBACK = "codexStatusBar.lookbackDays";
const INTERVAL = "codexStatusBar.refreshIntervalSeconds";
const PLACEHOLDER = "$(pulse) Codex —";
const SNAPSHOT_TEXT = /^\$\(pulse\) Codex 5h 20% · /;

function makeRoot(t, daysAgo) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-settings-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  if (daysAgo === undefined) return root;
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  const dayDir = path.join(
    root,
    "sessions",
    String(d.getFullYear()),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  );
  fs.mkdirSync(dayDir, { recursive: true });
  fs.copyFileSync(fixture, path.join(dayDir, "rollout-x.jsonl"));
  return root;
}

async function start(t, config, workspaceConfig) {
  const stub = createVscodeStub({ config, workspaceConfig });
  stub.install();
  t.after(() => stub.restore());
  const ext = stub.load("extension");
  ext.activate(stub.createContext());
  t.after(() => ext.deactivate());
  const item = stub.state.statusBarItems[0];
  await settled(stub);
  return { stub, item };
}

// Waits for the refresh started by activation or a settings change.
const settled = (stub) => stub.vscode.commands.executeCommand("codexStatusBar.refresh");

async function pickerLabels(stub) {
  const before = stub.state.quickPicks.length;
  await stub.vscode.commands.executeCommand("codexStatusBar.showUsage");
  if (stub.state.quickPicks.length === before) return null;
  return stub.state.quickPicks[before].items.map((i) => i.label);
}

test("the Codex home is declared machine-scoped", () => {
  const manifest = require("../package.json");
  assert.equal(manifest.contributes.configuration.properties[HOME].scope, "machine");
});

test("workspace Codex home values affect neither refresh nor folder reveal", async (t) => {
  const userHome = makeRoot(t, 0);
  const workspaceHome = makeRoot(t);
  const { stub, item } = await start(t, { [HOME]: userHome }, { [HOME]: workspaceHome });

  assert.match(item.text, SNAPSHOT_TEXT);
  await stub.vscode.commands.executeCommand("codexStatusBar.openSessionsFolder");
  const reveal = stub.state.commandCalls.find((call) => call.id === "revealFileInOS");
  assert.equal(reveal?.args[0].fsPath, path.join(userHome, "sessions"));
});

test("an invalid user Codex home reaches neither the filesystem nor folder reveal", async (t) => {
  const readDir = t.mock.method(fs, "readdirSync", () => []);
  const { stub, item } = await start(t, { [HOME]: "file://example.invalid/share" });

  assert.equal(item.text, PLACEHOLDER);
  await stub.vscode.commands.executeCommand("codexStatusBar.openSessionsFolder");
  assert.equal(readDir.mock.callCount(), 0);
  assert.equal(stub.state.commandCalls.some((call) => call.id === "revealFileInOS"), false);
  assert.match(stub.state.messages.at(-1), /Remote Settings/);

  await stub.vscode.commands.executeCommand("codexStatusBar.showUsage");
  assert.match(stub.state.messages.at(-1), /absolute local path/);
  assert.doesNotMatch(stub.state.messages.at(-1), /No Codex rollout/);
});

test("changing the Codex home alternates snapshot -> placeholder -> snapshot", async (t) => {
  const withData = makeRoot(t, 0);
  const empty = makeRoot(t);
  const { stub, item } = await start(t, { [HOME]: withData });

  assert.match(item.text, SNAPSHOT_TEXT);
  assert.deepEqual(await pickerLabels(stub), ["$(pulse) 5h — 20%"]);

  stub.changeConfig({ [HOME]: empty });
  await settled(stub);
  assert.equal(item.text, PLACEHOLDER);
  assert.equal(await pickerLabels(stub), null);
  assert.match(stub.state.messages.at(-1), /No Codex rollout files found/);

  stub.changeConfig({ [HOME]: withData });
  await settled(stub);
  assert.match(item.text, SNAPSHOT_TEXT);
  assert.deepEqual(await pickerLabels(stub), ["$(pulse) 5h — 20%"]);
});

test("changing the lookback alternates snapshot -> placeholder -> snapshot", async (t) => {
  const root = makeRoot(t, 3); // rollout written three days ago
  const { stub, item } = await start(t, { [HOME]: root, [LOOKBACK]: 7 });

  assert.match(item.text, SNAPSHOT_TEXT);
  assert.deepEqual(await pickerLabels(stub), ["$(pulse) 5h — 20%"]);

  stub.changeConfig({ [LOOKBACK]: 1 });
  await settled(stub);
  assert.equal(item.text, PLACEHOLDER);
  assert.equal(await pickerLabels(stub), null);

  stub.changeConfig({ [LOOKBACK]: 7 });
  await settled(stub);
  assert.match(item.text, SNAPSHOT_TEXT);
  assert.deepEqual(await pickerLabels(stub), ["$(pulse) 5h — 20%"]);
});

test("changing only the interval replaces the timer and keeps one scheduler", async (t) => {
  const { stub, item } = await start(t, { [HOME]: makeRoot(t, 0), [INTERVAL]: 60 });
  const [first] = [...stub.state.timers];
  assert.equal(first.ms, 60_000);

  stub.changeConfig({ [INTERVAL]: 90 });
  await settled(stub);
  const timers = [...stub.state.timers];
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 90_000);
  assert.notEqual(timers[0].handle, first.handle);
  assert.match(item.text, SNAPSHOT_TEXT);
});

test("unrelated settings change neither the timer nor the UI", async (t) => {
  const { stub, item } = await start(t, { [HOME]: makeRoot(t, 0) });
  const timersBefore = [...stub.state.timers];
  const textBefore = item.text;
  const tooltipBefore = item.tooltip.value;

  stub.changeConfig({ "editor.fontSize": 20 }, "editor");
  stub.changeConfig({ "otherExtension.x": true }, "otherExtension");
  await settled(stub);

  assert.deepEqual([...stub.state.timers], timersBefore);
  assert.equal(stub.state.statusBarItems.length, 1);
  assert.equal(item.text, textBefore);
  assert.equal(item.tooltip.value, tooltipBefore);
});
