<!-- behavior-change: scaffold-wiring-clean-tree — the repo commits the maintenance scaffold's own output: scripts.check:boundaries in package.json (added at startup when missing, which left the checkout dirty every session) and .term/loop/ in .gitignore for the loop daemon's runtime state. -->

The goal-loop repo now commits two scaffold outputs that startup re-created on every session:
`scripts.check:boundaries` in `package.json` and the loop daemon's runtime directory in `.gitignore`.
Both previously appeared as uncommitted changes after each plugin start.
