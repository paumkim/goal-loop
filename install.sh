#!/bin/sh
# goal-loop installer — one line, straight from GitHub:
#
#   curl -fsSL https://raw.githubusercontent.com/paumkim/goal-loop/main/install.sh | sh
#
# It puts the goal-loop CLI in ~/.local/bin (override with GOAL_LOOP_BIN_DIR)
# and then runs `goal-loop install`, which registers the plugin in your
# OpenCode config. Idempotent: running it again is a no-op.
#
# Remove everything with: goal-loop uninstall --self
#
# Escape hatches (for tests and offline use):
#   GOAL_LOOP_SOURCE   file path or URL of the CLI (default: the GitHub raw URL)
#   GOAL_LOOP_REF      git ref to fetch (default: main)
#   GOAL_LOOP_BIN_DIR  where to put the script (default: $HOME/.local/bin)
#   GOAL_LOOP_NO_RUN=1|true|yes|on install the CLI only; do not touch the
#     OpenCode config (0|false|no|off runs the install; anything else errors)
set -eu

REPO="paumkim/goal-loop"
REF="${GOAL_LOOP_REF:-main}"
SOURCE="${GOAL_LOOP_SOURCE:-https://raw.githubusercontent.com/$REPO/$REF/bin/goal-loop.mjs}"

say() { printf '%s\n' "$*"; }
die() { printf 'goal-loop: %s\n' "$*" >&2; exit 1; }

# Validate argv and GOAL_LOOP_NO_RUN before any side effect (mkdir/download/
# install): the forwarded flags are exactly `goal-loop install`'s own
# (--global/--project/--dry-run), so a typo fails here instead of after the
# binary lands. Duplicate booleans stay accepted, mirroring the CLI.
if [ "$#" -eq 1 ]; then
  case "$1" in
    -h|--help)
      printf '%s\n' \
        'usage: install.sh [--global|--project] [--dry-run]' \
        '' \
        'Installs the goal-loop CLI, then runs `goal-loop install` with the given flags.' \
        'GOAL_LOOP_NO_RUN=1|true|yes|on installs the CLI only (default 0).'
      exit 0 ;;
  esac
fi
seen_global=0
seen_project=0
for arg in "$@"; do
  case "$arg" in
    '')
      die "unexpected argument: (empty) (install.sh takes only --global, --project, --dry-run)" ;;
    -h|--help)
      die "-h/--help must be the only argument" ;;
    --global)
      seen_global=1 ;;
    --project)
      seen_project=1 ;;
    --dry-run)
      ;;
    -*)
      die "unknown flag $arg (try: install.sh --help)" ;;
    *)
      die "unexpected argument: $arg (install.sh takes only --global, --project, --dry-run)" ;;
  esac
done
if [ "$seen_global" -eq 1 ] && [ "$seen_project" -eq 1 ]; then
  die "--global and --project are mutually exclusive"
fi
case "$(printf '%s' "${GOAL_LOOP_NO_RUN-0}" | tr '[:upper:]' '[:lower:]')" in
  1|true|yes|on) NO_RUN=1 ;;
  0|false|no|off) NO_RUN=0 ;;
  *) die "GOAL_LOOP_NO_RUN must be 1/true/yes/on or 0/false/no/off (got: ${GOAL_LOOP_NO_RUN})" ;;
esac

# Without HOME, `${GOAL_LOOP_BIN_DIR:-$HOME/.local/bin}` becomes /.local/bin —
# a directory outside any user tree that this script would create as root.
if [ -z "${GOAL_LOOP_BIN_DIR:-}" ] && [ -z "${HOME:-}" ]; then
  die "HOME is empty and GOAL_LOOP_BIN_DIR is not set; set one to choose an install directory"
fi
BIN_DIR="${GOAL_LOOP_BIN_DIR:-$HOME/.local/bin}"
TARGET="$BIN_DIR/goal-loop"

# The CLI is a single dependency-free file that needs a JS runtime.
RUNTIME=""
if command -v node >/dev/null 2>&1; then
  RUNTIME=node
elif command -v bun >/dev/null 2>&1; then
  RUNTIME=bun
else
  die "need node or bun on PATH to run the goal-loop CLI"
fi

# --dry-run is a preview: never write the CLI or the bin directory. When a CLI
# is already installed, forward the flag so it can preview the config change
# too; otherwise report what the real run would do.
case " $* " in
  *" --dry-run "*)
    if [ -f "$TARGET" ]; then
      "$TARGET" install "$@"
    else
      say "dry-run: would install the CLI: $TARGET ($RUNTIME)"
      say "dry-run: would run: $TARGET install $*"
    fi
    exit 0 ;;
esac

mkdir -p "$BIN_DIR"
TMP="$TARGET.tmp.$$"
BUN_TMP="$TMP.bun"
trap 'rm -f "$TMP" "$BUN_TMP"' EXIT INT TERM

case "$SOURCE" in
  http://*|https://*)
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL "$SOURCE" -o "$TMP"
    elif command -v wget >/dev/null 2>&1; then
      wget -q "$SOURCE" -O "$TMP"
    else
      die "need curl or wget to download $SOURCE"
    fi
    ;;
  *)
    [ -f "$SOURCE" ] || die "no such file: $SOURCE"
    cp "$SOURCE" "$TMP"
    ;;
esac

[ -s "$TMP" ] || die "downloaded an empty file from $SOURCE"
head -n 1 "$TMP" | grep -q '^#!' || die "$SOURCE is not the goal-loop CLI"

# Point the shebang at a runtime that exists on this machine.
if [ "$RUNTIME" = "bun" ]; then
  sed '1s|.*|#!/usr/bin/env bun|' "$TMP" > "$BUN_TMP" && mv "$BUN_TMP" "$TMP"
fi
chmod 755 "$TMP"
mv "$TMP" "$TARGET"
say "installed the CLI: $TARGET ($RUNTIME)"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) say "note: $BIN_DIR is not on PATH; add it or run $TARGET directly" ;;
esac

if [ "$NO_RUN" = "1" ]; then
  say "next: goal-loop install"
  exit 0
fi

"$TARGET" install "$@"
case " $* " in
  *" --dry-run "*) ;;
  *) say "next: restart opencode, open your project, and type: work (the first run bootstraps the project for you)" ;;
esac