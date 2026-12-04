const assert = require("node:assert/strict");
const test = require("node:test");

// node --test runs each file in its own process, so no vscode stub is registered
// here; a future `vscode` import in the module under test would fail this load.
test("usageFormat loads in plain Node without a vscode module", () => {
  assert.throws(() => require("vscode"), /Cannot find module 'vscode'/);
  require("../out/usageFormat");
});

const f = require("../out/usageFormat");
const captured = new Date("2026-08-26T10:00:00Z");
const snap = (primary, secondary = null) => ({ rateLimits: { primary, secondary }, sourceFile: "/x/rollout-a.jsonl", capturedAt: captured });
const win = (used_percent, window_minutes, extra = {}) => ({ used_percent, window_minutes, ...extra });

test("labels windows by duration with slot fallback", () => {
  const label = (m, slot = "primary") => f.collectWindows({ [slot]: win(1, m) })[0].label;
  assert.equal(label(300), "5h");
  assert.equal(label(1440), "Day");
  assert.equal(label(10080), "Week");
  assert.equal(label(43200), "Month");
  assert.equal(label(525600), "Year");
  assert.equal(label(77), "Usage");
  assert.equal(label(77, "secondary"), "Secondary");
  assert.equal(label(undefined), "Usage");
});

test("formats percent and duration", () => {
  assert.equal(f.formatPercent(41.6), "42%");
  assert.equal(f.formatPercent(250), "100%");
  assert.equal(f.formatPercent(-3), "0%");
  assert.equal(f.formatPercent(NaN), "?%");
  assert.equal(f.formatDuration(0), "0m");
  assert.equal(f.formatDuration(59 * 60), "59m");
  assert.equal(f.formatDuration(3 * 3600 + 10 * 60), "3h 10m");
  assert.equal(f.formatDuration(2 * 86400 + 5 * 3600), "2d 5h");
});

test("severity thresholds at 75 and 90", () => {
  const sev = (p, q = 0) => f.usageSeverity(f.collectWindows({ primary: win(p, 300), secondary: win(q, 10080) }));
  assert.equal(f.usageSeverity([]), "none");
  assert.equal(sev(74.9), "none");
  assert.equal(sev(75), "warning");
  assert.equal(sev(89.9), "warning");
  assert.equal(sev(90), "error");
  assert.equal(sev(10, 95), "error");
});

test("severity treats missing or non-finite used_percent as none", () => {
  for (const used_percent of [null, undefined, NaN]) {
    assert.equal(f.usageSeverity([{ label: "x", window: { used_percent } }]), "none");
  }
});

test("status text, segments and legacy resets", () => {
  const s = snap(win(40, 300, { resets_in_seconds: 1e9 }), win(10, 10080, { resets_at: 1 }));
  const windows = f.collectWindows(s.rateLimits);
  const text = f.formatStatusText(windows, captured);
  assert.match(text, /^\$\(pulse\) Codex 5h 40% · \d+d \d+h \| Week 10% · 0m$/);
  assert.equal(f.formatStatusText([], captured), f.EMPTY_STATUS_TEXT);
  assert.match(f.formatSegment({ label: "5h", window: win(5, 300) }, captured), /^5h 5% · unknown$/);
});

test("tooltip markdown and picker details", () => {
  const s = snap(win(40, 300, { resets_at: 1_800_000_000 }));
  const md = f.renderTooltipMarkdown(s, f.collectWindows(s.rateLimits));
  const resetText = new Date(1_800_000_000_000).toLocaleString();
  assert.equal(md, `**Codex usage**\n\n**5h**: 40% · resets ${resetText}\n\n*Source: /x/rollout-a.jsonl*`);
  assert.match(f.renderTooltipMarkdown(snap(null), []), /No rate-limit windows reported/);

  assert.deepEqual(f.buildUsagePickItems(s), [
    { label: "$(pulse) 5h — 40%", detail: `Resets ${resetText} · captured ${captured.toLocaleString()}` },
  ]);
  assert.deepEqual(f.buildUsagePickItems(snap(null)), [
    { label: "$(pulse) Rate limits", detail: "No rate-limit windows reported by Codex." },
  ]);
});
