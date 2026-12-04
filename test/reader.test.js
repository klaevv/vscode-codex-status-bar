const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { readLatestSnapshot, resolveSessionsDir } = require("../out/reader");
const { getReset } = require("../out/reset");

const fixturesDir = path.join(__dirname, "fixtures");

function createSessionHome(dayParts, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-status-test-"));
  const dayDir = path.join(root, "sessions", ...dayParts);
  fs.mkdirSync(dayDir, { recursive: true });

  for (const file of files) {
    const destination = path.join(dayDir, file.name);
    fs.copyFileSync(path.join(fixturesDir, file.fixture), destination);
    if (file.mtime) {
      const mtime = new Date(file.mtime);
      fs.utimesSync(destination, mtime, mtime);
    }
  }

  return root;
}

async function withTimezone(timezone, callback) {
  const previous = process.env.TZ;
  process.env.TZ = timezone;
  try {
    return await callback();
  } finally {
    if (previous === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previous;
    }
  }
}

function removeAfterTest(t, root) {
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
}

test("selects the newest event across concurrent session files", async (t) => {
  await withTimezone("UTC", async () => {
    const root = createSessionHome(["2026", "08", "26"], [
      {
        name: "rollout-newer-mtime.jsonl",
        fixture: "older-event.jsonl",
        mtime: "2026-08-26T11:00:00.000Z",
      },
      {
        name: "rollout-newer-event.jsonl",
        fixture: "newer-event.jsonl",
        mtime: "2026-08-26T10:00:00.000Z",
      },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 1,
      now: new Date("2026-08-26T12:00:00.000Z"),
    });

    assert.ok(snapshot);
    assert.equal(path.basename(snapshot.sourceFile), "rollout-newer-event.jsonl");
    assert.equal(snapshot.capturedAt.toISOString(), "2026-08-26T09:00:00.000Z");
    assert.equal(snapshot.rateLimits.primary.used_percent, 20);
  });
});

test("selects the newest event even when its file mtime is older (restored file)", async (t) => {
  await withTimezone("UTC", async () => {
    const root = createSessionHome(["2026", "08", "26"], [
      {
        name: "rollout-a-newer-mtime.jsonl",
        fixture: "older-event.jsonl",
        mtime: "2026-08-26T11:00:00.000Z",
      },
      {
        name: "rollout-b-restored.jsonl",
        fixture: "newer-event.jsonl",
        mtime: "2026-08-26T07:00:00.000Z",
      },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 1,
      now: new Date("2026-08-26T12:00:00.000Z"),
    });

    assert.ok(snapshot);
    assert.equal(path.basename(snapshot.sourceFile), "rollout-b-restored.jsonl");
    assert.equal(snapshot.capturedAt.toISOString(), "2026-08-26T09:00:00.000Z");
  });
});

test("breaks event-time ties deterministically by mtime then path", async (t) => {
  await withTimezone("UTC", async () => {
    const root = createSessionHome(["2026", "08", "26"], [
      { name: "rollout-b.jsonl", fixture: "newer-event.jsonl", mtime: "2026-08-26T10:00:00.000Z" },
      { name: "rollout-a.jsonl", fixture: "newer-event.jsonl", mtime: "2026-08-26T10:00:00.000Z" },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 1,
      now: new Date("2026-08-26T12:00:00.000Z"),
    });

    assert.equal(path.basename(snapshot.sourceFile), "rollout-a.jsonl");
  });
});

test("uses local session dates ahead of UTC", async (t) => {
  await withTimezone("Pacific/Kiritimati", async () => {
    const root = createSessionHome(["2026", "08", "27"], [
      { name: "rollout-positive-offset.jsonl", fixture: "positive-offset.jsonl" },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 1,
      now: new Date("2026-08-26T10:30:00.000Z"),
    });

    assert.ok(snapshot);
    assert.equal(path.basename(snapshot.sourceFile), "rollout-positive-offset.jsonl");
  });
});

test("uses local session dates behind UTC", async (t) => {
  await withTimezone("America/Los_Angeles", async () => {
    const root = createSessionHome(["2026", "08", "26"], [
      { name: "rollout-negative-offset.jsonl", fixture: "negative-offset.jsonl" },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 1,
      now: new Date("2026-08-27T06:30:00.000Z"),
    });

    assert.ok(snapshot);
    assert.equal(path.basename(snapshot.sourceFile), "rollout-negative-offset.jsonl");
  });
});

test("walks local calendar days across a daylight-saving transition", async (t) => {
  await withTimezone("America/New_York", async () => {
    const root = createSessionHome(["2026", "03", "08"], [
      { name: "rollout-dst.jsonl", fixture: "dst-previous-day.jsonl" },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 2,
      now: new Date("2026-03-09T04:30:00.000Z"),
    });

    assert.ok(snapshot);
    assert.equal(path.basename(snapshot.sourceFile), "rollout-dst.jsonl");
  });
});

test("calculates legacy reset times from the event timestamp", async (t) => {
  await withTimezone("UTC", async () => {
    const root = createSessionHome(["2026", "08", "26"], [
      {
        name: "rollout-legacy.jsonl",
        fixture: "legacy-reset.jsonl",
        mtime: "2026-08-26T12:00:00.000Z",
      },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 1,
      now: new Date("2026-08-26T12:30:00.000Z"),
    });

    assert.ok(snapshot);
    assert.equal(snapshot.capturedAt.toISOString(), "2026-08-26T09:00:00.000Z");
    const reset = getReset(
      snapshot.rateLimits.primary,
      snapshot.capturedAt,
      new Date("2026-08-26T09:30:00.000Z"),
    );
    assert.ok(reset);
    assert.equal(reset.resetAt.toISOString(), "2026-08-26T10:00:00.000Z");
    assert.equal(reset.secondsRemaining, 1800);
  });
});

test("skips malformed and unsupported JSONL records", async (t) => {
  await withTimezone("UTC", async () => {
    const root = createSessionHome(["2026", "08", "26"], [
      {
        name: "rollout-invalid-only.jsonl",
        fixture: "invalid-only.jsonl",
        mtime: "2026-08-26T11:00:00.000Z",
      },
      {
        name: "rollout-mixed.jsonl",
        fixture: "malformed-mixed.jsonl",
        mtime: "2026-08-26T10:00:00.000Z",
      },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 1,
      now: new Date("2026-08-26T12:00:00.000Z"),
    });

    assert.ok(snapshot);
    assert.equal(path.basename(snapshot.sourceFile), "rollout-mixed.jsonl");
    assert.equal(snapshot.rateLimits.primary.used_percent, 35);
  });
});

test("returns null when no file contains a supported rate-limit record", async (t) => {
  await withTimezone("UTC", async () => {
    const root = createSessionHome(["2026", "08", "26"], [
      { name: "rollout-invalid-only.jsonl", fixture: "invalid-only.jsonl" },
    ]);
    removeAfterTest(t, root);

    const snapshot = await readLatestSnapshot({
      codexHome: root,
      lookbackDays: 1,
      now: new Date("2026-08-26T12:00:00.000Z"),
    });

    assert.equal(snapshot, null);
  });
});

test("falls back to file mtime when an event timestamp is missing or invalid", async (t) => {
  await withTimezone("UTC", async () => {
    const cases = [
      ["invalid-timestamp.jsonl", "2026-08-26T11:45:00.000Z"],
      ["missing-timestamp.jsonl", "2026-08-26T11:50:00.000Z"],
    ];

    for (const [fixture, mtime] of cases) {
      const root = createSessionHome(["2026", "08", "26"], [
        { name: `rollout-${fixture}`, fixture, mtime },
      ]);
      removeAfterTest(t, root);

      const snapshot = await readLatestSnapshot({
        codexHome: root,
        lookbackDays: 1,
        now: new Date("2026-08-26T12:00:00.000Z"),
      });

      assert.ok(snapshot);
      assert.equal(snapshot.capturedAt.toISOString(), mtime);
    }
  });
});

test("resolves native absolute paths and home-relative paths on POSIX and Windows", () => {
  const posixHome = "/Users/example";
  const windowsHome = String.raw`C:\Users\example`;

  assert.equal(resolveSessionsDir(undefined, path.posix, posixHome), "/Users/example/.codex/sessions");
  assert.equal(resolveSessionsDir("  ", path.win32, windowsHome), String.raw`C:\Users\example\.codex\sessions`);
  assert.equal(resolveSessionsDir("~/.custom", path.posix, posixHome), "/Users/example/.custom/sessions");
  assert.equal(resolveSessionsDir(String.raw`~\.custom`, path.win32, windowsHome), String.raw`C:\Users\example\.custom\sessions`);
  assert.equal(resolveSessionsDir("~", path.posix, posixHome), "/Users/example/sessions");
  assert.equal(resolveSessionsDir("/codex home", path.posix, posixHome), "/codex home/sessions");
  assert.equal(resolveSessionsDir("D:/codex home", path.win32, windowsHome), String.raw`D:\codex home\sessions`);
});

test("null and undefined fall back to the default home", () => {
  for (const input of [null, undefined]) {
    assert.equal(resolveSessionsDir(input, path.posix, "/home/example"), "/home/example/.codex/sessions");
  }
  assert.equal(resolveSessionsDir(0, path.posix, "/home/example"), undefined);
});

test("trims surrounding whitespace from the configured home", () => {
  assert.equal(resolveSessionsDir("/codex ", path.posix, "/home/example"), "/codex/sessions");
  assert.equal(resolveSessionsDir("\n~/.custom\t", path.posix, "/home/example"), "/home/example/.custom/sessions");
  assert.equal(resolveSessionsDir(" ./relative", path.posix, "/home/example"), undefined);
});

test("rejects ambiguous and remote path syntax on POSIX and Windows", () => {
  for (const [pathApi, userHome] of [[path.posix, "/home/example"], [path.win32, "C:/Users/example"]]) {
    for (const input of [
      "//example.invalid/share",
      "file://example.invalid/share",
      "vscode-remote://example.invalid/home",
      String.raw`\\example.invalid\share`,
      String.raw`\\?\UNC\example.invalid\share`,
      String.raw`\\.\C:\codex`,
      String.raw`/\example.invalid/share`,
      " ./relative",
      "relative",
      "C:relative",
      "~another-user",
      "/has\0nul",
      0,
      {},
    ]) {
      assert.equal(resolveSessionsDir(input, pathApi, userHome), undefined, JSON.stringify(input));
    }
  }
  assert.equal(resolveSessionsDir(String.raw`/dir/../\example.invalid/share`, path.posix, "/home/example"), undefined);
  assert.equal(resolveSessionsDir("/rooted", path.win32, "C:/Users/example"), undefined);
  assert.equal(resolveSessionsDir("D:/absolute", path.posix, "/home/example"), undefined);
});

test("rejects a network home directory before default or tilde expansion", () => {
  for (const setting of [undefined, "~/.custom"]) {
    assert.equal(resolveSessionsDir(setting, path.posix, "//example.invalid/share"), undefined);
    assert.equal(resolveSessionsDir(setting, path.win32, "//example.invalid/share"), undefined);
  }
});

test("an unreadable rollout is skipped and the readable ones still produce a snapshot (#65)", async (t) => {
  const root = createSessionHome(["2026", "08", "26"], [
    { name: "rollout-readable.jsonl", fixture: "older-event.jsonl", mtime: "2026-08-26T10:00:00.000Z" },
    { name: "rollout-locked.jsonl", fixture: "newer-event.jsonl", mtime: "2026-08-26T11:00:00.000Z" },
  ]);
  const locked = path.join(root, "sessions", "2026", "08", "26", "rollout-locked.jsonl");
  fs.chmodSync(locked, 0o000);
  t.after(() => {
    fs.chmodSync(locked, 0o644);
    fs.rmSync(root, { recursive: true, force: true });
  });
  try {
    fs.readFileSync(locked);
    t.skip("permissions are not enforced here (root or Windows)");
    return;
  } catch {
    // unreadable, as the test needs
  }

  await withTimezone("UTC", async () => {
    const snapshot = await readLatestSnapshot({ codexHome: root, lookbackDays: 7, now: new Date("2026-08-26T12:00:00.000Z") });
    assert.ok(snapshot, "the readable file is still used");
    assert.match(snapshot.sourceFile, /rollout-readable\.jsonl$/);
  });
});

test("when every rollout is unreadable the read resolves to null instead of rejecting (#65)", async (t) => {
  const root = createSessionHome(["2026", "08", "26"], [
    { name: "rollout-locked.jsonl", fixture: "newer-event.jsonl", mtime: "2026-08-26T11:00:00.000Z" },
  ]);
  const locked = path.join(root, "sessions", "2026", "08", "26", "rollout-locked.jsonl");
  fs.chmodSync(locked, 0o000);
  t.after(() => {
    fs.chmodSync(locked, 0o644);
    fs.rmSync(root, { recursive: true, force: true });
  });
  try {
    fs.readFileSync(locked);
    t.skip("permissions are not enforced here (root or Windows)");
    return;
  } catch {
    // unreadable, as the test needs
  }
  const snapshot = await readLatestSnapshot({ codexHome: root, lookbackDays: 7, now: new Date("2026-08-26T12:00:00.000Z") });
  assert.equal(snapshot, null);
});
