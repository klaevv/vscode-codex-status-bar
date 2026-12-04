# Quality priorities

Status: proposed. It becomes accepted when the maintainer merges the PR that adds it; change this line to `accepted` then.

When concerns conflict, the project ranks them: supply chain and release integrity, then local data handling, then robustness, then ordinary bugs. Inside the invariants in [ARCHITECTURE.md](../../ARCHITECTURE.md#invariants), which no tradeoff overrides, design choices favor modularity, then maintainability, then security, then speed.

Supply chain comes first because a compromised build or release reaches every user's machine and their `~/.codex` data. Local data handling comes next because the extension reads conversation-adjacent files; what it reads, keeps and logs is the product's trust claim. Robustness against corrupt or huge input follows, then ordinary bugs such as a wrong figure.

Within the invariants, security ranks third because what the extension must never do (use the network, write anything, retain conversation text) is written as invariants, not weighed. The ranking trades only hardening beyond them. Clear module seams keep each invariant checkable, so modularity leads. Speed is last: the extension reads a few recent files on a timer, and speed means runtime cost (activation, refresh, package size), not development speed.

Expanding the boundary needs maintainer sign-off and a paired update to the README's Privacy section.
