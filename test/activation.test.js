const assert = require("node:assert/strict");
const test = require("node:test");
const { createVscodeStub } = require("./helpers/vscode.cjs");

const HOME_KEY = "codexStatusBar.codexHome";

function snapshot(percent, file = "/tmp/rollout-x.jsonl") {
  return {
    rateLimits: { primary: { used_percent: percent, window_minutes: 300, resets_at: 4102444800 }, secondary: null },
    sourceFile: file,
    capturedAt: new Date("2026-08-26T09:00:00.000Z"),
  };
}

// Replaces readLatestSnapshot with reads the test completes by hand.
function setup(t, config = {}) {
  const stub = createVscodeStub({ config: { [HOME_KEY]: "/root-a", ...config } });
  stub.install();
  t.after(() => stub.restore());
  const reader = stub.load("reader");
  const reads = [];
  reader.readLatestSnapshot = (opts) =>
    new Promise((resolve, reject) => reads.push({ opts, resolve, reject }));
  const ext = stub.load("extension");
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => {
    console.error = originalError;
  });
  return { stub, ext, reads, errors };
}

const tick = () => new Promise((r) => setImmediate(r));

test("a read finishing after deactivation updates nothing and logs nothing", async (t) => {
  const { stub, ext, reads, errors } = setup(t);
  ext.activate(stub.createContext());
  const item = stub.state.statusBarItems[0];
  ext.deactivate();

  reads[0].resolve(snapshot(50));
  await tick();
  assert.equal(item.text, "");
  assert.equal(errors.length, 0);

  // failure completion too
  const second = setup(t);
  second.ext.activate(second.stub.createContext());
  second.ext.deactivate();
  second.reads[0].reject(new Error("late"));
  await tick();
  assert.equal(second.errors.length, 0);
});

test("a read from the previous rollout root is discarded after a settings change", async (t) => {
  const { stub, ext, reads, errors } = setup(t);
  ext.activate(stub.createContext());
  const item = stub.state.statusBarItems[0];

  stub.changeConfig({ [HOME_KEY]: "/root-b" });
  reads[0].resolve(snapshot(90, "/root-a/x"));
  await tick();
  assert.equal(item.text, "", "stale result from root A must not reach the UI");

  assert.equal(reads.length, 2, "the new setting triggers a fresh read");
  assert.equal(reads[1].opts.codexHome, "/root-b");
  reads[1].resolve(snapshot(10, "/root-b/x"));
  await tick();
  assert.match(item.text, /5h 10%/);

  // a stale failure is silent as well
  stub.changeConfig({ [HOME_KEY]: "/root-c" });
  stub.changeConfig({ [HOME_KEY]: "/root-d" });
  reads[2].reject(new Error("old root failed"));
  await tick();
  assert.equal(errors.length, 0);
});

test("Show Usage cannot reveal a previous snapshot after a settings change", async (t) => {
  const { stub, ext, reads } = setup(t);
  ext.activate(stub.createContext());
  reads[0].resolve(snapshot(40));
  await tick();
  await stub.vscode.commands.executeCommand("codexStatusBar.showUsage");
  assert.equal(stub.state.quickPicks.length, 1);

  stub.changeConfig({ [HOME_KEY]: "/root-b" });
  await stub.vscode.commands.executeCommand("codexStatusBar.showUsage");
  assert.equal(stub.state.quickPicks.length, 1, "no quick pick from the old snapshot");
  assert.match(stub.state.messages[0], /No Codex rollout files found/);
});

test("a re-activation does not inherit the previous snapshot, timer or UI", async (t) => {
  const { stub, ext, reads } = setup(t);
  const contextA = stub.createContext();
  ext.activate(contextA);
  reads[0].resolve(snapshot(40));
  await tick();
  const itemA = stub.state.statusBarItems[0];

  ext.activate(stub.createContext()); // no deactivate in between
  assert.equal(itemA.disposed, true);
  assert.equal(stub.state.timers.size, 1);

  // stale read from activation A is discarded
  await stub.vscode.commands.executeCommand("codexStatusBar.showUsage");
  assert.equal(stub.state.quickPicks.length, 0);
  assert.equal(stub.state.messages.length, 1);

  ext.deactivate();
  assert.equal(stub.state.statusBarItems[1].disposed, true);
  assert.equal(stub.state.timers.size, 0);
});

test("repeated activate/deactivate clears every timer and disposes every item", (t) => {
  const { stub, ext } = setup(t);
  for (let i = 0; i < 3; i++) {
    ext.activate(stub.createContext());
    assert.equal(stub.state.timers.size, 1);
    ext.deactivate();
    assert.equal(stub.state.timers.size, 0);
  }
  assert.equal(stub.state.statusBarItems.length, 3);
  assert.ok(stub.state.statusBarItems.every((i) => i.disposed));
});

test("independent follow-up requests still coalesce", async (t) => {
  const { stub, ext, reads } = setup(t);
  ext.activate(stub.createContext());
  const run = () => stub.vscode.commands.executeCommand("codexStatusBar.refresh");
  const a = run();
  const b = run();
  const c = run();
  assert.equal(reads.length, 1, "in-flight read is shared");
  reads[0].resolve(snapshot(10));
  await tick();
  assert.equal(reads.length, 2, "queued requests collapse into one follow-up read");
  reads[1].resolve(snapshot(20));
  await Promise.all([a, b, c]);
  assert.match(stub.state.statusBarItems[0].text, /5h 20%/);
});
