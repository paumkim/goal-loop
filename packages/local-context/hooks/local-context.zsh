# local-context zsh hook. Nonblocking shell telemetry after each command.
# Install:   source <(local-context shell-hook zsh)     # or: source .../local-context.zsh
# Remove:    remove the source line above from ~/.zshrc; nothing else was installed.
# Safe:      failures are swallowed; the hook never blocks or changes command results.

__lc_cmd=
__lc_start=

__lc_preexec() {
  __lc_cmd=$1
  __lc_start=$EPOCHREALTIME
}

__lc_precmd() {
  local __lc_code=$?
  local __lc_cmd_snapshot=$__lc_cmd
  local __lc_start_snapshot=$__lc_start
  __lc_cmd=
  __lc_start=
  [[ -n $__lc_cmd_snapshot ]] || return $__lc_code
  local __lc_end=$EPOCHREALTIME
  local __lc_duration=0
  if [[ -n $__lc_start_snapshot ]]; then
    __lc_duration=$(( (__lc_end - __lc_start_snapshot) * 1000.0 ))
    __lc_duration=${__lc_duration%.*}
  fi
  (
    local-context emit-shell \
      --cmd "$__lc_cmd_snapshot" \
      --cwd "$PWD" \
      --exit-code "$__lc_code" \
      --duration-ms "${__lc_duration:-0}" \
      --session "${OPENCODE_SESSION_ID:-${TERM_SESSION_ID:-}}" \
      >/dev/null 2>&1 &
  )
  return $__lc_code
}

autoload -Uz add-zsh-hook
add-zsh-hook preexec __lc_preexec
add-zsh-hook precmd __lc_precmd
