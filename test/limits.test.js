const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const limits = require("../out/limits");
const { readLatestSnapshot } = require("../out/reader");
const { createVscodeStub } = require("./helpers/vscode.cjs");

const manifest = require("../package.json").contributes.configuration.properties;

const cases = [
  ["undefined", undefined, "default"],
  ["null", null, "default"],
  ["string", "30", "default"],
  ["object", {}, "default"],
  ["NaN", NaN, "default"],
  ["Infinity", Infinity, "default"],
  ["-Infinity", -Infinity, "default"],
  ["negative", -5, "min"],
  ["zero", 0, "min"],
  ["huge", 1e12, "max"],
  ["max safe", Number.MAX_SAFE_INTEGER, "max"],
];

const specs = [
  ["refreshIntervalSeconds", "REFRESH_INTERVAL", "normalizeRefreshIntervalSeconds"],
  ["lookbackDays", "LOOKBACK_DAYS", "normalizeLookbackDays"],
];

for (const [key, boundsName, fnName] of specs) {
  const bounds = limits[boundsName];
  const normalize = limits[fnName];

  test(`${key}: manifest constraints match runtime bounds`, () => {
    const prop = manifest[`codexStatusBar.${key}`];
    assert.equal(prop.type, "integer");
    assert.equal(prop.default, bounds.default);
    assert.equal(prop.minimum, bounds.min);
    assert.equal(prop.maximum, bounds.max);
  });

  test(`${key}: valid values are preserved and fractions floored`, () => {
    for (const v of [bounds.min, bounds.default, bounds.max]) assert.equal(normalize(v), v);
    assert.equal(normalize(bounds.default + 0.9), bounds.default);
    assert.equal(normalize(bounds.min - 0.5), bounds.min);
  });

  for (const [label, input, expected] of cases) {
    test(`${key}: ${label} -> ${expected}`, () => {
      assert.equal(normalize(input), bounds[expected]);
    });
  }
}

test("timers are never scheduled outside the bounds, including after setting changes", (t) => {
  const stub = createVscodeStub({ config: { "codexStatusBar.codexHome": os.tmpdir() + "/nonexistent-codex" } });
  stub.install();
  t.after(() => stub.restore());
  const ext = stub.load("extension");
  ext.activate(stub.createContext());

  const { min, max, default: def } = limits.REFRESH_INTERVAL;
  const expectations = [
    [1e12, max],
    [-1, min],
    ["abc", def],
    [NaN, def],
    [12.7, 12],
    [min, min],
  ];
  for (const [input, seconds] of expectations) {
    stub.changeConfig({ "codexStatusBar.refreshIntervalSeconds": input });
    assert.deepEqual([...stub.state.timers].map((x) => x.ms), [seconds * 1000], String(input));
    for (const x of stub.state.timers) assert.ok(x.ms <= 2 ** 31 - 1);
  }
  ext.deactivate();
});

test("directory scan never exceeds the lookback limit", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-limits-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const real = fs.readdirSync;
  let calls = 0;
  fs.readdirSync = (...args) => {
    calls++;
    return real(...args);
  };
  t.after(() => {
    fs.readdirSync = real;
  });

  const now = new Date("2026-08-26T12:00:00.000Z");
  for (const [input, expectedDays] of [
    [1e9, limits.LOOKBACK_DAYS.max],
    [Infinity, limits.LOOKBACK_DAYS.default],
    [-3, limits.LOOKBACK_DAYS.min],
    [undefined, limits.LOOKBACK_DAYS.default],
    [2.9, 2],
  ]) {
    calls = 0;
    assert.equal(await readLatestSnapshot({ codexHome: root, lookbackDays: input, now }), null);
    assert.equal(calls, expectedDays, String(input));
  }
});
