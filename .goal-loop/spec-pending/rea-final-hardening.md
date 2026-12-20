# REA final hardening

- Enforce REA at the host boundary with stable flow identity, local read/grep/glob tools, and only the exact static `rea` JSON commands with project-contained relative paths.
- Reject unsafe tools, shell metacharacters, network/install/active-analysis commands, and unknown input shapes; fail closed when an armed session's flow cannot be verified.
- Preserve REA restrictions across injected wakes and reloads, re-resolve flow selection at wake boundaries, and clear session state on ordinary prompts, stop, and deletion without changing the stop RPC result.
- Preserve durable stop tombstones and bounded asynchronous removal so a stopped arm cannot be restored during hydration.
