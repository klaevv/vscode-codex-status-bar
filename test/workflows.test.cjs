// Structural policy check for .github/workflows/*.yml, parsed as real YAML.
// Rules: every external action is pinned to a 40-hex SHA with a release comment,
// checkout drops credentials, permissions are read-only unless allow-listed per
// workflow, every job has a timeout, and every npm install runs with
// --ignore-scripts. Duplicate keys, aliases and merge keys are rejected.
//
// Residual limits (shell is not parsed, only tokenized): variable expansion,
// subshells, `eval`, `bash -c "..."`, here-docs and scripts invoked from files
// are not analyzed; unsupported installers (yarn, pnpm, bun) are flagged for
// review instead. Any exception needs a named package, a reason and a test here.
// Changing this policy is a boundary change and needs maintainer sign-off.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const ROOT = path.join(__dirname, "..");
const WORKFLOWS = path.join(ROOT, ".github", "workflows");

// Per-workflow write scopes beyond contents: read. Anything else is a violation.
// scorecard.yml: exception to the read-only defaults, limited to that workflow;
// the Scorecard action needs id-token to publish results and security-events to
// upload SARIF. codeql.yml only uploads SARIF.
const WRITE_ALLOWLIST = {
  "codeql.yml": ["security-events"],
  "scorecard.yml": ["security-events", "id-token"],
};

const INSTALL_SUBCOMMANDS = new Set(["ci", "install", "i", "add", "install-test", "it", "install-ci-test", "cit", "update", "up"]);
const UNSUPPORTED_INSTALLERS = new Set(["yarn", "pnpm", "bun"]);

function tokenize(segment) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(segment))) tokens.push(m[1] ?? m[2] ?? m[3]);
  return tokens;
}

function commandsOf(script) {
  const joined = script
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n")
    .replace(/\\\r?\n/g, " ");
  return joined
    .split(/&&|\|\||[;|\n]/)
    .map(tokenize)
    .map((tokens) => {
      while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
      return tokens;
    })
    .filter((tokens) => tokens.length);
}

function checkRun(script, where) {
  const violations = [];
  for (const tokens of commandsOf(script)) {
    const [cmd, sub] = tokens;
    if (UNSUPPORTED_INSTALLERS.has(cmd) && !["run", "test"].includes(sub)) {
      violations.push(`${where}: unsupported installer '${cmd}' needs review`);
    }
    if (cmd !== "npm" || !INSTALL_SUBCOMMANDS.has(sub)) continue;
    let ignore = false;
    for (const flag of tokens.slice(2)) {
      if (flag === "--ignore-scripts" || flag === "--ignore-scripts=true") ignore = true;
      else if (flag === "--no-ignore-scripts" || flag === "--ignore-scripts=false") ignore = false;
    }
    if (!ignore) violations.push(`${where}: 'npm ${sub}' must end up with --ignore-scripts`);
  }
  return violations;
}

function isMap(node) {
  return YAML.isMap(node);
}

function get(node, key) {
  return isMap(node) ? node.get(key, true) : undefined;
}

function checkPermissions(node, where, allowed, violations) {
  if (!isMap(node)) {
    violations.push(`${where}: permissions must be a mapping`);
    return;
  }
  for (const pair of node.items) {
    const scope = String(pair.key.value);
    const value = pair.value && pair.value.value;
    if (value === "read" || value === "none") continue;
    if (value === "write" && allowed.includes(scope)) continue;
    violations.push(`${where}: permission '${scope}: ${value}' is not allowed`);
  }
}

// Returns an array of violation strings for one workflow's YAML text.
function checkWorkflow(text, name) {
  const violations = [];
  const doc = YAML.parseDocument(text, { uniqueKeys: true, merge: false });
  for (const err of doc.errors) violations.push(`${name}: YAML error: ${err.message.split("\n")[0]}`);
  if (doc.errors.length) return violations;

  YAML.visit(doc, {
    Alias() {
      violations.push(`${name}: aliases/anchors are not allowed`);
    },
    Pair(_, pair) {
      if (YAML.isScalar(pair.key) && pair.key.value === "<<") violations.push(`${name}: merge keys are not allowed`);
    },
  });

  const allowed = WRITE_ALLOWLIST[name] || [];
  const top = doc.contents;
  checkPermissions(get(top, "permissions"), `${name} permissions`, [], violations);

  const jobs = get(top, "jobs");
  if (!isMap(jobs) || !jobs.items.length) {
    violations.push(`${name}: no jobs`);
    return violations;
  }

  const concurrency = get(top, "concurrency");
  if (concurrency) {
    const cip = get(concurrency, "cancel-in-progress");
    const v = cip && cip.value;
    if (v !== undefined && v !== false && v !== "${{ github.event_name == 'pull_request' }}") {
      violations.push(`${name}: concurrency may only cancel pull_request runs`);
    }
  }

  for (const job of jobs.items) {
    const id = String(job.key.value);
    const where = `${name} job ${id}`;
    const timeout = get(job.value, "timeout-minutes");
    if (!timeout || typeof timeout.value !== "number") violations.push(`${where}: timeout-minutes missing`);
    const jobUses = get(job.value, "uses");
    if (jobUses && !/^[^@\s]+@[0-9a-f]{40}$/.test(String(jobUses.value))) {
      violations.push(`${where}: reusable workflow '${jobUses.value}' must be pinned to a 40-hex SHA`);
    }
    const perms = get(job.value, "permissions");
    if (perms) checkPermissions(perms, `${where} permissions`, allowed, violations);

    const steps = get(job.value, "steps");
    if (!YAML.isSeq(steps)) continue;
    steps.items.forEach((step, i) => {
      const at = `${where} step ${i + 1}`;
      const uses = get(step, "uses");
      if (uses) {
        const value = String(uses.value);
        const m = /^([^@\s]+)@([0-9a-f]{40})$/.exec(value);
        if (!m) violations.push(`${at}: '${value}' must be pinned to a 40-hex SHA`);
        else if (!/^\s*v\d+\.\d+\.\d+\s*$/.test(uses.comment || "")) {
          violations.push(`${at}: '${value}' needs a release comment like '# v1.2.3'`);
        }
        if (/^actions\/checkout$/.test(value.split("@")[0])) {
          const pc = get(get(step, "with"), "persist-credentials");
          if (!pc || pc.value !== false) violations.push(`${at}: checkout must set persist-credentials: false`);
        }
      }
      const run = get(step, "run");
      if (run) violations.push(...checkRun(String(run.value), at));
    });
  }
  return violations;
}

const SHA = "a".repeat(40);
const wrap = (steps, extra = "") =>
  `on: push\npermissions:\n  contents: read\n${extra}jobs:\n  j:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n${steps}`;

test("real workflows satisfy the policy", () => {
  const files = fs.readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(files.includes("ci.yml"));
  for (const file of files) {
    const violations = checkWorkflow(fs.readFileSync(path.join(WORKFLOWS, file), "utf8"), file);
    assert.deepEqual(violations, [], file);
  }
});

test("ci.yml runs three OSes and a separate dependency audit", () => {
  const doc = YAML.parse(fs.readFileSync(path.join(WORKFLOWS, "ci.yml"), "utf8"));
  assert.deepEqual(doc.jobs["compile-and-test"].strategy.matrix.os, ["ubuntu-latest", "macos-latest", "windows-latest"]);
  const runs = doc.jobs["dependency-audit"].steps.map((s) => s.run).filter(Boolean);
  assert.ok(runs.includes("npm audit --omit=dev"));
  assert.ok(runs.includes("npm audit signatures"));
});

test("fixtures: a compliant workflow passes", () => {
  const ok = wrap(
    `      - uses: actions/checkout@${SHA} # v7.0.1\n        with:\n          persist-credentials: false\n      - run: npm ci --ignore-scripts\n`,
  );
  assert.deepEqual(checkWorkflow(ok, "ok.yml"), []);
});

const bad = (name, yaml, pattern) =>
  test(`fixtures: rejects ${name}`, () => {
    const v = checkWorkflow(yaml, "bad.yml");
    assert.ok(v.some((m) => pattern.test(m)), `expected ${pattern}, got ${JSON.stringify(v)}`);
  });

bad("a tag pin", wrap(`      - uses: actions/setup-node@v7\n`), /40-hex/);
bad("a pin without a release comment", wrap(`      - uses: actions/setup-node@${SHA}\n`), /release comment/);
bad("a quoted hash that is not a comment", wrap(`      - uses: "actions/setup-node@${SHA} # v7.0.0"\n`), /40-hex/);
bad("flow-style steps with a tag pin", wrap(`      - {uses: actions/setup-node@v7}\n`), /40-hex/);
bad("checkout keeping credentials", wrap(`      - uses: actions/checkout@${SHA} # v7.0.1\n`), /persist-credentials/);
bad("npm ci without --ignore-scripts", wrap(`      - run: npm ci\n`), /ignore-scripts/);
bad("a later flag override", wrap(`      - run: npm ci --ignore-scripts --no-ignore-scripts\n`), /ignore-scripts/);
bad("an override via =false", wrap(`      - run: npm ci --ignore-scripts=false\n`), /ignore-scripts/);
bad("an unflagged install inside a multiline script", wrap(`      - run: |\n          echo hi\n          npm install \\\n            --save-dev foo\n`), /ignore-scripts/);
bad("an install after &&", wrap(`      - run: echo hi && npm i\n`), /ignore-scripts/);
bad("an env-prefixed install", wrap(`      - run: CI=1 npm ci\n`), /ignore-scripts/);
bad("an unsupported installer", wrap(`      - run: yarn install\n`), /unsupported installer/);
bad("a missing timeout", wrap(`      - run: echo\n`).replace("    timeout-minutes: 5\n", ""), /timeout/);
bad("missing top-level permissions", wrap(`      - run: echo\n`).replace("permissions:\n  contents: read\n", ""), /permissions must be a mapping/);
bad("a write scope", wrap(`      - run: echo\n`, "").replace("contents: read", "contents: write"), /not allowed/);
bad("a job-level write scope", wrap(`      - run: echo\n`).replace("    timeout-minutes: 5\n", "    timeout-minutes: 5\n    permissions:\n      id-token: write\n"), /id-token/);
bad("unconditional cancel-in-progress", wrap(`      - run: echo\n`, "concurrency:\n  group: g\n  cancel-in-progress: true\n"), /concurrency/);
bad("duplicate keys", wrap(`      - run: echo\n`).replace("on: push\n", "on: push\non: pull_request\n"), /YAML error/);
bad("aliases", wrap(`      - &a\n        run: echo\n      - *a\n`), /aliases/);
bad("merge keys", wrap(`      - run: echo\n`).replace("    timeout-minutes: 5\n", "    timeout-minutes: 5\n    <<: {foo: 1}\n"), /merge keys/);

test("fixtures: prose and comments mentioning npm are not commands", () => {
  const ok = wrap(
    `      - name: npm ci without flags is bad\n        run: |\n          # npm ci\n          echo "npm ci"\n          npm test\n`,
  );
  assert.deepEqual(checkWorkflow(ok, "ok.yml"), []);
});

const { mismatch, strykerVersions } = require("../scripts/checkStrykerVersions.cjs");

test("dependabot.yml pins schedules, cooldowns, prefixes, groups and ignores", () => {
  const raw = fs.readFileSync(path.join(ROOT, ".github", "dependabot.yml"), "utf8");
  const doc = YAML.parseDocument(raw, { uniqueKeys: true, merge: false });
  assert.deepEqual(doc.errors, []);
  const cfg = doc.toJS();
  assert.equal(cfg.version, 2);
  const [npm, actions] = cfg.updates;
  assert.equal(npm["package-ecosystem"], "npm");
  assert.equal(actions["package-ecosystem"], "github-actions");
  for (const u of cfg.updates) {
    assert.equal(u.schedule.interval, "weekly");
    assert.equal(u.cooldown["default-days"], 7);
  }
  assert.equal(npm["commit-message"].prefix, "chore(deps)");
  assert.equal(actions["commit-message"].prefix, "ci(deps)");
  // Group precedence is file order: specific groups before the catch-all.
  assert.deepEqual(Object.keys(npm.groups), ["oxlint", "stryker", "dev-dependencies"]);
  assert.deepEqual(npm.groups.oxlint.patterns, ["oxlint", "oxlint-tsgolint"]);
  assert.deepEqual(npm.groups.stryker.patterns, ["@stryker-mutator/*"]);
  assert.deepEqual(npm.groups.stryker["update-types"], ["major", "minor", "patch"]);
  assert.deepEqual(npm.groups["dev-dependencies"]["update-types"], ["minor", "patch"]);
  assert.deepEqual(actions.groups.actions["update-types"], ["minor", "patch"]);
  assert.deepEqual(npm.ignore, [
    { "dependency-name": "@types/vscode", "update-types": ["version-update:semver-minor", "version-update:semver-major"] },
    { "dependency-name": "@types/node", "update-types": ["version-update:semver-major"] },
  ]);
});

test("ci.yml rejects mismatched Stryker versions after install", () => {
  const doc = YAML.parse(fs.readFileSync(path.join(WORKFLOWS, "ci.yml"), "utf8"));
  const runs = doc.jobs["compile-and-test"].steps.map((s) => s.run);
  assert.ok(runs.includes("node scripts/checkStrykerVersions.cjs"));
});

test("Stryker version check: none installed or all equal pass, a lone bump fails", () => {
  assert.equal(mismatch({}), false);
  assert.equal(mismatch({ core: "9.0.0", runner: "9.0.0" }), false);
  assert.equal(mismatch({ core: "9.1.0", runner: "9.0.0" }), true);
  assert.deepEqual(strykerVersions(path.join(ROOT, "no-such-dir")), {});
});

const load = (file) => YAML.parse(fs.readFileSync(path.join(WORKFLOWS, file), "utf8"));

test("codeql.yml scans JavaScript/TypeScript and Actions from trusted triggers", () => {
  const wf = load("codeql.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["pull_request", "push", "schedule"]);
  assert.deepEqual(wf.on.push.branches, ["main"]);
  assert.deepEqual(wf.jobs.analyze.strategy.matrix.language, ["javascript-typescript", "actions"]);
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.deepEqual(wf.jobs.analyze.permissions, { contents: "read", "security-events": "write" });
});

test("scorecard.yml runs only from trusted triggers with minimal write scopes", () => {
  const wf = load("scorecard.yml");
  assert.deepEqual(Object.keys(wf.on).sort(), ["branch_protection_rule", "push", "schedule"]);
  assert.deepEqual(wf.on.push.branches, ["main"]);
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.deepEqual(wf.jobs.analysis.permissions, { contents: "read", "security-events": "write", "id-token": "write" });
});

test("only the allow-listed workflows hold write scopes, and ci.yml none", () => {
  for (const file of fs.readdirSync(WORKFLOWS)) {
    const wf = load(file);
    const writes = Object.values(wf.jobs).flatMap((j) => Object.entries(j.permissions || {}).filter(([, v]) => v === "write").map(([k]) => k));
    assert.deepEqual(writes.sort(), (WRITE_ALLOWLIST[file] || []).slice().sort(), file);
  }
});

module.exports = { checkWorkflow };

test("the repo is on one Node major: .nvmrc, engines, @types/node and CI agree", () => {
  const root = path.join(__dirname, "..");
  const major = fs.readFileSync(path.join(root, ".nvmrc"), "utf8").trim();
  assert.match(major, /^\d+$/, ".nvmrc must hold a bare major");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.engines.node, `>=${major}`);
  assert.ok(pkg.devDependencies["@types/node"].startsWith(`^${major}.`));
  const doc = YAML.parse(fs.readFileSync(path.join(WORKFLOWS, "ci.yml"), "utf8"));
  for (const [name, job] of Object.entries(doc.jobs)) {
    const setup = job.steps.find((s) => String(s.uses).startsWith("actions/setup-node@"));
    assert.ok(setup, `${name} sets up Node`);
    assert.equal(setup.with["node-version-file"], ".nvmrc", `${name} reads .nvmrc`);
    assert.equal(setup.with["node-version"], undefined, `${name} must not hardcode a version`);
  }
});

bad("cancel-in-progress that cancels everything but pull requests", wrap(`      - run: echo\n`, "concurrency:\n  group: g\n  cancel-in-progress: ${{ github.event_name != 'pull_request' }}\n"), /concurrency/);
bad("an unpinned reusable workflow", wrap(`      - run: echo\n`).replace("    runs-on: ubuntu-latest\n", "    uses: owner/repo/.github/workflows/w.yml@main\n"), /reusable workflow/);

test(".vscodeignore keeps repo tooling out of the packaged extension", () => {
  const lines = fs.readFileSync(path.join(ROOT, ".vscodeignore"), "utf8").split("\n").map((l) => l.trim());
  for (const entry of ["scripts/**", ".nvmrc", ".github/**", "test/**"]) assert.ok(lines.includes(entry), `${entry} must be ignored`);
});
