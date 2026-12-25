#!/usr/bin/env bash
# opencode-sessions.sh: read live/idle session counts from the already-running
# OpenCode server service. Sourced by `coordinator`; no new daemon is created.
#
# OpenCode `serve` (e.g. `opencode serve --service`) writes a registration file
# `{id,version,url,pid,password}` as service.json / service-*.json under its state
# directory (${XDG_STATE_HOME:-~/.local/state}/opencode; legacy ~/.config/opencode).
# The server answers `GET /api/session` (all sessions; not-archived = live) and
# `GET /api/session/active` (sessions whose agent is running right now; "sessions
# missing from the result are idle"), with HTTP basic auth `opencode:<password>`.
#
# Overrides: OPENCODE_SERVER_URL (server base URL),
#           OPENCODE_PASSWORD / OPENCODE_SERVER_PASSWORD (auth),
#           XDG_STATE_HOME / XDG_CONFIG_HOME (where registration files are read).
#
# `opencode_session_roster` prints one JSON object on stdout, always:
#   {"available":bool,"url":string|null,"reason":string|null,
#    "live":N,"active":N,"idle":N,
#    "sessions":[{"id","title","directory","projectID","parentID",
#                 "state":"active"|"idle","cost":number|null,"tokens":object|null}]}
# Usage values are OpenCode's cumulative per-session snapshots, not deltas. The
# roster exposes them per session only; it does not sum sessions or infer project totals.
# On any failure it prints available:false with zero counts and a plain reason;
# roster callers must stay read-only and must not fail because OpenCode is unreachable.
# `opencode_config_reload` is the separate post-merge probe: it POSTs
# `/api/location/reload` to the first reachable registration and never fails the
# caller, because a missing server or an older OpenCode route must not undo a merge.

# Executed directly this file would only define functions and exit 0 — a
# silent no-op. Refuse it (exit 2, the usage-error code) unless coordinator
# is sourcing us.
if [ "${BASH_SOURCE[0]:-}" = "${0:-}" ]; then
  printf 'error: opencode-sessions.sh is sourced by `coordinator`, never executed directly\n' >&2
  exit 2
fi

opencode_curl() {
  # opencode_curl <url> <password> [extra curl args...]
  local url="$1" password="$2"
  shift 2
  # stderr is silenced; reachability/auth is reported via exit code + `reason`.
  # The URL is data; keep a registration value from becoming a curl option.
  curl -fsS --max-time 3 -u "opencode:${password}" "$@" -- "$url" 2>/dev/null
}

opencode_auth_password() {
  # This helper is called only for the explicit URL candidate. Registration-file
  # candidates use their own password directly and never receive this credential.
  if [ "${OPENCODE_PASSWORD+x}" = x ]; then printf '%s' "$OPENCODE_PASSWORD"; return 0; fi
  if [ "${OPENCODE_SERVER_PASSWORD+x}" = x ]; then printf '%s' "$OPENCODE_SERVER_PASSWORD"; return 0; fi
}

opencode_service_registrations() {
  # Print candidate registration files, most-specific first. `service-*.json`
  # covers service-local.json and per-channel files.
  local state_dir config_dir
  state_dir="${XDG_STATE_HOME:-${HOME}/.local/state}/opencode"
  config_dir="${XDG_CONFIG_HOME:-${HOME}/.config}/opencode"
  local file
  for file in "$state_dir/service.json" "$config_dir/service.json"; do
    [ -f "$file" ] && printf '%s\n' "$file"
  done
  local glob
  for glob in "$state_dir"/service-*.json "$config_dir"/service-*.json; do
    [ -f "$glob" ] && printf '%s\n' "$glob"
  done
}

opencode_session_roster_unavailable() {
  # opencode_session_roster_unavailable <reason>
  printf '{"available":false,"url":null,"reason":%s,"live":0,"active":0,"idle":0,"sessions":[]}\n' \
    "$(printf '%s' "$1" | jq -Rs .)"
}

# Candidate (url<TAB>password) pairs, explicit env first, then each registration
# file's own url/password. Prints nothing and returns 2 when a registration was
# found but unreadable, 3 when no candidate exists at all; callers probing a
# server treat both as "no candidate" and say so in their own words.
opencode_server_candidate_pairs() {
  local printed=0
  if [ -n "${OPENCODE_SERVER_URL:-}" ]; then
    printf '%s\t%s\n' "${OPENCODE_SERVER_URL%/}" \
      "$(opencode_auth_password)"
    printed=1
  fi

  local file url password unreadable=0
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    # A registration that cannot be read as an object (corrupt JSON, a
    # non-object root) is unreadable, not absent: folding the jq failure to
    # "" reported "no registration found" on a machine whose registration
    # exists but is broken. Skip the candidate either way — a readable
    # sibling registration still wins — and name the failure when no
    # candidate survives. A proved-empty url (object without the field)
    # stays a plain absent candidate.
    if ! url=$(jq -r '.url // empty' "$file" 2>/dev/null); then
      unreadable=1
      continue
    fi
    [ -n "$url" ] || continue
    if ! password=$(jq -r '.password // empty' "$file" 2>/dev/null); then
      # A registration must supply its own password. If it cannot be read, do
      # not substitute an explicit environment credential for this candidate.
      unreadable=1
      continue
    fi
    printf '%s\t%s\n' "${url%/}" "$password"
    printed=1
  done < <(opencode_service_registrations)

  if [ "$printed" -eq 1 ]; then return 0; fi
  if [ "$unreadable" -eq 1 ]; then return 2; fi
  return 3
}

opencode_session_roster() {
  if ! command -v curl >/dev/null 2>&1; then
    opencode_session_roster_unavailable "curl is not installed"
    return 0
  fi
  if ! command -v jq >/dev/null 2>&1; then
    printf '{"available":false,"url":null,"reason":"jq is not installed","live":0,"active":0,"idle":0,"sessions":[]}\n'
    return 0
  fi

  # Candidate (url, password) pairs. Explicit env first, then each registration.
  local pairs_file url password pairs_rc=0
  pairs_file=$(mktemp "${TMPDIR:-/tmp}/opencode-sessions.XXXXXX") || {
    opencode_session_roster_unavailable "cannot create temp file"
    return 0
  }
  opencode_server_candidate_pairs > "$pairs_file" || pairs_rc=$?

  if [ ! -s "$pairs_file" ]; then
    rm -f "$pairs_file"
    if [ "$pairs_rc" -eq 2 ]; then
      opencode_session_roster_unavailable "OpenCode server service registration found but unreadable (service*.json under XDG_STATE_HOME/opencode or ~/.local/state/opencode could not be read as a registration); is 'opencode serve' running?"
    else
      opencode_session_roster_unavailable "no OpenCode server service registration found (looked for service*.json under XDG_STATE_HOME/opencode or ~/.local/state/opencode); is 'opencode serve' running?"
    fi
    return 0
  fi

  # First reachable server wins. Everything below is read-only.
  local sessions_json="" active_json=""
  local base_url="" base_password=""
  local page page_cursor="" next_cursor page_sessions seen_cursors="" page_count=0
  while IFS=$'\t' read -r url password; do
    [ -n "$url" ] || continue
    sessions_json="[]"
    page_cursor=""
    seen_cursors=""
    page_count=0
    # Paginate `GET /api/session` via cursor.next until exhausted. A cursor that
    # repeats (or cycles) never advances, and an ever-advancing one never ends:
    # both discard the candidate like a failed fetch instead of paging forever.
    while :; do
      page_count=$((page_count + 1))
      if [ "$page_count" -gt 100 ]; then
        sessions_json=""
        break
      fi
      local query="limit=200"
      [ -n "$page_cursor" ] && query="$query&cursor=$page_cursor"
      if ! page=$(opencode_curl "$url/api/session?$query" "$password"); then
        sessions_json=""
        break
      fi
      # Keep only the fields the roster needs; full Session.Info would bloat argv/JSON.
      if ! page_sessions=$(printf '%s' "$page" | jq -c '[.data[] // empty | {
          id: .id,
          title: (.title // ""),
          directory: (.location.directory // null),
          projectID: (.projectID // null),
          parentID: (.parentID // null),
          cost: (.cost // null),
          tokens: (.tokens // null),
          archived: (.time.archived // null)
        }]' 2>/dev/null); then
        sessions_json=""
        break
      fi
      sessions_json=$(jq -cn --argjson acc "$sessions_json" --argjson page "$page_sessions" '$acc + $page')
      # A cursor jq failure is not "pagination exhausted": discard the candidate
      # like a failed page fetch above, instead of silently truncating the roster.
      if ! next_cursor=$(printf '%s' "$page" | jq -r '.cursor.next // empty' 2>/dev/null); then
        sessions_json=""
        break
      fi
      [ -n "$next_cursor" ] || break
      case $'\n'"$seen_cursors"$'\n' in
        *$'\n'"$next_cursor"$'\n'*)
          sessions_json=""
          break
          ;;
      esac
      seen_cursors="${seen_cursors:+${seen_cursors}$'\n'}${next_cursor}"
      # cursor is opaque base64url; encode any padding before putting it in the query.
      page_cursor="${next_cursor//=/%3D}"
    done
    [ -n "$sessions_json" ] || continue
    # A failed active read is not "nobody running": discard the candidate so the
    # roster degrades to available:false instead of reporting every live session idle.
    if ! active_json=$(opencode_curl "$url/api/session/active" "$password" 2>/dev/null) ||
       ! active_json=$(printf '%s' "$active_json" | jq -c '(.data // {}) | with_entries(.value = true)' 2>/dev/null); then
      sessions_json=""
      continue
    fi
    base_url="$url"
    base_password="$password"
    break
  done < "$pairs_file"

  rm -f "$pairs_file"
  if [ -z "$sessions_json" ]; then
    opencode_session_roster_unavailable "no OpenCode server service reachable (checked every registered service*.json); is 'opencode serve' running?"
    return 0
  fi

  printf '%s' "$sessions_json" | jq -c --argjson active "$active_json" --arg url "$base_url" '
    # A session is live when it exists and is not archived; a session is idle when
    # it is live but its agent is not running right now (not in /api/session/active).
    ($active | keys) as $running
    | [ .[] | select(.archived == null) ] as $live
    | def is_running: .id as $id | $active[$id] == true;
      {
        available: true,
        url: $url,
        reason: null,
        live: ($live | length),
        active: ([ $live[] | select(is_running) ] | length),
        idle: ([ $live[] | select(is_running | not) ] | length),
        sessions: [ $live[] | {
          id: .id,
          title: .title,
          directory: .directory,
          projectID: .projectID,
          parentID: .parentID,
          cost: .cost,
          tokens: .tokens,
          state: (if is_running then "active" else "idle" end)
        } ]
      }'
}

# Ask the already-running OpenCode server to reload every loaded location after a
# local goal-loop merge. This is best-effort: no server, an older server without
# the route, or a timeout never turns a successful merge into a failure. The
# endpoint cancels pending permissions/forms and rebuilds locations; running
# sessions continue with fresh services at the next step boundary.
opencode_config_reload() {
  if ! command -v curl >/dev/null 2>&1; then
    printf 'post-merge: config reload skipped (curl is not installed)\n' >&2
    return 0
  fi
  if ! command -v jq >/dev/null 2>&1; then
    printf 'post-merge: config reload skipped (jq is not installed)\n' >&2
    return 0
  fi

  local pairs pairs_rc=0
  pairs=$(opencode_server_candidate_pairs) || pairs_rc=$?
  if [ "$pairs_rc" -ne 0 ] || [ -z "$pairs" ]; then
    if [ "$pairs_rc" -eq 2 ]; then
      printf 'post-merge: config reload skipped (OpenCode service registration is unreadable)\n' >&2
    else
      printf 'post-merge: config reload skipped (no OpenCode server service registration)\n' >&2
    fi
    return 0
  fi

  local url password
  while IFS=$'\t' read -r url password; do
    [ -n "$url" ] || continue
    # A full location rebuild can outlast the roster's 3-second probe. Bound the
    # wait, but do not fail the merge when the response arrives late or not at all.
    if curl -fsS --max-time 10 -u "opencode:${password}" -X POST -- "$url/api/location/reload" >/dev/null 2>&1; then
      printf 'post-merge: reloaded OpenCode configuration (%s)\n' "$url"
      return 0
    fi
  done <<< "$pairs"

  printf 'post-merge: config reload not confirmed (restart OpenCode if it is not reloading)\n' >&2
  return 0
}
