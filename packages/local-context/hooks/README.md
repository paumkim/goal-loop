# packages/local-context/hooks/

Nonblocking shell telemetry hooks. `local-context shell-hook [bash|zsh]` prints these (default `bash`).

| File | What it is |
| --- | --- |
| `local-context.bash` | bash hook: DEBUG trap + PROMPT_COMMAND, backgrounds `emit-shell`. |
| `local-context.zsh` | zsh hook: `add-zsh-hook preexec/precmd`, backgrounds `emit-shell`. |

Install: `source <(local-context shell-hook bash)`. Safe removal: delete the `source` line; nothing else installed. Failures are swallowed; `$?` preserved; hook plumbing is not recorded.
