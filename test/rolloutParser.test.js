const assert = require("node:assert/strict");
const test = require("node:test");

// node --test runs each file in its own process, so no vscode stub is registered
// here; a future `vscode` import in the module under test would fail this load.
test("parser loads in plain Node without a vscode module", () => {
  assert.throws(() => require("vscode"), /Cannot find module 'vscode'/);
  const parser = require("../out/rolloutParser");
  assert.equal(typeof parser.extractRateLimitEvent, "function");
});

const { extractRateLimitEvent, parseEventTimestamp, pickLatestEvent } = require("../out/rolloutParser");
const fallback = new Date("2026-01-01T00:00:00Z");
const rl = { primary: { used_percent: 10, window_minutes: 300 }, secondary: null };

test("supports wrapped and flat token_count events", () => {
  const wrapped = JSON.stringify({ timestamp: "2026-08-26T10:00:00Z", payload: { type: "token_count", rate_limits: rl } });
  const flat = JSON.stringify({ timestamp: "2026-08-26T10:00:00Z", type: "token_count", rate_limits: rl });
  for (const line of [wrapped, flat]) {
    const event = extractRateLimitEvent(line, fallback);
    assert.equal(event.capturedAt.toISOString(), "2026-08-26T10:00:00.000Z");
    assert.deepEqual(event.rateLimits, { primary: rl.primary, secondary: null });
  }
});

test("rejects malformed, other-type and empty rate-limit lines", () => {
  assert.equal(extractRateLimitEvent("{nope", fallback), null);
  assert.equal(extractRateLimitEvent(JSON.stringify({ payload: { type: "message" } }), fallback), null);
  assert.equal(extractRateLimitEvent(JSON.stringify({ type: "token_count", rate_limits: null }), fallback), null);
  assert.equal(extractRateLimitEvent(JSON.stringify({ type: "token_count", rate_limits: {} }), fallback), null);
});

test("falls back to the supplied time for missing or invalid timestamps", () => {
  for (const timestamp of [undefined, "garbage", {}]) {
    const line = JSON.stringify({ timestamp, type: "token_count", rate_limits: rl });
    assert.equal(extractRateLimitEvent(line, fallback).capturedAt, fallback);
  }
  assert.equal(parseEventTimestamp(0).getTime(), 0);
  assert.equal(parseEventTimestamp(null), null);
});

test("pickLatestEvent keeps the newer event and prefers later lines on ties", () => {
  const a = { rateLimits: rl, capturedAt: new Date(1000) };
  const b = { rateLimits: rl, capturedAt: new Date(1000) };
  const older = { rateLimits: rl, capturedAt: new Date(500) };
  assert.equal(pickLatestEvent(null, a), a);
  assert.equal(pickLatestEvent(a, null), a);
  assert.equal(pickLatestEvent(a, b), b);
  assert.equal(pickLatestEvent(a, older), a);
});
