// Fails when installed @stryker-mutator/* packages are not all the same version.
// Dependabot groups can eligibly bump a single sibling; this catches it after install.
// Passes when no Stryker package is installed.
const fs = require("node:fs");
const path = require("node:path");

function strykerVersions(nodeModules) {
  const dir = path.join(nodeModules, "@stryker-mutator");
  if (!fs.existsSync(dir)) return {};
  const versions = {};
  for (const name of fs.readdirSync(dir)) {
    const pkg = path.join(dir, name, "package.json");
    if (fs.existsSync(pkg)) versions[name] = JSON.parse(fs.readFileSync(pkg, "utf8")).version;
  }
  return versions;
}

function mismatch(versions) {
  return new Set(Object.values(versions)).size > 1;
}

if (require.main === module) {
  const versions = strykerVersions(path.join(__dirname, "..", "node_modules"));
  if (mismatch(versions)) {
    console.error("Mismatched @stryker-mutator versions:", versions);
    process.exit(1);
  }
}

module.exports = { strykerVersions, mismatch };
