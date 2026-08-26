const assert = require("node:assert/strict");
const test = require("node:test");
const { createCoalescedRunner } = require("../out/coalescedTask");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("coalesces overlapping requests into one serialized follow-up", async () => {
  const gates = [];
  const applied = [];
  let desired = 1;
  let active = 0;
  let maxActive = 0;

  const run = createCoalescedRunner(async () => {
    const value = desired;
    const gate = deferred();
    gates.push(gate);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await gate.promise;
    applied.push(value);
    active -= 1;
  });

  const first = run();
  desired = 2;
  const second = run();
  const third = run();

  assert.equal(gates.length, 1);
  gates[0].resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gates.length, 2);
  gates[1].resolve();

  await Promise.all([first, second, third]);
  assert.equal(maxActive, 1);
  assert.equal(gates.length, 2);
  assert.deepEqual(applied, [1, 2]);
});

test("accepts new work after a failed run", async () => {
  let attempts = 0;
  const run = createCoalescedRunner(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("expected failure");
  });

  await assert.rejects(run(), /expected failure/);
  await run();
  assert.equal(attempts, 2);
});
