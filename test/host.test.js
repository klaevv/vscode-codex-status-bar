const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createVscodeStub } = require("./helpers/vscode.cjs");

const fixturesDir = path.join(__dirname, "fixtures");

function emptyHome(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-host-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function homeWithFixture(t, fixture) {
  const root = emptyHome(t);
  const now = new Date();
  const dayDir = path.join(
    root,
    "sessions",
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  );
  fs.mkdirSync(dayDir, { recursive: true });
  fs.copyFileSync(path.join(fixturesDir, fixture), path.join(dayDir, "rollout-x.jsonl"));
  return root;
}

function setup(t, config) {
  const stub = createVscodeStub({ config });
  stub.install();
  t.after(() => stub.restore());
  return stub;
}

test("statusBar renders a snapshot and the empty state", (t) => {
  const stub = setup(t);
  const { StatusBar, createUsageQuickPickItems } = stub.load("statusBar");
  const bar = new StatusBar();
  const item = stub.state.statusBarItems[0];

  assert.equal(item.command, "codexStatusBar.showUsage");
  bar.update(null);
  assert.equal(item.text, "$(pulse) Codex —");
  assert.equal(item.visible, true);

  const snapshot = {
    rateLimits: {
      primary: { used_percent: 92, window_minutes: 300, resets_at: 4102444800 },
      secondary: { used_percent: 10, window_minutes: 10080, resets_at: 4102444800 },
    },
    sourceFile: "/tmp/rollout-x.jsonl",
    capturedAt: new Date("2026-08-26T09:00:00.000Z"),
  };
  bar.update(snapshot);
  assert.match(item.text, /^\$\(pulse\) Codex 5h 92% · .* \| Week 10% · /);
  assert.equal(item.backgroundColor.id, "statusBarItem.errorBackground");
  assert.match(item.tooltip.value, /\/tmp\/rollout-x\.jsonl/);
  assert.equal(createUsageQuickPickItems(snapshot).length, 2);

  bar.dispose();
  assert.equal(item.disposed, true);
});

test("extension registers commands, polls, and shows usage", async (t) => {
  const home = homeWithFixture(t, "newer-event.jsonl");
  const stub = setup(t, {
    "codexStatusBar.codexHome": home,
    "codexStatusBar.lookbackDays": 2,
    "codexStatusBar.refreshIntervalSeconds": 30,
  });
  const ext = stub.load("extension");
  const context = stub.createContext();

  ext.activate(context);
  assert.deepEqual([...stub.state.commands.keys()].sort(), [
    "codexStatusBar.openSessionsFolder",
    "codexStatusBar.refresh",
    "codexStatusBar.showUsage",
  ]);
  assert.deepEqual([...stub.state.timers].map((x) => x.ms), [30000]);

  await stub.vscode.commands.executeCommand("codexStatusBar.refresh");
  const item = stub.state.statusBarItems[0];
  assert.match(item.text, /^\$\(pulse\) Codex 5h 20%/);

  await stub.vscode.commands.executeCommand("codexStatusBar.showUsage");
  assert.equal(stub.state.quickPicks.length, 1);
  assert.equal(stub.state.quickPicks[0].options.title, "Codex Usage");

  await stub.vscode.commands.executeCommand("codexStatusBar.openSessionsFolder");
  const reveal = stub.state.commandCalls.find((c) => c.id === "revealFileInOS");
  assert.equal(reveal.args[0].fsPath, path.join(home, "sessions"));

  ext.deactivate();
  assert.equal(item.disposed, true);
  assert.equal(stub.state.timers.size, 0);
});

test("showUsage reports when no rollout data exists", async (t) => {
  const stub = setup(t, { "codexStatusBar.codexHome": emptyHome(t) });
  const ext = stub.load("extension");
  ext.activate(stub.createContext());
  await stub.vscode.commands.executeCommand("codexStatusBar.refresh");
  await stub.vscode.commands.executeCommand("codexStatusBar.showUsage");
  assert.match(stub.state.messages[0], /No Codex rollout files found/);
  ext.deactivate();
});

test("a configuration change restarts the timer with the new interval", async (t) => {
  const stub = setup(t, { "codexStatusBar.codexHome": emptyHome(t) });
  const ext = stub.load("extension");
  ext.activate(stub.createContext());
  stub.changeConfig({ "codexStatusBar.refreshIntervalSeconds": 120 });
  assert.deepEqual([...stub.state.timers].map((x) => x.ms), [120000]);
  stub.changeConfig({ "codexStatusBar.refreshIntervalSeconds": 1 }, "other");
  ext.deactivate();
});

test("consecutive activations and independent stubs do not share state", async (t) => {
  const first = createVscodeStub({ config: { "codexStatusBar.codexHome": emptyHome(t) } });
  first.install();
  const extA = first.load("extension");
  extA.activate(first.createContext());
  extA.deactivate();
  first.restore();

  const second = setup(t, { "codexStatusBar.codexHome": emptyHome(t) });
  const extB = second.load("extension");
  assert.notEqual(extA, extB, "module cache is dropped between stubs");
  extB.activate(second.createContext());
  assert.equal(first.state.statusBarItems.length, 1);
  assert.equal(second.state.statusBarItems.length, 1);
  assert.equal(second.state.commands.size, 3);
  extB.deactivate();
});

test("restore() puts back the loader, timers, and module cache", (t) => {
  const Module = require("node:module");
  const before = { load: Module._load, setInterval: global.setInterval, clearInterval: global.clearInterval };
  const stub = createVscodeStub();
  stub.install();
  stub.load("statusBar");
  assert.notEqual(Module._load, before.load);
  stub.restore();
  assert.equal(Module._load, before.load);
  assert.equal(global.setInterval, before.setInterval);
  assert.equal(global.clearInterval, before.clearInterval);
  assert.throws(() => require("vscode"), /Cannot find module 'vscode'/);
  assert.equal(Object.keys(require.cache).some((k) => k.endsWith("out/statusBar.js")), false);
});
