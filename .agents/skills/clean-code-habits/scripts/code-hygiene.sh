#!/usr/bin/env bash
# code-hygiene.sh - mechanical readability checks for a source tree.
#
# These are the checks a linter cannot judge: debug leftovers, merge markers,
# commented-out code, generic names, single-letter declarations, oversized
# files, trailing whitespace. Judgment calls stay with the reviewer.
#
# Usage:
#   code-hygiene.sh [options] <path>...
#
# Options:
#   --max-file-lines N   Flag files longer than N lines (default 400)
#   --strict              Exit 1 on advisories as well as errors
#   --exclude NAME        Skip directories named NAME (repeatable)
#   -h, --help            Show this help
#
# Exit codes:
#   0  no errors (advisories may still be printed)
#   1  errors found, or advisories found with --strict
#   2  bad usage

set -uo pipefail

MAX_FILE_LINES=400
STRICT=0
declare -a TARGETS=()
declare -a EXCLUDES=(
  node_modules .git dist build out vendor target .next .nuxt coverage
  .venv venv __pycache__ .mypy_cache .turbo .cache .idea
)

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --max-file-lines)
      [ $# -ge 2 ] || { echo "error: --max-file-lines needs a value" >&2; exit 2; }
      MAX_FILE_LINES="$2"
      shift 2
      ;;
    --strict)
      STRICT=1
      shift
      ;;
    --exclude)
      [ $# -ge 2 ] || { echo "error: --exclude needs a value" >&2; exit 2; }
      EXCLUDES+=("$2")
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift
      while [ $# -gt 0 ]; do TARGETS+=("$1"); shift; done
      ;;
    -*)
      echo "error: unknown option $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      TARGETS+=("$1")
      shift
      ;;
  esac
done

if [ ${#TARGETS[@]} -eq 0 ]; then
  echo "error: give at least one path" >&2
  usage >&2
  exit 2
fi

case "$MAX_FILE_LINES" in
  ''|*[!0-9]*) echo "error: --max-file-lines needs a number" >&2; exit 2 ;;
esac

PRUNE=()
for name in "${EXCLUDES[@]}"; do
  PRUNE+=( -name "$name" -o )
done
unset 'PRUNE[${#PRUNE[@]}-1]'

collect_files() {
  local target="$1"
  if [ -f "$target" ]; then
    printf '%s\0' "$target"
    return
  fi
  if [ ! -d "$target" ]; then
    echo "warning: no such path: $target" >&2
    return
  fi
  find "$target" \( -type d \( "${PRUNE[@]}" \) -prune \) -o \
    -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.jsx' \
              -o -name '*.mjs' -o -name '*.cjs' -o -name '*.py' -o -name '*.go' \
              -o -name '*.rs' -o -name '*.java' -o -name '*.kt' -o -name '*.rb' \
              -o -name '*.php' -o -name '*.cs' -o -name '*.c' -o -name '*.h' \
              -o -name '*.cpp' -o -name '*.swift' -o -name '*.sh' -o -name '*.sql' \) -print0
}

FILES=()
for target in "${TARGETS[@]}"; do
  while IFS= read -r -d '' file; do
    FILES+=("$file")
  done < <(collect_files "$target")
done

if [ ${#FILES[@]} -eq 0 ]; then
  echo "no source files found under: ${TARGETS[*]}"
  exit 0
fi

ERRORS=0
ADVISORIES=0
MAX_SHOWN=20

emit() {
  # emit <severity> <title> <count> <body>
  local severity="$1" title="$2" count="$3" body="$4"
  printf '\n[%s] %s (%d)\n' "$severity" "$title" "$count"
  printf '%s\n' "$body" | sed 's/^/  /' | head -"$MAX_SHOWN"
  [ "$count" -gt "$MAX_SHOWN" ] && printf '  ... %d more\n' "$((count - MAX_SHOWN))"
  if [ "$severity" = "error" ]; then
    ERRORS=$((ERRORS + count))
  else
    ADVISORIES=$((ADVISORIES + count))
  fi
}

report() {
  # report <severity> <title> <regex>
  report_files "$1" "$2" "$3" "${FILES[@]}"
}

report_files() {
  # report_files <severity> <title> <regex> <file...>
  # The same check over a chosen set of files, so one rule can treat two
  # groups of files differently.
  local severity="$1" title="$2" pattern="$3"; shift 3
  [ $# -eq 0 ] && return 0
  local hits count
  hits=$(grep -nHE -- "$pattern" "$@" 2>/dev/null)
  [ -z "$hits" ] && return 0
  count=$(printf '%s\n' "$hits" | wc -l | tr -d ' ')
  emit "$severity" "$title" "$count" "$hits"
}

report_trailing_whitespace() {
  local hits count
  # `[[:blank:]]` is a space or a tab. `[ \t]` in a POSIX ERE means "space or the
  # letter t", so it flagged every line that ended in a t.
  hits=$(grep -nE -- '[[:blank:]]+$' "${FILES[@]}" 2>/dev/null)
  [ -z "$hits" ] && return 0
  count=$(printf '%s\n' "$hits" | wc -l | tr -d ' ')
  emit advisory "trailing whitespace" "$count" "$hits"
}

report_long_files() {
  local file lines body="" count=0
  for file in "${FILES[@]}"; do
    lines=$(wc -l < "$file" 2>/dev/null | tr -d ' ')
    case "$lines" in
      ''|*[!0-9]*) continue ;;
    esac
    if [ "$lines" -gt "$MAX_FILE_LINES" ]; then
      body+="$file: $lines lines"$'\n'
      count=$((count + 1))
    fi
  done
  [ "$count" -eq 0 ] && return 0
  emit advisory "long files (over $MAX_FILE_LINES lines)" "$count" "${body%$'\n'}"
}

printf 'code-hygiene: %d file(s) under %s\n' "${#FILES[@]}" "${TARGETS[*]}"

# Errors: wrong in any codebase.
report error "merge conflict markers" '^(<<<<<<<|=======|>>>>>>>)'

# `console.log` in a CLI script is how the script reports its result, so it is
# not a debug leftover there. Twenty files under this repo's script/ directories
# print that way, and flagging them made the mandatory changed-path check fail
# on every script it touched. The other console methods are debug output
# everywhere, so they stay an error in every file.
#
# That token is a breakpoint statement, so it only counts when it stands
# alone. A hyphenated identifier that ends in it is a name, not a statement:
# this repo has a built-in agent whose id ends in it, and the word inside that
# name is not a leftover. The token is written as a character class so this
# file does not match its own rule.
DEBUG_LEFTOVERS='console\.(debug|trace|dir)\s*\(|(^|[^-[:alnum:]_])debu[g]ger([^[:alnum:]_]|$)|\bpdb\.set_trace|\bbreakpoint\(\)|\bvar_dump\(|\bprint_r\(|\bvar_export\(|\bdbg!|\bbinding\.pry|\bfmt\.Print(f|ln)?\(|\bSystem\.out\.print'
report_files error "debug leftovers" "$DEBUG_LEFTOVERS" "${FILES[@]}"

APP_FILES=()
for file in "${FILES[@]}"; do
  # A CLI COMMAND reports its result with console.log. That is the command's
  # output, not a debug leftover, and this repo's own command files print that
  # way. Excluding them is the same carve-out the script/ directories get, and
  # without it every command file in the tree fails the mandatory changed-path
  # check.
  case "$file" in
    script/* | */script/* | scripts/* | */scripts/*) ;;
    */cli/cmd/*) ;;
    *) APP_FILES+=("$file") ;;
  esac
done
report_files error "debug leftovers" 'console\.log\s*\(' "${APP_FILES[@]}"

# Advisories: judgment calls for a human.
report advisory "commented-out code" \
  '^[[:space:]]*(//|#)[[:space:]]*(if|for|while|switch|catch)[[:space:]]*[(]|^[[:space:]]*(//|#)[[:space:]]*(return|throw|break|continue|await|yield)\b|^[[:space:]]*(//|#)[[:space:]]*(const|let|var|def|class|function|func|fn|import|export|module|package|struct|interface|type)[[:space:]]+[A-Za-z_$]'
report advisory "unresolved markers" '\b(TODO|FIXME|HACK|XXX)\b'
report advisory "generic declaration names" \
  '\b(const|let|var|def|class|function|func|type|struct|interface|fn)\s+(tmp|temp|foo|bar|baz|qux|data|info|obj|stuff|thing|val|value|result)\b'
report advisory "single-letter declarations" \
  '\b(const|let|var)\s+[a-zA-Z]\b|^\s*[a-zA-Z]\s*=[^=]'
report_trailing_whitespace
report_long_files

printf '\nsummary: %d error(s), %d advisory/advisories\n' "$ERRORS" "$ADVISORIES"

if [ "$ERRORS" -gt 0 ]; then
  exit 1
fi
if [ "$STRICT" -eq 1 ] && [ "$ADVISORIES" -gt 0 ]; then
  exit 1
fi
exit 0
