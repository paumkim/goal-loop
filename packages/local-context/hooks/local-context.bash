# local-context bash hook. Nonblocking shell telemetry after each command.
# Install:   source <(local-context shell-hook bash)     # or: source .../local-context.bash
# Remove:    remove the source line above from ~/.bashrc; nothing else was installed.
# Safe:      failures are swallowed; the hook never blocks or changes command results.

__lc_cmd=
__lc_start=

__lc_preexec() {
  # Never record the hook's own plumbing.
  case $BASH_COMMAND in
    __lc_*|local-context\ emit-shell*|"local-context emit-shell"*) return ;;
  esac
  __lc_cmd=$BASH_COMMAND
  __lc_start=${EPOCHREALTIME:-$SECONDS}
}

__lc_precmd() {
  local __lc_code=$?
  local __lc_cmd_snapshot=$__lc_cmd
  local __lc_start_snapshot=$__lc_start
  __lc_cmd=
  __lc_start=
  [[ -n $__lc_cmd_snapshot ]] || return $__lc_code
  local __lc_end=${EPOCHREALTIME:-$SECONDS}
  local __lc_duration=0
  if [[ $__lc_start_snapshot == *.* && $__lc_end == *.* ]]; then
    local __lc_s=${__lc_start_snapshot%%.*} __lc_us=${__lc_start_snapshot##*.}
    local __lc_e=${__lc_end%%.*} __lc_eu=${__lc_end##*.}
    __lc_duration=$(( (__lc_e * 1000 + 10#$__lc_eu / 1000) - (__lc_s * 1000 + 10#$__lc_us / 1000) ))
  elif [[ -n $__lc_start_snapshot ]]; then
    __lc_duration=$(( (__lc_end - __lc_start_snapshot) * 1000 ))
  fi
  (
    local-context emit-shell \
      --cmd "$__lc_cmd_snapshot" \
      --cwd "$PWD" \
      --exit-code "$__lc_code" \
      --duration-ms "$__lc_duration" \
      --session "${OPENCODE_SESSION_ID:-${TERM_SESSION_ID:-}}" \
      >/dev/null 2>&1 &
  )
  return $__lc_code
}

trap '__lc_preexec' DEBUG
PROMPT_COMMAND="__lc_precmd${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
