## Research-first shell inspection

The `research-first` work flow now exposes `shell` and `bash` during its research phase so it can inspect the repository, specs, backlog, tests and history with read-only commands. The execution hook admits only the guarded inspection command grammar; writes, command substitution, redirection and mutating options remain blocked. Plain `research` keeps its original read/grep/glob/web-only tool set. The implementation wake still restores the normal tool set.
