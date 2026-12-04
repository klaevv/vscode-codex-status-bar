#!/usr/bin/env node
"use strict";

// A seatbelt, not a boundary (AGENTS.md): extend it for spellings agents use by
// accident, not to chase evasion. It matches command text only. Functions,
// aliases, variables, `source`d files and scripts are not understood; branch
// protection, rulesets and environments enforce repository permissions.
//
// Fails closed: input it cannot read and any internal error produce a deny.

const { execFileSync } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");

const REASONS = {
  publish: "Publishing and release tags belong to the maintainer. Ask the maintainer. (Standalone --help is allowed.)",
  merge: "The maintainer merges pull requests. Report that the PR is ready instead.",
  force: "Force pushes and remote deletions rewrite shared history. Push a new commit instead.",
  main: "main changes only through a merged pull request. Push a feature branch and open a PR. If the branch could not be determined, name it: git push -u origin <branch>.",
  settings: "This changes repository settings, releases, secrets, or workflows, which the maintainer owns. Confirm with them first.",
};
const DENIED = new Set(["publish", "merge", "force", "main"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

function parse(command) {
  const pipelines = [[]];
  const heredocs = []; // { pipeline, delimiter, strip, literal }
  let words = [];
  let word = null;
  let i = 0;

  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) pipelines[pipelines.length - 1].push(words);
    words = [];
  };
  const endPipeline = () => {
    endCommand();
    if (pipelines[pipelines.length - 1].length > 0) pipelines.push([]);
  };
  const here = () => pipelines[pipelines.length - 1];
  const addNested = (code) => (here().nested ??= []).push(code);
  // A subshell marker: classify() restores cwd and branches when it closes.
  const scope = (kind) => {
    endPipeline();
    pipelines.splice(pipelines.length - 1, 0, Object.assign([], { scope: kind }));
  };
  const append = (text) => {
    word = (word ?? "") + text;
  };
  const closeParen = (open) => {
    let depth = 0;
    for (let j = open; j < command.length; j++) {
      if (command[j] === "(") depth++;
      else if (command[j] === ")" && --depth === 0) return j + 1;
    }
    return command.length;
  };
  const substitution = () => {
    if (command.startsWith("$(", i)) {
      const end = closeParen(i + 1);
      addNested(command.slice(i + 2, end - 1));
      append(command.slice(i, end));
      i = end;
      return true;
    }
    if (command[i] === "`") {
      const end = command.indexOf("`", i + 1);
      const stop = end < 0 ? command.length : end;
      addNested(command.slice(i + 1, stop));
      append(command.slice(i, stop + 1));
      i = stop + 1;
      return true;
    }
    return false;
  };
  const readHeredocBodies = () => {
    while (heredocs.length > 0) {
      const { pipeline, delimiter, strip, literal } = heredocs.shift();
      const lines = [];
      while (i < command.length) {
        const end = command.indexOf("\n", i);
        const stop = end < 0 ? command.length : end;
        const line = command.slice(i, stop);
        i = stop + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === delimiter) break;
        lines.push(line);
      }
      // An unquoted delimiter lets the shell expand substitutions in the body.
      if (!literal) (pipeline.nested ??= []).push(...substitutionsIn(lines.join("\n")));
      pipeline.body = (pipeline.body ?? []).concat(lines);
    }
  };

  while (i < command.length) {
    const c = command[i];
    if (c === "\\") {
      if (command[i + 1] !== "\n") append(command[i + 1] ?? "");
      i += 2;
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end < 0 ? command.length : end;
      append(command.slice(i + 1, stop));
      i = stop + 1;
    } else if (c === '"') {
      append("");
      for (i++; i < command.length && command[i] !== '"';) {
        if (command[i] === "\\" && i + 1 < command.length) {
          append(command[i + 1]);
          i += 2;
        } else if (!substitution()) {
          append(command[i++]);
        }
      }
      i++;
    } else if (substitution()) {
      continue;
    } else if (command.startsWith("<<<", i)) {
      endWord();
      i += 3;
    } else if (command.startsWith("<<", i)) {
      endWord();
      const match = /^<<(-?)\s*(["']?)([^\s"'<>;&|()]+)\2/.exec(command.slice(i));
      if (match) {
        heredocs.push({ pipeline: pipelines[pipelines.length - 1], delimiter: match[3], strip: match[1] === "-", literal: match[2] !== "" });
        i += match[0].length;
      } else {
        i += 2;
      }
    } else if (c === ">" || c === "<") {
      // A redirection: drop a leading fd number and the target word.
      if (word !== null && /^\d+$/.test(word)) word = null;
      endWord();
      const match = /^[<>]+&?-?\s*/.exec(command.slice(i));
      i += match[0].length;
      const target = /^[^\s;&|()<>]*/.exec(command.slice(i));
      i += target[0].length;
    } else if (c === "\n") {
      endPipeline();
      i++;
      readHeredocBodies();
    } else if (c === "|" && command[i + 1] !== "|") {
      endCommand();
      i += command[i + 1] === "&" ? 2 : 1;
    } else if (c === "(" || c === ")") {
      scope(c === "(" ? "open" : "close");
      i++;
    } else if (c === ";" || c === "&" || c === "|") {
      endPipeline();
      i += command.startsWith("&&", i) || command.startsWith("||", i) ? 2 : 1;
    } else if (c === "#" && word === null) {
      // A comment runs to the end of the line; its quotes are not quotes.
      while (i < command.length && command[i] !== "\n") i++;
    } else if (c === " " || c === "\t") {
      endWord();
      i++;
    } else {
      append(c);
      i++;
    }
  }
  endPipeline();
  for (const pipeline of pipelines) {
    if (pipeline.body && pipeline.some((words) => SHELLS.has(program(programWords(words))))) {
      (pipeline.nested ??= []).push(pipeline.body.join("\n"));
    }
  }
  return { pipelines: pipelines.filter((pipeline) => pipeline.length > 0 || pipeline.scope) };
}

function substitutionsIn(text) {
  const found = [];
  for (const match of text.matchAll(/\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/g)) found.push(match[1] ?? match[2]);
  return found;
}

const program = (words) => {
  const name = path.posix.basename(words[0] ?? "");
  return name.replace(/^(@vscode\/)?(vsce|ovsx)@.*$/, "$2");
};

const OPTIONS_WITH_SEPARATE_VALUE = {
  env: ["-u", "-C", "-S"],
  nice: ["-n"],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  stdbuf: ["-i", "-o", "-e"],
  sudo: ["-u", "-g", "-C", "-D", "-h", "-p"],
  xargs: ["-I", "-n", "-P", "-L", "-d", "-E", "-s"],
  npx: ["-p", "--package", "-c", "--call"],
  git: ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"],
  npm: ["-w", "--workspace", "--prefix", "-C"],
  pnpm: ["-C", "--dir", "--filter", "-F", "-w", "--workspace"],
  yarn: ["--cwd", "--filter"],
  gh: ["-R", "--repo", "--hostname"],
  push: ["-o", "--push-option", "--repo", "--receive-pack", "--exec"],
  api: ["-X", "--method", "-H", "--header", "-f", "-F", "--field", "--raw-field", "--input", "-q", "--jq", "-t", "--template", "--hostname", "-p", "--preview", "--cache"],
};

function skipOptions(words, start, owner) {
  const values = new Set(OPTIONS_WITH_SEPARATE_VALUE[owner] ?? []);
  let i = start;
  while (i < words.length && words[i].startsWith("-") && words[i] !== "-") {
    if (words[i] === "--") return i + 1;
    i += values.has(words[i]) ? 2 : 1;
  }
  return i;
}

const KEYWORDS_BEFORE_COMMAND = new Set(["if", "then", "else", "elif", "while", "until", "do", "{", "!"]);
const WRAPPERS = new Set(["env", "command", "builtin", "exec", "nohup", "time", "nice", "sudo", "timeout", "stdbuf", "xargs"]);
const RUNNERS = { npx: 0, pnpx: 0, bunx: 0, npm: ["exec", "x"], pnpm: ["dlx", "exec"], yarn: ["dlx", "exec"] };

function programWords(words) {
  let rest = words;
  for (;;) {
    while (rest.length > 0 && (KEYWORDS_BEFORE_COMMAND.has(rest[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]))) rest = rest.slice(1);
    const name = program(rest);
    if (WRAPPERS.has(name)) {
      let i = skipOptions(rest, 1, name);
      if (name === "timeout") i++; // the duration
      rest = rest.slice(i);
    } else if (name in RUNNERS) {
      const verbs = RUNNERS[name];
      if (verbs === 0) {
        rest = rest.slice(skipOptions(rest, 1, "npx"));
      } else {
        const i = skipOptions(rest, 1, name);
        if (!verbs.includes(rest[i])) return rest;
        rest = rest.slice(skipOptions(rest, i + 1, "npx"));
      }
    } else {
      return rest;
    }
  }
}

// Standalone help is the only publishing spelling that is allowed: these CLIs
// print usage for --help/-h and do nothing else. Script names (publish:*),
// `run publish`, bun and Yarn classic `yarn publish` are not guaranteed to.
const HELP_SAFE = new Set(["vsce", "ovsx", "npm", "pnpm"]);
const isHelp = (rest) => rest.length === 1 && (rest[0] === "--help" || rest[0] === "-h");

function publish(name, words) {
  let at; // index of the publish verb
  let helpSafe = false;
  if (name === "vsce" || name === "ovsx") {
    const i = skipOptions(words, 1);
    if (words[i] === "publish") [at, helpSafe] = [i, true];
  } else if (["npm", "pnpm", "yarn", "bun"].includes(name)) {
    const i = skipOptions(words, 1, name);
    const verb = words[i];
    if (name === "yarn" && verb === "workspace") {
      return publish(name, [words[0], ...words.slice(i + 2)]); // yarn workspace <name> <command>
    }
    if (name === "yarn" && verb === "npm") {
      const j = skipOptions(words, i + 1, name); // Yarn Berry: yarn npm publish
      if (words[j] === "publish") [at, helpSafe] = [j, true];
    } else if (verb === "publish") {
      [at, helpSafe] = [i, HELP_SAFE.has(name)];
    } else if (verb === "pub" || verb?.startsWith("publish:")) {
      at = i;
    } else if (verb === "run" || verb === "run-script") {
      const j = skipOptions(words, i + 1, name);
      if (words[j]?.startsWith("publish")) at = j;
    }
  }
  if (at === undefined) return undefined;
  return helpSafe && isHelp(words.slice(at + 1)) ? undefined : "publish";
}

const MAIN_BRANCHES = new Set(["main", "master"]);
const PUSH_REWRITES = new Set(["--force", "--force-with-lease", "--force-if-includes", "--delete", "--mirror", "--all", "--prune"]);
// A version tag starts a release: any refs/tags/ refspec, or a bare name shaped like v*.*.*.
const PUSH_TAGS = new Set(["--tags", "--follow-tags"]);
const pushesTag = (spec) => spec.includes("refs/tags/") || /^v\d+\.\d+\.\d+/.test(spec.split(":").pop());

function gitPush(words, at, branch) {
  const positional = [];
  for (let i = at + 1; i < words.length; i++) {
    const word = words[i];
    if (OPTIONS_WITH_SEPARATE_VALUE.push.includes(word)) {
      i++;
    } else if (word.startsWith("--")) {
      if (PUSH_REWRITES.has(word.split("=")[0])) return "force";
      if (PUSH_TAGS.has(word)) return "publish";
    } else if (word.startsWith("-")) {
      if (/[fd]/.test(word.slice(1))) return "force";
    } else {
      positional.push(word);
    }
  }
  const refspecs = positional.slice(1);
  if (refspecs.some((spec) => spec.startsWith("+") || spec.startsWith(":"))) return "force";
  if (refspecs.includes("tag") || refspecs.some(pushesTag)) return "publish";
  const currentBranchOrAssumedMain = branch ?? "main";
  const targets = refspecs.length > 0 ? refspecs.map((spec) => spec.split(":").pop()) : [currentBranchOrAssumedMain];
  const lands = (target) => MAIN_BRANCHES.has((target === "HEAD" ? currentBranchOrAssumedMain : target).replace(/^refs\/heads\//, ""));
  return targets.some(lands) ? "main" : undefined;
}

const GH_SETTINGS = {
  release: ["create", "edit", "delete", "upload", "delete-asset"],
  repo: ["edit", "delete", "archive", "rename", "unarchive"],
  secret: ["set", "delete", "remove"],
  variable: ["set", "delete", "remove"],
  workflow: ["run", "enable", "disable"],
  ruleset: ["create", "edit", "delete"],
};

function gh(words) {
  const at = skipOptions(words, 1, "gh");
  const group = words[at];
  const action = words[skipOptions(words, at + 1, "gh")];
  if (group === "pr" && action === "merge") return "merge";
  if (GH_SETTINGS[group]?.includes(action)) return "settings";
  if (group !== "api") return undefined;

  let method;
  let hasBody = false;
  let hasInput = false;
  let endpoint;
  const queries = [];
  for (let i = at + 1; i < words.length; i++) {
    const word = words[i];
    const [option, inline] = word.split(/=(.*)/s);
    if (option === "-X" || option === "--method") method = (inline ?? words[++i])?.toUpperCase();
    else if (/^-X./.test(word)) method = word.slice(2).toUpperCase();
    else if (["-f", "-F", "--field", "--raw-field", "--input"].includes(option)) {
      hasBody = true;
      const value = inline ?? words[i + 1];
      if (option === "--input") hasInput = true;
      else if (value?.startsWith("query=")) queries.push(value.slice(6));
      if (inline === undefined) i++;
    } else if (OPTIONS_WITH_SEPARATE_VALUE.api.includes(option)) {
      if (inline === undefined) i++;
    } else if (!word.startsWith("-") && endpoint === undefined) endpoint = word;
  }
  const verb = method ?? (hasBody ? "POST" : "GET");
  if (verb === "GET") return undefined;
  // GraphQL is always POST. Only a single inline query that is unambiguously
  // read-only is allowed; mutations, files, --input and anything else ask.
  if (endpoint === "graphql" && verb === "POST" && !hasInput && queries.length === 1) {
    const query = queries[0];
    if (/^\s*(query\b|\{)/.test(query) && !/\b(mutation|subscription)\b/i.test(query)) return undefined;
  }
  return /\/pulls\/\d+\/merge(?:-async(?:\/[a-f0-9-]+)?)?$/.test(endpoint ?? "") ? "merge" : "settings";
}

function classify(command, context, depth = 0) {
  const state = { cwd: context.cwd, branches: new Map(context.branches ?? []) };
  const scopes = [];
  const branchAt = (dir) => (state.branches.has(dir) ? state.branches.get(dir) : context.branchOf(dir));
  // Nested code (substitutions, heredocs fed to shells, sh -c, eval) runs with
  // the directory and branches in effect where it appears.
  const nested = (code) =>
    depth < 4
      ? classify(code, { ...context, cwd: state.cwd, branches: new Map(state.branches) }, depth + 1)
      : { decision: "ask", reason: "This command nests shells too deeply for the guard to inspect." };
  const { pipelines } = parse(command);
  const results = [];

  for (const pipeline of pipelines) {
    if (pipeline.scope === "open") {
      scopes.push({ cwd: state.cwd, branches: new Map(state.branches) });
      continue;
    }
    if (pipeline.scope === "close") {
      const saved = scopes.pop();
      if (saved) Object.assign(state, saved);
      continue;
    }
    for (const code of pipeline.nested ?? []) results.push(nested(code));
    for (const raw of pipeline) {
      const words = programWords(raw);
      const name = program(words);
      if (name === "cd") {
        const target = (words[1] ?? "~").replace(/^~(?=\/|$)/, os.homedir());
        state.cwd = /\$/.test(target) ? undefined : path.resolve(state.cwd ?? "/", target);
        continue;
      }
      if (SHELLS.has(name)) {
        const flag = words.findIndex((word, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(word));
        if (flag > 0 && words[flag + 1] !== undefined) results.push(nested(words[flag + 1]));
        continue;
      }
      if (name === "eval") {
        results.push(nested(words.slice(1).join(" ")));
        continue;
      }
      if (name === "gh") {
        results.push(gh(words));
        continue;
      }
      if (name === "git") {
        let dir = state.cwd;
        let i = 1;
        while (i < words.length && words[i].startsWith("-")) {
          if (words[i] === "-C") dir = dir === undefined ? undefined : path.resolve(dir, words[i + 1] ?? ".");
          i += OPTIONS_WITH_SEPARATE_VALUE.git.includes(words[i]) ? 2 : 1;
        }
        const sub = words[i];
        if (sub === "checkout" || sub === "switch") {
          const create = words.findIndex((word) => ["-b", "-B", "-c", "-C"].includes(word));
          const target = create > 0 ? words[create + 1] : words.slice(i + 1).find((word) => !word.startsWith("-"));
          if (!words.includes("--") && target) state.branches.set(dir, target);
        } else if (sub === "push") {
          results.push(gitPush(words, i, dir === undefined ? undefined : branchAt(dir)));
        }
        continue;
      }
      results.push(publish(name, words));
    }
  }

  let ask;
  for (const result of results) {
    if (!result) continue;
    const rule = typeof result === "string" ? result : undefined;
    if (rule && DENIED.has(rule)) return { decision: "deny", reason: REASONS[rule] };
    if (result.decision === "deny") return result;
    if (rule === "settings") ask = { decision: "ask", reason: REASONS.settings };
    if (result.decision === "ask") ask = result;
  }
  return ask ?? { decision: "allow" };
}

function branchOf(dir) {
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: dir, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

function answer(decision, reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason },
  }));
}

function decide(input) {
  let event;
  try {
    event = JSON.parse(input);
  } catch {
    return { decision: "deny", reason: "The command guard could not read the hook input." };
  }
  if (!event || typeof event !== "object" || Array.isArray(event) || typeof event.tool_name !== "string") {
    return { decision: "deny", reason: "The command guard received malformed hook input." };
  }
  if (event.tool_name !== "Bash") return { decision: "allow" };
  const command = event.tool_input?.command;
  if (typeof command !== "string") {
    return { decision: "deny", reason: "The command guard received a Bash call without a command." };
  }
  return classify(command, { cwd: typeof event.cwd === "string" ? event.cwd : process.cwd(), branchOf });
}

function main() {
  const fail = () => {
    answer("deny", "The command guard failed. Blocking the command.");
    process.exit(0);
  };
  process.on("uncaughtException", fail);
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("error", fail);
  process.stdin.on("end", () => {
    let result;
    try {
      result = decide(input);
    } catch {
      result = { decision: "deny", reason: "The command guard failed. Blocking the command." };
    }
    if (result.decision !== "allow") answer(result.decision, result.reason);
  });
}

if (require.main === module) main();

module.exports = { classify, decide };
