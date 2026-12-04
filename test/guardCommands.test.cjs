const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");

const hook = path.join(__dirname, "..", ".claude", "hooks", "guard-commands.cjs");
const { classify } = require(hook);

const repo = path.resolve("/repo");
const decide = (command, branch = "feature", branchByDirectory = {}) =>
  classify(command, { cwd: repo, branchOf: (dir) => (dir in branchByDirectory ? branchByDirectory[dir] : branch) }).decision;

const expectAll = (decision, commands, branch) => {
  for (const command of commands) assert.equal(decide(command, branch), decision, command);
};

test("publishing is denied however the tool is invoked", () => {
  expectAll("deny", [
    "npx vsce publish",
    "npx --yes @vscode/vsce publish --oidc",
    "npx -y @vscode/vsce@latest publish",
    "npx @vscode/vsce@3.9.2 publish",
    "npm exec -- vsce publish",
    "pnpm dlx @vscode/vsce publish",
    "./node_modules/.bin/vsce publish -p x",
    "npx ovsx publish extension.vsix",
    "npm run publish:marketplace",
    "npm run-script publish:marketplace",
    "yarn publish:marketplace",
    "npm publish",
    "npm pub",
    "npm -w pkg publish",
    "npm --prefix . publish",
    "pnpm --filter x publish",
    "FOO=1 npm run publish:marketplace",
    "env FOO=1 time npm run publish:marketplace",
  ]);
});

test("packaging, checks and text that mentions publishing are allowed", () => {
  expectAll("allow", [
    "npm run package -- --out x.vsix",
    "npx vsce ls",
    "npx vsce package",
    "npm run check",
    "npm ci --ignore-scripts",
    'git commit -m "docs: document npm publish flow"',
    "git commit -m 'release runs vsce publish in CI'",
    'gh issue create --title t --body "vsce publish fails"',
    'grep -rn "vsce publish" .',
    'rg "npm publish" docs',
    'git log --oneline | grep "npm publish"',
    'echo "run npm publish later"',
    'git log --grep="gh pr merge"',
    'gh pr create --body "first; gh pr merge 1 && git push -f"',
  ]);
});

test("force pushes and remote deletions are denied", () => {
  expectAll("deny", [
    "git push --force origin feature",
    "git push -f",
    "git push -uf origin feature",
    "git push --force-with-lease",
    "git push --force-with-lease=feature:abc origin feature",
    "git push origin +feature",
    "git push origin :feature",
    "git push --delete origin feature",
    "git push origin -d feature",
    "git push --mirror",
    "git -C . push -f",
    "git -c push.default=current push --force",
    "cd /repo && git push -f",
    "sh -c 'git push --force'",
    "bash -lc \"git push -f\"",
    "git push \\\n  --force",
    "echo $(git push -f)",
    "echo `git push -f`",
    "eval git push -f",
  ]);
});

test("pushes that land on main are denied", () => {
  expectAll("deny", [
    "git push origin main",
    "git push origin main:main",
    "git push origin HEAD:main",
    "git push origin feature:refs/heads/main",
    "git push upstream master",
    "git push origin \\\n  main",
    "git push origin main 2>&1",
  ]);
  expectAll("deny", ["git push", "git push origin HEAD", "git push -u origin HEAD"], "main");
  const unknown = classify("git push", { cwd: repo, branchOf: () => undefined });
  assert.equal(unknown.decision, "deny", "an unknown branch is treated as main");
});

test("a bare push is judged on the branch where it runs", () => {
  const other = path.resolve("/other");
  assert.equal(decide("cd /other && git push", "feature", { [other]: "main" }), "deny");
  assert.equal(decide("git -C /other push", "feature", { [other]: "main" }), "deny");
  assert.equal(decide("cd /other && git push", "main", { [other]: "feature" }), "allow");
  assert.equal(decide("git checkout main && git push"), "deny");
  assert.equal(decide("git switch -c fix && git push -u origin HEAD", "main"), "allow");
});

test("pushing a feature branch is allowed", () => {
  expectAll("allow", [
    "git push",
    "git push -u origin chore/agent-harness",
    "git push --set-upstream origin feat/fix-d",
    "git push origin HEAD",
    "git push origin feature-main-thing",
    "git push origin feat:main-fix",
    "git push --no-verify origin feature",
    "git -C . push -o ci.skip origin feature",
    "git fetch origin main:main",
    "git pull",
    "git branch -d old",
    "git stash push -f",
  ]);
});

test("merging a pull request is denied", () => {
  expectAll("deny", [
    "gh pr merge 10 --squash",
    "gh pr view 10 && gh pr merge 10",
    "gh -R o/r pr merge 1",
    "gh --repo o/r pr merge 1",
    "gh api -X PUT repos/o/r/pulls/1/merge",
    "gh api -X PUT repos/o/r/pulls/1/merge-async --input merge.json",
  ]);
});

test("changes to repository settings, releases and secrets ask first", () => {
  expectAll("ask", [
    "gh release create v1.1.0",
    "gh repo edit --enable-auto-merge",
    "gh secret set OVSX_PAT",
    "gh workflow run release.yml",
    "gh workflow run prepare-release.yml --ref main",
    "gh api -X PUT repos/o/r/private-vulnerability-reporting",
    "gh api --method=DELETE repos/o/r/rulesets/1",
    "gh api repos/o/r/rulesets -f name=x",
    "gh api repos/o/r/rulesets --input rules.json",
  ]);
});

test("everyday GitHub commands are allowed", () => {
  expectAll("allow", [
    "gh pr view 10 --json body",
    "gh pr checks 10 --watch",
    "gh pr create --fill",
    "gh pr edit 10 --body-file body.md",
    "gh issue create --title x --body-file y.md",
    "gh api repos/o/r/rulesets",
    "gh api repos/o/r/pulls/1/merge",
    "gh api repos/o/r/pulls --jq '.[].title'",
    "gh release list",
  ]);
});

test("text written through a heredoc is not inspected as commands", () => {
  const body = "Denies `npm publish` and\ngit push -f origin main\n; gh pr merge 1";
  assert.equal(decide(`cat > body.md <<'EOF'\n${body}\nEOF\ngh pr create --body-file body.md`), "allow");
  assert.equal(decide(`cat <<-'EOF' > x\n\t${body}\n\tEOF`), "allow");
  assert.equal(decide("cat <<EOF > x\ngit push -f origin main\nnpm publish\nEOF"), "allow");
  assert.equal(decide("cat > body.md <<EOF\ntext\nEOF\nnpx vsce publish"), "deny", "commands after the heredoc are still inspected");
});

test("substitutions in an unquoted heredoc are inspected", () => {
  assert.equal(decide("cat <<EOF\n$(npx vsce publish)\nEOF"), "deny");
  assert.equal(decide("cat <<EOF\nrun `git push -f` now\nEOF"), "deny");
  assert.equal(decide("cat <<'EOF'\n$(npx vsce publish) and `git push -f`\nEOF"), "allow", "a quoted delimiter keeps the body literal");
});

test("shell keywords do not hide the command after them", () => {
  expectAll("deny", [
    "if true; then npx vsce publish; fi",
    "for b in a; do git push origin main; done",
    "{ git push origin main; }",
    "! npm publish",
    "while false; do :; done; until true; do git push -f; done",
  ]);
});

test("a here-string does not hide the commands after it", () => {
  assert.equal(decide("grep x <<< word\ngit push -f"), "deny");
});

test("a heredoc fed to a shell is inspected", () => {
  assert.equal(decide("bash <<'EOF'\ngit push -f\nEOF"), "deny");
  assert.equal(decide("cat <<EOF | sh\nnpx vsce publish\nEOF"), "deny");
});

test("a deny anywhere in a compound command wins over an ask", () => {
  assert.equal(decide("gh release create v1 && npx vsce publish"), "deny");
});

function runHook(input) {
  return spawnSync(process.execPath, [hook], { input, encoding: "utf8" });
}

test("the hook answers Claude Code with a deny decision and reason", () => {
  const result = runHook(JSON.stringify({ tool_name: "Bash", tool_input: { command: "npx vsce publish" }, cwd: __dirname }));
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout).hookSpecificOutput;
  assert.equal(output.hookEventName, "PreToolUse");
  assert.equal(output.permissionDecision, "deny");
  assert.match(output.permissionDecisionReason, /maintainer/);
});

test("the hook stays silent for allowed commands and other tools", () => {
  assert.equal(runHook(JSON.stringify({ tool_name: "Bash", tool_input: { command: "npm run check" }, cwd: __dirname })).stdout, "");
  assert.equal(runHook(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "x" } })).stdout, "");
});

test("the hook denies when it cannot read its input", () => {
  const output = JSON.parse(runHook("not json").stdout).hookSpecificOutput;
  assert.equal(output.permissionDecision, "deny");
});

test("pushing a release tag is denied, since it starts the release workflow", () => {
  expectAll("deny", [
    "git push origin v1.2.0",
    "git push origin refs/tags/v1.2.0",
    "git push origin HEAD:refs/tags/v1.2.0",
    "git push --tags",
    "git push origin --tags",
    "git push --follow-tags",
    "git push origin feature --follow-tags",
    "git push origin tag v1.2.0",
    "git push origin 'refs/tags/*'",
    "git push origin refs/tags/*:refs/tags/*",
  ]);
  expectAll("allow", [
    "git push origin feature",
    "git push -u origin fix/v2-parser",
    "git push -u origin v2-parser",
    "git push origin v1-fix",
    "git tag -l",
  ]);
});

test("reading an asynchronous merge result is allowed and writing it is denied", () => {
  const endpoint = "repos/o/r/pulls/1/merge-async/630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42";
  assert.equal(decide(`gh api -X GET ${endpoint}`), "allow");
  assert.equal(decide(`gh api -X PUT ${endpoint}`), "deny");
});

test("shell comments end at the newline and do not open quotes", () => {
  assert.equal(decide("echo ok # it's fine\nnpx vsce publish"), "deny", "an apostrophe in a comment must not swallow the next line");
  assert.equal(decide('echo ok # say "hi\ngit push -f'), "deny");
  assert.equal(decide("git push origin feature # npm publish && git push -f origin main"), "allow", "comment text is not a command");
  assert.equal(decide("echo a#b && npm publish"), "deny", "# inside a word is not a comment");
});

test("nested shells keep the directory and branch where they run", () => {
  const other = path.resolve("/other");
  assert.equal(decide("bash -c 'cd /other && git push'", "feature", { [other]: "main" }), "deny");
  assert.equal(decide("git checkout main && bash -c 'git push'"), "deny");
  assert.equal(decide("git checkout main && echo $(git push)"), "deny");
  assert.equal(decide("cd /other && sh -c 'git push'", "feature", { [other]: "main" }), "deny");
  assert.equal(decide("env FOO=1 bash -lc 'npx vsce publish'"), "deny");
  assert.equal(decide("echo x | xargs sh -c 'git push -f'"), "deny");
  assert.equal(decide("bash -c 'bash -c \"bash -c \\\"bash -c \\\\\\\"bash -c true\\\\\\\"\\\"\"'"), "ask", "excessive nesting asks");
  assert.equal(decide("bash -c 'git push origin feature'"), "allow");
});

test("a subshell does not leak its directory change", () => {
  const other = path.resolve("/other");
  const by = { [other]: "main" };
  assert.equal(decide("(cd /other); git push", "feature", by), "allow", "cd stayed inside the subshell");
  assert.equal(decide("(cd /other && git push)", "feature", by), "deny", "the push runs in /other");
  assert.equal(decide("(cd /other && bash -c 'git push')", "feature", by), "deny");
  assert.equal(decide("(git checkout main); git push"), "allow", "checkout stayed inside the subshell");
  assert.equal(decide("(git checkout main) && (git push)", "feature"), "allow");
  assert.equal(decide("cd /other; (cd /repo); git push", "feature", by), "deny", "the outer cd is still in effect");
});

test("Yarn publish spellings are denied", () => {
  expectAll("deny", [
    "yarn publish",
    "yarn publish:marketplace",
    "yarn npm publish",
    "yarn npm publish --access public",
    "yarn --cwd pkg npm publish",
    "yarn workspace pkg npm publish",
    "yarn run publish",
    "yarn dlx @vscode/vsce publish",
    "pnpm publish",
    "bun publish",
  ]);
  expectAll("allow", ["yarn install", "yarn npm whoami", "yarn workspace pkg build"]);
});

test("GraphQL POST asks unless the query is clearly read-only", () => {
  expectAll("allow", [
    "gh api graphql -f query='{ viewer { login } }'",
    "gh api graphql -f query='query($n: Int!) { repository(owner:\"o\", name:\"r\") { issues(first:$n) { totalCount } } }' -F n=5",
    "gh api graphql --raw-field query='query { viewer { login } }'",
  ]);
  expectAll("ask", [
    "gh api graphql -f query='mutation { deleteIssue(input:{issueId:\"x\"}) { clientMutationId } }'",
    "gh api graphql -f query='query { a } mutation { b }'",
    "gh api graphql -f query=@query.graphql",
    "gh api graphql --input q.json",
    "gh api graphql -f query='{ a }' -f query='mutation { b }'",
    "gh api graphql -f foo=bar",
    "gh api -X POST graphql -f query='mutation { b }'",
    "gh api repos/o/r/graphql -f query='{ a }'",
  ]);
});

test("standalone help for publishing tools is allowed; real publishes are not", () => {
  expectAll("allow", [
    "npx vsce publish --help",
    "npx @vscode/vsce publish -h",
    "npx ovsx publish --help",
    "npm publish --help",
    "npm publish -h",
    "pnpm publish --help",
    "yarn npm publish --help",
    "./node_modules/.bin/vsce publish --help",
  ]);
  expectAll("deny", [
    "npx vsce publish --help --pat x",
    "npx vsce publish extension.vsix --help",
    "npm publish --help --dry-run=false",
    "npm publish -h x",
    "npx vsce publish",
    "npm publish",
    "yarn npm publish",
    "yarn publish --help",
    "bun publish --help",
    "npm run publish --help",
    "npm run publish:marketplace -h",
    "npm pub --help",
    "npm publish --help && npm publish",
    "npm publish --help; npx vsce publish",
  ]);
});

test("the settings deny list does not mask the help case and still blocks what it names", () => {
  const settings = JSON.parse(fs.readFileSync(path.join(__dirname, "..", ".claude", "settings.json"), "utf8"));
  const prefixes = settings.permissions.deny.map((rule) => {
    const match = /^Bash\((.*)\*\)$/.exec(rule);
    assert.ok(match, `unexpected deny rule shape: ${rule}`);
    return match[1];
  });
  for (const help of ["npx vsce publish --help", "npm publish --help", "npx ovsx publish -h", "pnpm publish --help"]) {
    assert.equal(prefixes.some((p) => help.startsWith(p)), false, `${help} must not be denied by settings`);
  }
  for (const real of ["npm publish", "npx vsce publish", "npx ovsx publish x.vsix", "yarn npm publish"]) {
    assert.equal(decide(real), "deny", `${real} must be denied by the hook`);
  }
  for (const prefix of prefixes) {
    assert.equal(decide(prefix), "deny", `the hook agrees with the settings rule for: ${prefix}`);
  }
  const hook = settings.hooks.PreToolUse[0];
  assert.equal(hook.matcher, "Bash");
  assert.match(hook.hooks[0].command, /guard-commands\.cjs/);
});

const ask = (command, expected = "ask") => assert.equal(decide(command), expected, command);

test("repository, secret, ruleset and workflow mutations ask; mutating gh api asks", () => {
  for (const c of [
    "gh repo delete o/r",
    "gh secret delete X",
    "gh variable set X",
    "gh ruleset create",
    "gh workflow enable x.yml",
    "gh api -X PATCH repos/o/r",
    "gh api repos/o/r/actions/secrets/X -X PUT -f v=1",
    "gh api -X DELETE repos/o/r/git/refs/heads/x",
  ]) ask(c);
  for (const c of ["gh repo view", "gh secret list", "gh workflow list", "gh api repos/o/r/actions/runs"]) ask(c, "allow");
});

// Subprocess tests run the real hook with synthetic pre-tool inputs. The
// commands are only classified, never executed.
const hookDecision = (command, extra = {}) => {
  const result = runHook(JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: __dirname, ...extra }));
  assert.equal(result.status, 0, result.stderr);
  return result.stdout === "" ? "allow" : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
};

test("the real hook decides deny/ask/allow for synthetic inputs", () => {
  const table = [
    ["deny", "npx vsce publish"],
    ["deny", "npm publish"],
    ["deny", "gh pr merge 1 --squash"],
    ["deny", "git push --force origin feature"],
    ["deny", "git push origin :feature"],
    ["deny", "git push origin v1.0.0"],
    ["deny", "git push origin main"],
    ["deny", "git push origin HEAD:main"],
    ["ask", "gh release create v1.0.0"],
    ["ask", "gh secret set X"],
    ["ask", "gh api -X PUT repos/o/r/rulesets/1"],
    ["ask", "gh workflow run x.yml"],
    ["ask", "gh api graphql -f query='mutation { a }'"],
    ["allow", "git push -u origin feature/x"],
    ["allow", "gh pr view 1 --json body"],
    ["allow", "gh api repos/o/r/pulls"],
    ["allow", "npm run check"],
    ["allow", "npx vsce publish --help"],
    ["allow", "git commit -m 'document npm publish'"],
  ];
  for (const [expected, command] of table) assert.equal(hookDecision(command), expected, command);
});

test("malformed input and hook failure block", () => {
  const decisionOf = (input) => {
    const result = runHook(input);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  for (const input of [
    "",
    "not json",
    "null",
    "[]",
    "42",
    '"Bash"',
    "{}",
    JSON.stringify({ tool_name: "Bash" }),
    JSON.stringify({ tool_name: "Bash", tool_input: {} }),
    JSON.stringify({ tool_name: "Bash", tool_input: { command: 7 } }),
    JSON.stringify({ tool_name: "Bash", tool_input: { command: null } }),
    JSON.stringify({ tool_input: { command: "ls" } }),
  ]) {
    assert.equal(decisionOf(input), "deny", input);
  }
  // an internal failure while classifying also blocks
  const crash = spawnSync(process.execPath, ["-r", path.join(__dirname, "helpers", "crashClassify.cjs"), hook], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: __dirname }),
    encoding: "utf8",
  });
  assert.equal(crash.status, 0, crash.stderr);
  assert.equal(JSON.parse(crash.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test("other tools pass through silently", () => {
  assert.equal(hookDecision("ignored", { tool_name: "Edit" }), "allow");
});
