### Research-first shell inspection

- Allowed research-first sessions to use shell/bash for guarded read-only repository inspection instead of rejecting every shell call.
- Kept plain research read-only and blocked mutating shell commands, writes, redirection and command substitution.
- Added host-hook coverage for repository inspection commands and mutation rejection.
