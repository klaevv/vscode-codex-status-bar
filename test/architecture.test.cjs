// Best-effort tripwire for the boundaries in ARCHITECTURE.md, not a sandbox.
// It does NOT enforce: a write ban on the reader, which `vscode` APIs the shell
// calls, or obfuscated access (module.require, process.binding, aliasing
// globalThis). Review those by hand. Needs a compiled `out/`: run
// `npm run compile` first (`npm run check` does). To change a boundary, edit
// MODULES below; that is a boundary change and needs maintainer sign-off.
// Static checks parse src/ with the
// TypeScript parser (so renamed imports, `node:` prefixes, require(), dynamic
// import() and re-exports are all seen); behavioral checks run the real code
// with networking stubbed to throw. The checker itself is tested on inline
// fixtures below, so a rule that silently stops matching fails here.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { createVscodeStub } = require("./helpers/vscode.cjs");

const SRC = path.join(__dirname, "..", "src");

// Every file in src/ must be listed. `allowed` is the complete set of
// non-relative modules the file may import; relative imports must stay inside
// the same layer or go to core. Changing this map is a boundary change.
const CORE = { layer: "core", allowed: [] };
const MODULES = {
  coalescedTask: CORE,
  limits: CORE,
  reset: CORE,
  types: CORE,
  rolloutParser: CORE,
  usageFormat: CORE,
  reader: { layer: "shell", allowed: ["fs", "path", "os", "readline"] },
  statusBar: { layer: "shell", allowed: ["vscode"] },
  extension: { layer: "shell", allowed: ["vscode"] },
};

const DISK_MODULES = ["fs", "readline"];
const NETWORK_MODULES = ["http", "https", "http2", "net", "tls", "dgram", "dns", "inspector"];
const PROCESS_MODULES = ["child_process", "worker_threads", "cluster", "vm"];
const NETWORK_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"];
// Dynamic code lets a file reach anything the import rules forbid.
const DYNAMIC_CODE = ["eval", "Function"];
const GLOBAL_OBJECTS = ["globalThis", "global", "self", "window"];
// Builtins that are safe to construct while a module loads.
const LOAD_TIME_NEW = ["Map", "Set", "RegExp", "Date", "Error"];

/** Every TypeScript source under src/, as paths relative to src/ without extension. */
function listSources(dir = SRC, prefix = "") {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...listSources(path.join(dir, entry.name), `${prefix}${entry.name}/`));
    else if (/\.[cm]?ts$/.test(entry.name)) found.push(prefix + entry.name.replace(/\.[cm]?ts$/, ""));
  }
  return found.sort();
}

/** "node:fs/promises" -> "fs"; "./x" stays as is. */
function baseModule(specifier) {
  if (specifier.startsWith(".")) return specifier;
  return specifier.replace(/^node:/, "").split("/")[0];
}

function isCall(node, name) {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;
}

/** Everything the rules need to know about one source file. */
function analyze(text, fileName = "fixture.ts") {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2020, true);
  const imports = [];
  const globals = [];
  const sideEffects = [];

  const literal = (arg) => (arg && ts.isStringLiteralLike(arg) ? arg.text : "<dynamic>");

  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      imports.push(literal(node.moduleSpecifier));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      imports.push(literal(node.moduleReference.expression));
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      imports.push(literal(node.arguments[0]));
    } else if (isCall(node, "require")) {
      imports.push(literal(node.arguments[0]));
    } else if (ts.isImportTypeNode(node)) {
      imports.push(ts.isLiteralTypeNode(node.argument) ? literal(node.argument.literal) : "<dynamic>");
    }

    if (ts.isIdentifier(node) && NETWORK_GLOBALS.includes(node.text)) {
      const parent = node.parent;
      const isMemberName = ts.isPropertyAccessExpression(parent) && parent.name === node;
      const onGlobal =
        isMemberName && ts.isIdentifier(parent.expression) && GLOBAL_OBJECTS.includes(parent.expression.text);
      const isDeclaration =
        ts.isTypeReferenceNode(parent) ||
        ((ts.isPropertyAssignment(parent) ||
          ts.isPropertyDeclaration(parent) ||
          ts.isMethodDeclaration(parent) ||
          ts.isPropertySignature(parent)) &&
          parent.name === node);
      if ((!isMemberName || onGlobal) && !isDeclaration) globals.push(node.text);
    }
    if (ts.isIdentifier(node) && DYNAMIC_CODE.includes(node.text)) {
      const p = node.parent;
      if (!(ts.isPropertyAccessExpression(p) && p.name === node) && !ts.isTypeReferenceNode(p)) globals.push(node.text);
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      if (NETWORK_GLOBALS.includes(node.argumentExpression.text)) globals.push(node.argumentExpression.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  // Code that runs when the module loads: every top-level statement except
  // declarations that only define things. Function bodies and instance class
  // members run only when called, so they are skipped; static members,
  // heritage clauses, computed keys, decorators, enum and namespace bodies run
  // at load and are scanned.
  function scanLoadTime(node, where) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isClassLike(node)) {
      if ((ts.getDecorators(node) || []).length) sideEffects.push(`${where}: decorator`);
      for (const h of node.heritageClauses || []) scanLoadTime(h, where);
      for (const m of node.members) {
        if (m.name && ts.isComputedPropertyName(m.name)) scanLoadTime(m.name, where);
        if (ts.isClassStaticBlockDeclaration(m)) scanLoadTime(m.body, where);
        else if (ts.isPropertyDeclaration(m) && m.initializer && (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static)) {
          scanLoadTime(m.initializer, where);
        }
      }
      return;
    }
    if (ts.isCallExpression(node) && node.expression.kind !== ts.SyntaxKind.ImportKeyword && !isCall(node, "require")) {
      sideEffects.push(`${where}: call ${node.expression.getText(sf)}(...)`);
    }
    if (ts.isNewExpression(node) && !LOAD_TIME_NEW.includes(node.expression.getText(sf))) {
      sideEffects.push(`${where}: new ${node.expression.getText(sf)}(...)`);
    }
    if (ts.isTaggedTemplateExpression(node)) sideEffects.push(`${where}: tagged template`);
    if (ts.isAwaitExpression(node)) sideEffects.push(`${where}: top-level await`);
    ts.forEachChild(node, (child) => scanLoadTime(child, where));
  }
  const DEFINITION_ONLY = [
    ts.isImportDeclaration,
    ts.isImportEqualsDeclaration,
    ts.isExportDeclaration,
    ts.isInterfaceDeclaration,
    ts.isTypeAliasDeclaration,
    ts.isFunctionDeclaration,
  ];
  for (const stmt of sf.statements) {
    if (DEFINITION_ONLY.some((is) => is(stmt))) continue;
    const where = stmt.getText(sf).slice(0, 40);
    if (ts.isExpressionStatement(stmt)) sideEffects.push(`expression statement: ${stmt.getText(sf).slice(0, 60)}`);
    scanLoadTime(stmt, where);
  }
  return { imports, globals, sideEffects };
}

/** Rule violations for one module, given its analysis. */
function violations(name, info) {
  const spec = MODULES[name];
  const found = [];
  for (const raw of info.imports) {
    if (raw === "<dynamic>") {
      found.push(`${name}: import with a non-literal specifier`);
      continue;
    }
    const mod = baseModule(raw);
    if (mod.startsWith(".")) {
      // Modules live directly in src/, so a specifier is exactly "./<name>" (an optional .js is tolerated).
      const target = /^\.\/[A-Za-z0-9_]+(\.js)?$/.test(raw) ? raw.slice(2).replace(/\.js$/, "") : undefined;
      if (!target || !MODULES[target]) found.push(`${name}: imports unknown module ${raw} (add it to MODULES in test/architecture.test.cjs)`);
      else if (spec.layer === "core" && MODULES[target].layer !== "core") {
        found.push(`${name}: core must not import shell module ${raw}`);
      }
      continue;
    }
    if (NETWORK_MODULES.includes(mod)) found.push(`${name}: imports networking module ${mod}`);
    else if (PROCESS_MODULES.includes(mod)) found.push(`${name}: imports process module ${mod}`);
    else if (!spec.allowed.includes(mod)) {
      const why = DISK_MODULES.includes(mod) ? "disk access belongs to reader" : `not allowed for ${spec.layer}`;
      found.push(`${name}: imports ${mod} (${why})`);
    }
  }
  for (const g of info.globals) found.push(`${name}: uses ${g} (networking global or dynamic code)`);
  for (const s of info.sideEffects) found.push(`${name}: module-load side effect: ${s}`);
  return found;
}

// ---- the real source tree ----

test("every src file is classified and every classified file exists", () => {
  assert.deepEqual(
    listSources(),
    Object.keys(MODULES).sort(),
    "every file under src/ (subfolders included) must be classified in MODULES in test/architecture.test.cjs; that is a boundary change, see ARCHITECTURE.md",
  );
});

test("src respects the core/shell boundary and the no-network, no-exec rules", () => {
  const all = [];
  for (const name of Object.keys(MODULES)) {
    const text = fs.readFileSync(path.join(SRC, `${name}.ts`), "utf8");
    all.push(...violations(name, analyze(text, `${name}.ts`)));
  }
  assert.deepEqual(all, []);
});

test("only the reader touches disk", () => {
  for (const name of Object.keys(MODULES)) {
    if (name === "reader") continue;
    const { imports } = analyze(fs.readFileSync(path.join(SRC, `${name}.ts`), "utf8"));
    assert.deepEqual(
      imports.filter((i) => DISK_MODULES.includes(baseModule(i))),
      [],
      `${name} must not import fs or readline`,
    );
  }
});

// ---- the checker itself ----

function check(layer, source) {
  MODULES.fixture = layer === "core" ? CORE : { layer: "shell", allowed: ["vscode", "fs"] };
  try {
    return violations("fixture", analyze(source));
  } finally {
    delete MODULES.fixture;
  }
}

const FORBIDDEN_IN_CORE = {
  "plain import": `import * as fs from "fs";`,
  "renamed import": `import { readFileSync as r } from "fs";`,
  "node: prefix": `import fs from "node:fs";`,
  "subpath": `import { readFile } from "fs/promises";`,
  "vscode import": `import * as vscode from "vscode";`,
  "require call": `const x = require("fs");`,
  "dynamic import": `async function f() { return import("fs"); }`,
  "import equals": `import fs = require("fs");`,
  "re-export": `export { readFileSync } from "fs";`,
  "export star": `export * from "node:fs";`,
  "type import": `type T = import("fs").Stats;`,
  "non-literal require": `const m = "f" + "s"; const x = require(m);`,
  "non-literal import": `const m = "fs"; async function f() { return import(m); }`,
  "shell module from core": `import { readLatestSnapshot } from "./reader";`,
  "unknown module": `import { x } from "./nowhere";`,
};

for (const [label, source] of Object.entries(FORBIDDEN_IN_CORE)) {
  test(`checker rejects in core: ${label}`, () => {
    assert.ok(check("core", source).some((v) => /import|uses /.test(v)), source);
  });
}

test("checker accepts a clean core module", () => {
  assert.deepEqual(check("core", `import { Snapshot } from "./types";\nexport const A = 1;\nexport function f() { return new Date(); }`), []);
});

const FORBIDDEN_EVERYWHERE = {
  "http import": `import * as http from "http";`,
  "https with prefix": `import https from "node:https";`,
  "net require": `const net = require("net");`,
  "dns": `import dns = require("dns");`,
  "tls": `import "tls";`,
  "child_process": `import { exec } from "child_process";`,
  "worker_threads": `const w = require("node:worker_threads");`,
  "fetch call": `export async function f() { return fetch("x"); }`,
  "globalThis.fetch": `export const g = () => globalThis.fetch("x");`,
  "element access": `export const g = () => globalThis["fetch"]("x");`,
  "XMLHttpRequest": `export const x = () => new XMLHttpRequest();`,
  "WebSocket": `export const x = () => new WebSocket("x");`,
  "eval": `export const x = () => eval("1");`,
  "Function constructor": `export const x = () => new Function("return 1");`,
};

for (const [label, source] of Object.entries(FORBIDDEN_EVERYWHERE)) {
  test(`checker rejects in shell too: ${label}`, () => {
    assert.ok(check("shell", source).some((v) => /import|uses /.test(v)), source);
  });
}

test("checker allows what the shell is granted and rejects the rest", () => {
  assert.deepEqual(check("shell", `import * as vscode from "vscode";\nimport * as fs from "node:fs";`), []);
  assert.equal(check("shell", `import * as os from "os";`).length, 1);
  assert.deepEqual(check("shell", `const o = { fetch: 1 }; export const v = o.fetch;`), [], "property named fetch is not the global");
});

const LOAD_TIME_EFFECTS = {
  "registerCommand": `import * as vscode from "vscode"; vscode.commands.registerCommand("x", () => 1);`,
  "setInterval": `setInterval(() => 1, 10);`,
  "initializer call": `export const item = createStatusBarItem();`,
  "initializer in nested expression": `export const x = [1].map((v) => v)[0];`,
  "new in initializer": `export const w = new Worker();`,
  "top-level await": `export const x = await Promise.resolve(1);`,
  "bare expression": `console.log("loaded");`,
  "iife": `(() => { doIt(); })();`,
  "top-level if": `if (cond) { boot(); }`,
  "top-level try": `try { boot(); } catch {}`,
  "static field": `export class A { static t = boot(); }`,
  "static block": `export class A { static { boot(); } }`,
  "computed class key": `export class A { [boot()] = 1; }`,
  "class heritage": `export class A extends mk() {}`,
  "decorator": `declare function d(c: unknown): void; @d export class A {}`,
  "enum initializer": `export enum E { A = boot() }`,
  "namespace body": `export namespace N { boot(); }`,
  "tagged template": `export const t = tag\`x\`;`,
};

for (const [label, source] of Object.entries(LOAD_TIME_EFFECTS)) {
  test(`checker flags load-time side effect: ${label}`, () => {
    assert.ok(check("shell", source).some((v) => v.includes("side effect")), source);
  });
}

test("checker ignores code that only runs when called", () => {
  const source = `
    let current: number | undefined;
    export function activate() { setInterval(() => 1, 10); }
    class A { x = compute(); method() { return fetchIt(); } }
    export const re = /x/;
    export const m = new Map<string, number>();
  `;
  assert.deepEqual(check("shell", source), []);
});

// ---- behavior: nothing happens at load, nothing leaves the machine ----

const SAMPLE_EVENT = JSON.stringify({
  timestamp: "2026-08-26T09:00:00.000Z",
  type: "event_msg",
  payload: {
    type: "token_count",
    rate_limits: {
      primary: { used_percent: 42, window_minutes: 300, resets_at: 4102444800 },
      secondary: { used_percent: 10, window_minutes: 10080, resets_at: 4102444800 },
    },
  },
});

function makeCodexHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codex-arch-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const now = new Date();
  const dir = path.join(
    home,
    "sessions",
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  );
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "rollout-a.jsonl"), `${SAMPLE_EVENT}\n`);
  return home;
}

/** Makes every network entry point throw and records the attempt. */
function blockNetwork(t) {
  const attempts = [];
  const restore = [];
  const trap = (obj, key, label) => {
    if (typeof obj[key] !== "function") return;
    const original = obj[key];
    obj[key] = function () {
      attempts.push(label);
      throw new Error(`network blocked: ${label}`);
    };
    restore.push(() => {
      obj[key] = original;
    });
  };
  for (const mod of ["http", "https"]) {
    const m = require(`node:${mod}`);
    trap(m, "request", `${mod}.request`);
    trap(m, "get", `${mod}.get`);
  }
  const net = require("node:net");
  trap(net, "connect", "net.connect");
  trap(net, "createConnection", "net.createConnection");
  trap(net.Socket.prototype, "connect", "net.Socket#connect");
  const dns = require("node:dns");
  trap(dns, "lookup", "dns.lookup");
  trap(dns, "resolve", "dns.resolve");
  trap(require("node:tls"), "connect", "tls.connect");
  trap(require("node:dgram"), "createSocket", "dgram.createSocket");
  for (const fn of ["spawn", "exec", "execFile", "fork", "spawnSync", "execSync", "execFileSync"]) {
    trap(require("node:child_process"), fn, `child_process.${fn}`);
  }
  for (const fn of ["lookup", "resolve", "resolve4", "resolve6"]) trap(require("node:dns").promises, fn, `dns.promises.${fn}`);
  trap(globalThis, "fetch", "fetch");
  t.after(() => restore.reverse().forEach((r) => r()));
  return attempts;
}

const tick = () => new Promise((r) => setImmediate(r));

function requireCompiled() {
  assert.ok(fs.existsSync(path.join(__dirname, "..", "out", "extension.js")), "out/ is missing: run `npm run compile` first");
}

test("loading every module touches no host API and starts no timer", (t) => {
  requireCompiled();
  const stub = createVscodeStub();
  stub.install();
  t.after(() => stub.restore());
  for (const name of Object.keys(MODULES)) stub.load(name);
  assert.equal(stub.state.statusBarItems.length, 0);
  assert.equal(stub.state.commands.size, 0);
  assert.equal(stub.state.configListeners.length, 0);
  assert.equal(stub.state.timers.size, 0);
});

test("activate, refresh, show usage and reveal make no network or process call", async (t) => {
  requireCompiled();
  const attempts = blockNetwork(t);
  const home = makeCodexHome(t);
  const stub = createVscodeStub({ config: { "codexStatusBar.codexHome": home } });
  stub.install();
  t.after(() => stub.restore());
  const ext = stub.load("extension");
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => {
    console.error = originalError;
  });

  ext.activate(stub.createContext());
  for (let i = 0; i < 300 && !stub.state.statusBarItems[0].text; i++) await new Promise((r) => setTimeout(r, 10));
  const item = stub.state.statusBarItems[0];
  assert.match(item.text, /5h 42%/, "the first refresh did not finish within 3s, or the real reader produced no snapshot");

  await stub.vscode.commands.executeCommand("codexStatusBar.refresh");
  await stub.vscode.commands.executeCommand("codexStatusBar.showUsage");
  await stub.vscode.commands.executeCommand("codexStatusBar.openSessionsFolder");
  await tick();
  ext.deactivate();

  assert.deepEqual(attempts, []);
  assert.deepEqual(errors, []);
  // The only host command the extension itself issues is the OS reveal of the sessions folder.
  const hostCalls = stub.state.commandCalls.filter((c) => !c.id.startsWith("codexStatusBar."));
  assert.equal(hostCalls.length, 1);
  assert.equal(hostCalls[0].id, "revealFileInOS");
  assert.equal(hostCalls[0].args.length, 1);
  assert.equal(hostCalls[0].args[0].scheme, "file");
  assert.equal(hostCalls[0].args[0].fsPath, path.join(home, "sessions"));
  assert.equal(stub.state.quickPicks.length, 1);
});

test("rendered tooltip and picker contain no resource-loading or command content", async (t) => {
  requireCompiled();
  const home = makeCodexHome(t);
  const stub = createVscodeStub({ config: { "codexStatusBar.codexHome": home } });
  stub.install();
  t.after(() => stub.restore());
  const { readLatestSnapshot } = stub.load("reader");
  const { StatusBar, createUsageQuickPickItems } = stub.load("statusBar");
  const snapshot = await readLatestSnapshot({ codexHome: home, lookbackDays: 7 });
  assert.ok(snapshot, "fixture rollout is readable");

  const bar = new StatusBar();
  bar.update(snapshot);
  const populated = stub.state.statusBarItems[0].tooltip;
  bar.update(null);
  const empty = stub.state.statusBarItems[0].tooltip;
  const rendered = JSON.stringify([populated, empty, createUsageQuickPickItems(snapshot)]);
  for (const pattern of [/https?:\/\//i, /!\[/, /<img/i, /<script/i, /<iframe/i, /\]\(command:/i, /command:/i]) {
    assert.doesNotMatch(rendered, pattern, `rendered content must not match ${pattern}`);
  }
  for (const tip of [populated, empty]) {
    if (tip && typeof tip === "object") {
      assert.notEqual(tip.isTrusted, true, "tooltip must stay untrusted");
      assert.notEqual(tip.supportHtml, true, "tooltip must not render HTML");
    }
  }
  bar.dispose();
});
