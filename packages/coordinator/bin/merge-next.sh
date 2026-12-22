#!/usr/bin/env bash
# merge-next.sh: the merge landing for `coordinator` -- do_merge_next,
# finish_merged_lease, do_merge_done and do_merge_abort.
#
# Sourced by `coordinator` alongside opencode-sessions.sh; never executed
# directly. Sourcing is load-bearing, not cosmetic: these functions must run
# in the coordinator's own shell because do_merge_next installs EXIT/TERM/
# INT/HUP traps, holds the merge flock on fd 9, and shares locals
# (scratch, merge_wt, rebase_*, STATE_STASH) with the top-level fail() and
# release_merge_lock() helpers through bash dynamic scoping: they declare
# none of those names and resolve them from do_merge_next's frame at call
# time. A separate process would inherit none of that. Shared helpers
# (lease_field, state_*, trial_merge,
# safe_remove_worktree, ...) stay defined in `coordinator` and resolve at
# call time, after every definition has loaded. The merge-safety invariants
# at the top of `coordinator` apply unchanged to this file.

# Executed directly this file would only define functions and exit 0 — a
# silent no-op that reads as a successful merge. Refuse it (exit 2, the
# usage-error code) unless coordinator is sourcing us.
if [ "${BASH_SOURCE[0]:-}" = "${0:-}" ]; then
  printf 'error: merge-next.sh is sourced by `coordinator`, never executed directly\n' >&2
  exit 2
fi

# Merge lock release + failure plumbing, used by every do_merge_next phase and by
# the EXIT/TERM/INT/HUP traps (codes 143/130/129 installed at the call site). These
# were nested closures; as top-level helpers they declare NONE of the shared names
# (lock_dir/lock_file/scratch/merge_wt/rebase_wt/rebase_branch): bash dynamic scope
# resolves them from do_merge_next's frame at call time, which is exactly how the
# closures reached them, including from phases called by do_merge_next and from trap
# handlers firing inside those phases. fail() exits 1 after cleanup, as before.
release_merge_lock() {
  # A failed restore must not read as a clean release: the stashed live state (and the
  # pointer to it) is kept, the error is surfaced, and the holder/state evidence is left
  # in place for reclaim/recovery — while the flock itself is still released below so an
  # EXIT/TERM trap can never deadlock the next merge. Success keeps the old cleanup.
  local _restore_rc=0
  if ! restore_state_stash; then
    _restore_rc=1
    printf 'error: could not restore live coordinator state on merge release; stash kept at %s — live state.json was NOT restored, so leases claimed during the merge may be missing from it; recover the stash before trusting state\n' "$STATE_STASH" >&2
  fi
  if [ "$_restore_rc" -eq 0 ]; then
    # A failed mergeLock clear is unknown, not released: the recorded lock would keep
    # winning in waiters while the holder evidence was trimmed. Warn and keep the
    # evidence (like a failed restore above); the flock is still released below.
    local _clear_rc=0
    if [ -f "$STATE_FILE" ] && command -v jq >/dev/null 2>&1; then
      (
        exec 8<>"$DATA_DIR/.state.lock" 2>/dev/null || exit 1
        if command -v flock >/dev/null 2>&1; then flock 8 || exit 1; fi
        local _tmp
        _tmp=$(mktemp "$DATA_DIR/.state.XXXXXX" 2>/dev/null) || exit 1
        if jq '.mergeLock = null' "$STATE_FILE" > "$_tmp" 2>/dev/null; then
          chmod 644 "$_tmp" 2>/dev/null || true
          mv "$_tmp" "$STATE_FILE" || exit 1
        else
          rm -f "$_tmp"
          exit 1
        fi
      ) || _clear_rc=1
    fi
    if [ "$_clear_rc" -eq 0 ]; then
      : > "$lock_file" 2>/dev/null || true
      rm -f "$lock_dir/holder" 2>/dev/null || true
    else
      printf 'warning: could not clear the merge lock in coordinator state on merge release; recorded mergeLock and holder evidence kept for recovery\n' >&2
    fi
  fi
  rmdir "$lock_dir" 2>/dev/null || true
  if command -v flock >/dev/null 2>&1; then flock -u 9 2>/dev/null || true; fi
  { exec 9>&-; } 2>/dev/null || true
  trap - EXIT
  return "$_restore_rc"
}
# fail(): leave dev untouched, clean up the scratch machinery, print recovery. $1=message, $2=recovery hint (optional)
fail() {
  printf 'error: %s\n' "$1" >&2
  [ -n "${2:-}" ] && printf 'recovery: %s\n' "$2" >&2
  # Remove scratch worktrees without ever destroying bytes. If cleanup cannot prove
  # containment or succeeds only partially, keep the branch as the recovery ref.
  local merge_cleanup_failed=0 rebase_cleanup_failed=0
  if present_or_unknown "$merge_wt" && ! safe_remove_worktree "$merge_wt" "${scratch}" "failed merge"; then
    merge_cleanup_failed=1
  fi
  if [ "$merge_cleanup_failed" -eq 0 ]; then
    git -C "$MAIN_ROOT" branch -D "$scratch" >/dev/null 2>&1 || true
  else
    printf 'warning: could not safely remove %s; keeping scratch branch %s for recovery\n' "$merge_wt" "$scratch" >&2
  fi
  if [ -n "$rebase_wt" ] && present_or_unknown "$rebase_wt" && ! safe_remove_worktree "$rebase_wt" "${rebase_branch:-rebase-scratch}" "failed auto-rebase"; then
    rebase_cleanup_failed=1
  fi
  if [ -n "$rebase_branch" ]; then
    if [ "$rebase_cleanup_failed" -eq 0 ]; then
      git -C "$MAIN_ROOT" branch -D "$rebase_branch" >/dev/null 2>&1 || true
    else
      printf 'warning: could not safely remove %s; keeping rebase branch %s for recovery\n' "$rebase_wt" "$rebase_branch" >&2
    fi
  fi
  release_merge_lock
  exit 1
}

# Parse merge-next flags and validate an explicit target. Assigns the caller's
# review/target/explicit_target/wait/force/wait_for_turn locals (bash dynamic
# scope: do_merge_next declares them before the call). Returns 2 after printing
# usage for --help; every error path exits 1 exactly as the inline loop did.
merge_next_parse_args() {
  local positional_slug="" _argc=$# _target_seen=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --help|-h)
        if [ "$_argc" -ne 1 ]; then printf 'error: -h/--help must be the only argument\n' >&2; exit 1; fi
        printf 'usage: coordinator merge-next [<slug>|--target <slug>] [--review] [--wait] [--wait-for-turn] [--force]\n'
        printf '\n  --target <slug>  land a specific submitted lease (required to land someone else'"'"'s lease)\n'
        printf '  --review         stop before fast-forwarding dev: merged result stays on the\n'
        printf '                   merge-check-* branch, prints the exact command to finish\n'
        printf '  --wait           drain the merge lock, wait for the FIFO turn, then auto-rebase\n'
        printf '                   a stale target onto current dev and gate the merged tree before landing\n'
        printf '  --wait-for-turn  wait until the target is the head of the FIFO merge queue\n'
        printf '  --force          land a non-head lease now, overriding the FIFO guard\n'
        return 2 ;;
      --review)
        review=1; shift ;;
      --wait)
        wait=1; wait_for_turn=1; shift ;;
      --wait-for-turn)
        wait_for_turn=1; shift ;;
      --force)
        force=1; shift ;;
      --target)
        [ $# -ge 2 ] || { printf 'error: --target requires a value\n' >&2; exit 1; }
        case "${2:-}" in ''|--*) printf 'error: --target requires a value\n' >&2; exit 1 ;; esac
        [ "$_target_seen" -eq 0 ] || { printf 'error: --target given twice\n' >&2; exit 1; }
        _target_seen=1
        [ -z "$positional_slug" ] || { printf 'error: --target cannot be combined with a positional slug\n' >&2; exit 1; }
        target="${2:-}"; explicit_target=1; shift 2 ;;
      --target=*)
        [ "$_target_seen" -eq 0 ] || { printf 'error: --target given twice\n' >&2; exit 1; }
        _target_seen=1
        target="${1#--target=}"
        [ -n "$target" ] || { printf 'error: --target requires a value\n' >&2; exit 1; }
        [ -z "$positional_slug" ] || { printf 'error: --target cannot be combined with a positional slug\n' >&2; exit 1; }
        explicit_target=1; shift ;;
      -*)
        printf 'error: unknown flag %s\n' "$1" >&2
        exit 1 ;;
      *)
        [ -n "$1" ] || { printf 'error: empty argument\n' >&2; exit 1; }
        if [ -z "$target" ] && [ -z "$positional_slug" ]; then
          positional_slug="$1"; target="$1"; explicit_target=1
        else
          printf 'error: unexpected argument %s\n' "$1" >&2
          exit 1
        fi
        shift ;;
    esac
  done
  case "$target" in
    wt/*) target="${target#wt/}" ;;
  esac
  if [ -n "$target" ] && ! valid_slug "$target"; then
    printf 'error: invalid lease name %s (expected slugify output)\n' "$target" >&2
    exit 1
  fi
}

# Oldest submitted lease in the merge snapshot: the FIFO head that owns the next merge.
# rc 0 with an empty head means no submitted lease (proved); non-zero means the snapshot
# could not be read — unknown, never "no head": the caller refuses on it instead of
# skipping the FIFO guard and landing out of order.
fifo_head() {
  jq -r '[ .leases | to_entries[] | select(.value.status=="submitted") ]
         | sort_by(.value.submittedAt // .value.createdAt // "") | .[0].key // empty' "$(merge_state_snapshot)" 2>/dev/null
}

# FIFO guard: refuse to land a non-head lease out of order unless --force, or wait
# with --wait-for-turn until this lease reaches the head. $1=slug $2=force $3=wait_for_turn.
# Every refusal/usage message stays byte-identical to the inline block it replaces.
merge_next_wait_for_fifo_head() {
  local slug="$1" force="$2" wait_for_turn="$3"
  local head
  if ! head=$(fifo_head); then
    printf 'error: could not determine the FIFO head (state read failed); refusing to land %s without the FIFO guard (dev untouched)\n' "$slug" >&2
    exit 1
  fi
  if [ -n "$head" ] && [ "$slug" != "$head" ] && [ "$force" -eq 0 ]; then
    if [ "$wait_for_turn" -eq 1 ]; then
      local turn_timeout="${COORDINATOR_WAIT_FOR_TURN_TIMEOUT-300}" turn_deadline
      case "$turn_timeout" in
        '')
          printf 'warning: COORDINATOR_WAIT_FOR_TURN_TIMEOUT=%s is not a number; using 300\n' "$turn_timeout" >&2
          turn_timeout=300 ;;
        *[!0-9]*)
          printf 'warning: COORDINATOR_WAIT_FOR_TURN_TIMEOUT=%s is not a number; using 300\n' "$turn_timeout" >&2
          turn_timeout=300 ;;
      esac
      turn_deadline=$(( $(now_epoch) + turn_timeout ))
      printf 'fifo: %s is not the queue head (%s is); waiting up to %ss for the turn\n' "$slug" "$head" "$turn_timeout" >&2
      while :; do
        if ! head=$(fifo_head); then
          printf 'error: could not determine the FIFO head (state read failed) while waiting for the turn; refusing to land %s without the FIFO guard (dev untouched)\n' "$slug" >&2
          exit 1
        fi
        [ -z "$head" ] && head="$slug"
        [ "$slug" = "$head" ] && break
        if [ "$(now_epoch)" -ge "$turn_deadline" ]; then
          printf 'error: timed out after %ss waiting for %s to reach the FIFO head (head: %s)\n' "$turn_timeout" "$slug" "$head" >&2
          printf 'recovery: land earlier leases first, or re-run with --force to override the FIFO guard\n' >&2
          exit 1
        fi
        sleep 1
      done
      printf 'fifo: %s is now the queue head\n' "$slug"
    else
      printf 'error: lease %s is not the FIFO head (%s is); land earlier leases first, or re-run with --wait-for-turn or --force\n' "$slug" "$head" >&2
      exit 1
    fi
  fi
}

# In-lock preflight phase of do_merge_next: authoritative lease re-read + merge-owner
# record, stale scratch pruning, main-clean check, stale-base refusal (incl. the
# --wait auto-rebase), worktree drift guard, and the exempt-dirt state stash timed
# to the trial merge. $1=slug $2=epoch $3=wait. Deliberately declares NO locals for
# branch/lease_status/dev_tip/merge_base/wt_rel/wt_abs/recorded/auto_rebased/
# rebase_wt/rebase_branch: bash dynamic scope resolves them to do_merge_next's
# locals at call time, exactly as the inline block did, and later phases read
# dev_tip/wt_abs/auto_rebased back through the same names. fail() exits from here
# identically (dev untouched on every refusal).
merge_next_preflight() {
  local slug="$1" epoch="$2" wait="$3"
  # Re-read lease inside the state lock and record merge owner atomically.
  state_lock
  local lease_read_failed=0
  if ! lease_status=$(lease_field "$slug" status); then lease_status=""; lease_read_failed=1; fi
  if ! branch=$(lease_field "$slug" branch "wt/$slug"); then branch=""; lease_read_failed=1; fi
  if [ "$lease_read_failed" -eq 1 ] || [ "$lease_status" != "submitted" ] || [ "$branch" != "wt/$slug" ]; then
    state_write_filter '.mergeLock = null'
    state_unlock
    : > "$lock_file" 2>/dev/null || true
    rm -f "$lock_dir/holder" 2>/dev/null || true
    rmdir "$lock_dir" 2>/dev/null || true
    if command -v flock >/dev/null 2>&1; then flock -u 9 2>/dev/null || true; fi
    { exec 9>&-; } 2>/dev/null || true
    trap - EXIT TERM INT HUP
    if [ "$lease_read_failed" -eq 1 ]; then
      printf 'error: could not read lease %s from coordinator state (state read failed); refusing to merge\n' "$slug" >&2
    elif [ "$branch" != "wt/$slug" ]; then
      printf 'error: lease %s records branch %s, expected wt/%s; refusing to merge an untrusted ref\n' "$slug" "$branch" "$slug" >&2
    else
      printf 'error: lease %s is %s, expected submitted\n' "$slug" "${lease_status:-<missing>}" >&2
    fi
    exit 1
  fi
  state_write_filter --arg s "$slug" --arg b "$branch" --arg scratch "$scratch" --arg pid "$$" --arg ts "$started_iso" \
    '.mergeLock = {slug: $s, branch: $b, scratch: $scratch, pid: ($pid|tonumber), startedAt: $ts}'
  state_unlock

  # Prune scratch branches from interrupted merges only once they are definitively stale (last commit
  # older than the 60-minute stale-lock window) AND fully contained in dev — i.e. there is nothing
  # left to recover. A scratch not on dev may hold a verified-green merged result whose merge was
  # interrupted; deleting it would discard the advertised recovery path, so keep it.
  local _scratch _ts_now _ts_branch _scratch_list
  _ts_now=$(now_epoch)
  if ! _scratch_list=$(git -C "$MAIN_ROOT" branch --format='%(refname:short)' --list 'merge-check-*' 2>/dev/null); then
    printf 'warning: could not list scratch branches; prune skipped\n' >&2
    _scratch_list=""
  fi
  for _scratch in $_scratch_list; do
    if ! _ts_branch=$(git -C "$MAIN_ROOT" log -1 --format=%ct "$_scratch" 2>/dev/null); then
      printf 'warning: could not read the commit time of scratch branch %s; keeping it\n' "$_scratch" >&2
      continue
    fi
    if [ $((_ts_now - _ts_branch)) -gt "$STALE_SECONDS" ] && git -C "$MAIN_ROOT" merge-base --is-ancestor "$_scratch" "$DEV_BRANCH" 2>/dev/null; then
      # The branch may still be checked out in its merge worktree (an interrupted or
      # failed landing): `git branch -D` refuses to delete a branch used by a linked
      # worktree, silently leaking both. Remove the worktree first, saving any
      # uncommitted work as a ref; a worktree that cannot be removed keeps its branch.
      if ! safe_remove_worktree "$MAIN_ROOT/$WORKTREE_DIR/wt-${_scratch}" "$_scratch" "stale scratch"; then
        printf 'warning: could not remove stale scratch worktree for %s; keeping its branch\n' "$_scratch" >&2
        continue
      fi
      git -C "$MAIN_ROOT" branch -D "$_scratch" >/dev/null 2>&1 || true
    fi
  done

  # Self-cleanup: compact the advancement ledger under the merge lock (its only reader
  # already bounds itself to the same tail, so the kept bytes are reader-identical).
  # Best-effort by design — a cleanup failure must never block a merge — and repos
  # without the script skip entirely.
  if [ -f "$MAIN_ROOT/script/gate/selfcleanup.ts" ] && command -v bun >/dev/null 2>&1; then
    (cd "$MAIN_ROOT" && bun script/gate/selfcleanup.ts --apply --only ledger >/dev/null 2>&1) || printf 'warning: advancement ledger compaction skipped (selfcleanup failed)\n' >&2
  fi

  # The main checkout must be on dev and tracked-clean at the start of the merge step.
  if ! require_main_clean "merge"; then
    release_merge_lock
    exit 1
  fi

  if ! git -C "$MAIN_ROOT" show-ref --verify --quiet "refs/heads/$branch"; then
    fail "branch $branch not found" "restore or re-create the branch, then re-run merge-next"
  fi

  # Refuse stale-base leases loudly before any merge work; dev must be untouched on failure.
  # An unreadable dev tip or merge-base is unknown, not "not stale": folding it to '' used
  # to skip this guard (and every [ -n "$dev_tip" ] deletion guard downstream) entirely.
  dev_tip=$(git -C "$MAIN_ROOT" rev-parse "$DEV_BRANCH" 2>/dev/null || printf '')
  merge_base=$(git -C "$MAIN_ROOT" merge-base "$DEV_BRANCH" "$branch" 2>/dev/null || printf '')
  if [ -z "$dev_tip" ] || [ -z "$merge_base" ]; then
    fail "could not read the $DEV_BRANCH tip or the merge-base with $branch (git probe failed); refusing to skip the stale-base guard (dev untouched)" \
      "retry coordinator merge-next once git can read $DEV_BRANCH and $branch in $MAIN_ROOT"
  fi
  # The fast-forward overwrites untracked files in the main checkout without a preflight of its
  # own: git refuses only at merge time, after the whole gate ran, with a raw error and no fix.
  # Refuse early and name the colliding paths. Ignored files are excluded, as git treats those
  # as expendable during checkout.
  local _merge_touched _main_untracked _collisions
  if _merge_touched=$(git -C "$MAIN_ROOT" diff --name-only "$dev_tip" "$branch" 2>/dev/null); then
    if _main_untracked=$(git -C "$MAIN_ROOT" ls-files --others --exclude-standard 2>/dev/null); then
      _collisions=""
      if [ -n "$_merge_touched" ] && [ -n "$_main_untracked" ]; then
        _collisions=$(comm -12 <(printf '%s\n' "$_main_untracked" | sort) <(printf '%s\n' "$_merge_touched" | sort))
      fi
      if [ -n "$_collisions" ]; then
        fail "the fast-forward would overwrite untracked files in $MAIN_ROOT: $(printf '%s' "$_collisions" | tr '\n' ' ')" \
          "move, commit, or gitignore those files, then re-run merge-next"
      fi
    else
      printf 'preflight: warning: could not list untracked files in %s; untracked-collision check skipped\n' "$MAIN_ROOT" >&2
    fi
  else
    printf 'preflight: warning: could not list the files %s changes; untracked-collision check skipped\n' "$branch" >&2
  fi
  if [ "$merge_base" != "$dev_tip" ]; then
    if ! recorded=$(lease_field "$slug" worktree); then
      fail "could not read the worktree field of lease $slug (state read failed); refusing to act on it (dev untouched)" \
        "fix the worktree field in .goal-loop/coordinator/state.json for $slug, then re-run merge-next"
    fi
    if ! wt_rel=$(contained_worktree_rel "$slug" "$recorded"); then
      fail "lease $slug records a worktree outside $WORKTREE_DIR/; refusing to act on it" \
        "fix the worktree field in .goal-loop/coordinator/state.json for $slug, then re-run merge-next"
    fi
    wt_abs="$MAIN_ROOT/$wt_rel"
    if [ "$wait" -eq 1 ]; then
      # --wait: rebase the target onto the current dev in a throwaway worktree (never the claimant's),
      # then advance the submitted branch ref. update-ref is used instead of `git branch -f`
      # because $branch is checked out in the claimant's worktree. No gate runs here: the
      # merged-tree gate below validates the exact tree that lands (rebased tip plus the
      # pipeline's docs commits), so a second full check on the rebased tree only held the
      # merge lock for another whole suite run.
      rebase_branch="rebase-check-${slug}-${epoch}-$$"
      rebase_wt="$MAIN_ROOT/$WORKTREE_DIR/wt-${rebase_branch}"
      if ! repo_dir_contained "$MAIN_ROOT" "$rebase_wt" >/dev/null; then
        fail "refusing to create auto-rebase worktree $rebase_wt outside $MAIN_ROOT or with an unresolved path" \
          "fix the configured worktreeDir or its symlink, then re-run coordinator merge-next --wait"
      fi
      printf 'rebase: %s is stale (dev moved); auto-rebasing onto %s under --wait\n' "$slug" "$DEV_BRANCH"
      if ! git -C "$MAIN_ROOT" branch "$rebase_branch" "$branch" >/dev/null 2>&1; then
        fail "cannot create rebase branch $rebase_branch"
      fi
      if ! git -C "$MAIN_ROOT" worktree add "$rebase_wt" "$rebase_branch" >/dev/null 2>&1; then
        fail "cannot create rebase worktree $rebase_wt"
      fi
      ensure_node_modules "$rebase_wt"
      if ! (cd "$rebase_wt" && git rebase "$DEV_BRANCH" >/dev/null 2>&1); then
        (cd "$rebase_wt" && git rebase --abort >/dev/null 2>&1) || true
        fail "auto-rebase of $branch onto $DEV_BRANCH hit a conflict; dev untouched" \
          "resolve in $rebase_wt (git rebase $DEV_BRANCH, fix, git rebase --continue), re-run '$(check_advice_cmd "$rebase_wt")', then coordinator merge-next --wait"
      fi
      local rebased_tip
      rebased_tip=$(git -C "$rebase_wt" rev-parse HEAD 2>/dev/null || printf '')
      [ -n "$rebased_tip" ] || fail "could not read the rebased tip; dev untouched"
      # Sync the claimant's worktree forward BEFORE the ref moves, while its index still is the
      # honest old tip. Otherwise every rebased file reads as uncommitted work there and the
      # cleanup preserves the rebase delta itself as a "saved ref" (applying it would revert this
      # merge). read-tree -m -u carries non-conflicting local changes forward and refuses
      # (changing nothing) when they conflict, so real work is never lost; on refusal the
      # existing saved-ref path preserves it as before.
      local wt_synced=0
      if [ -d "$wt_abs" ] && [ "$(git -C "$wt_abs" symbolic-ref -q HEAD 2>/dev/null || printf '')" = "refs/heads/$branch" ] &&
         git -C "$wt_abs" read-tree -m -u "$branch" "$rebased_tip" >/dev/null 2>&1; then
        wt_synced=1
        printf 'drift: synced %s to the rebased tip (no worktree work lost)\n' "$wt_rel" >&2
      fi
      if ! git -C "$MAIN_ROOT" update-ref "refs/heads/$branch" "$rebased_tip"; then
        [ "$wt_synced" -eq 1 ] && git -C "$wt_abs" read-tree -m -u "$rebased_tip" "$branch" >/dev/null 2>&1
        fail "could not advance $branch to its rebased tip; dev untouched"
      fi
      auto_rebased=1
      printf 'rebase: %s advanced to %s\n' "$branch" "${rebased_tip:0:12}"
      safe_remove_worktree "$rebase_wt" "$rebase_branch" "auto-rebase" >/dev/null 2>&1 || true
      git -C "$MAIN_ROOT" branch -D "$rebase_branch" >/dev/null 2>&1 || true
      rebase_wt=""; rebase_branch=""
      merge_base=$(git -C "$MAIN_ROOT" merge-base "$DEV_BRANCH" "$branch" 2>/dev/null || printf '')
      [ "$merge_base" = "$dev_tip" ] || fail "auto-rebase did not put $branch on the current $DEV_BRANCH tip; dev untouched"
    else
      fail "lease $slug is stale: merge-base($DEV_BRANCH,$branch) is not $DEV_BRANCH tip (dev moved under it); dev untouched" \
        "git -C $wt_abs fetch && git -C $wt_abs rebase $DEV_BRANCH, resolve conflicts, git -C $wt_abs add <resolved>, git -C $wt_abs rebase --continue, re-run '$(check_advice_cmd "$wt_abs")' in $wt_abs, then coordinator merge-next --wait (auto-rebase) or plain merge-next with the manual rebase"
    fi
  fi

  # Worktree drift guard: a submitted worktree whose HEAD moved past the submitted branch means the agent kept
  # committing after submit — the branch we would merge is not the work it validated. Refuse, dev untouched.
  # Uncommitted bytes are NOT a failure: the existing saved-ref mechanism preserves them (see below); report them.
  if ! recorded=$(lease_field "$slug" worktree); then
    fail "could not read the worktree field of lease $slug (state read failed); refusing to act on it (dev untouched)" \
      "fix the worktree field in .goal-loop/coordinator/state.json for $slug, then re-run merge-next"
  fi
  if ! wt_rel=$(contained_worktree_rel "$slug" "$recorded" "" 1); then
    fail "lease $slug records a worktree outside $WORKTREE_DIR/; refusing to act on it" \
      "fix the worktree field in .goal-loop/coordinator/state.json for $slug, then re-run merge-next"
  fi
  warn_legacy_lease_path "$wt_rel"
  wt_abs="$MAIN_ROOT/$wt_rel"
  # Present-but-not-a-directory (looped/dangling link) cannot be verified against
  # the branch, so the drift guard must refuse here — skipping it as "absent"
  # would merge without ever checking for post-submit drift. A truly absent
  # worktree skips the guard as before.
  if present_or_unknown "$wt_abs" && [ ! -d "$wt_abs" ]; then
    fail "lease $slug worktree $wt_rel is present but not a directory (looped or dangling link); cannot verify it against submitted branch $branch; dev untouched" \
      "fix the worktree path at $wt_abs (restore the directory or remove the looped link), then re-run coordinator merge-next"
  fi
  if [ -d "$wt_abs" ]; then
    local wt_head br_head loose
    wt_head=$(git -C "$wt_abs" rev-parse HEAD 2>/dev/null || printf '')
    br_head=$(git -C "$MAIN_ROOT" rev-parse "$branch" 2>/dev/null || printf '')
    # An unreadable HEAD on either side is unknown drift, not no drift: folding it to ''
    # used to skip this guard and land the branch while divergent worktree HEAD work was
    # orphaned by the cleanup that follows.
    if [ -z "$wt_head" ] || [ -z "$br_head" ]; then
      fail "could not read the worktree HEAD or the $branch tip for lease $slug; refusing to skip the drift guard (dev untouched)" \
        "retry coordinator merge-next once git can read HEAD in $wt_abs and $branch in $MAIN_ROOT"
    fi
    if [ "$wt_head" != "$br_head" ]; then
      if [ "$auto_rebased" -eq 1 ]; then
        # Expected: we advanced the branch ref in --wait's auto-rebase; the claimant's worktree is
        # intentionally left alone. Its uncommitted bytes are preserved by finish_merged_lease's
        # safe_remove_worktree, so nothing is destroyed.
        printf 'drift: %s worktree HEAD %s trails auto-rebased branch %s; uncommitted bytes will be preserved\n' "$slug" "${wt_head:0:12}" "${br_head:0:12}" >&2
      else
        fail "worktree drift for lease $slug: worktree HEAD $wt_head differs from submitted branch $branch tip $br_head; dev untouched" \
          "discard the post-submit commits (git -C $wt_abs reset --hard $branch) then re-run coordinator merge-next; a submitted lease cannot be re-submitted — to land different work, release + re-claim a fresh lease"
      fi
    fi
    # A failed status must not read as "no drift": name it, then let the merge
    # proceed on the submitted branch tip (preservation stays fail-closed in
    # safe_remove_worktree when the lease worktree is cleaned up).
    local loose_raw
    if loose_raw=$(git -C "$wt_abs" status --porcelain 2>/dev/null); then
      loose=$(printf '%s\n' "$loose_raw" | grep -v ' \.goal-loop/coordinator/state\.json$' | grep -v ' \.term/coordinator/state\.json$' | grep -c . || true)
      if [ "${loose:-0}" != "0" ]; then
        printf 'drift: worktree %s has %s uncommitted change(s); they are preserved as a saved ref (never merged)\n' "$wt_rel" "$loose" >&2
      fi
    else
      printf 'drift: could not inspect uncommitted work in %s (git status failed); merge proceeds on the submitted branch tip\n' "$wt_rel" >&2
    fi
  fi

  # Stash the exempt dirt for the trial merge (see above): the worktree copy must equal HEAD for the
  # merge to touch the file, and the submitted lease record it carries must survive the merge.
  # An untracked live state (just migrated in from the legacy .term/ dir) is stashed and
  # removed too, so the fast-forward can check out the tracked copy without an
  # untracked-file collision; restore_state_stash unions it back afterwards.
  local state_tracked=0
  if git -C "$MAIN_ROOT" ls-files --error-unmatch -- .goal-loop/coordinator/state.json >/dev/null 2>&1; then state_tracked=1; fi
  if [ -f "$STATE_FILE" ] && { [ "$state_tracked" -eq 0 ] ||
     ! git -C "$MAIN_ROOT" diff --quiet -- .goal-loop/coordinator/state.json ||
     ! git -C "$MAIN_ROOT" diff --cached --quiet -- .goal-loop/coordinator/state.json; }; then
    STATE_STASH="$(mktemp "$DATA_DIR/.state-stash.XXXXXX")" || {
      fail "cannot create state stash in $DATA_DIR"
    }
    # Hold the state mutex across the whole snapshot+restore. A concurrent claim writes state.json
    # under this same lock; without it, `git restore` here can overwrite a lease the claim just
    # added, and that lease then vanishes from both the live state and the stash replay (it is in
    # neither the pre-merge snapshot nor the HEAD copy the restore installs).
    state_lock
    cp "$STATE_FILE" "$STATE_STASH" || {
      state_unlock
      rm -f "$STATE_STASH"
      STATE_STASH=""
      fail "cannot read $STATE_FILE"
    }
    # Publish the snapshot path so a concurrent submit can queue during this merge
    # (see merge_state_snapshot); restore_state_stash removes this pointer.
    printf '%s\n' "$STATE_STASH" > "$DATA_DIR/.merge-lock/state-stash" 2>/dev/null || true
    # Test hook: pause between snapshot and restore so a concurrent claim can be interleaved
    # deterministically. The marker lets the test know the snapshot was taken. Never set in production.
    if [ -n "${COORDINATOR_TEST_STATE_STASH_MARKER:-}" ]; then
      : > "$COORDINATOR_TEST_STATE_STASH_MARKER" 2>/dev/null || true
      if [ -n "${COORDINATOR_TEST_STATE_STASH_SLEEP:-}" ]; then
        sleep "$COORDINATOR_TEST_STATE_STASH_SLEEP"
      fi
    fi
    if [ "$state_tracked" -eq 1 ]; then
      if ! git -C "$MAIN_ROOT" restore --staged --worktree -- .goal-loop/coordinator/state.json; then
        state_unlock
        rm -f "$STATE_STASH"
        STATE_STASH=""
        fail "cannot reset .goal-loop/coordinator/state.json for the merge"
      fi
    else
      rm -f "$STATE_FILE"
    fi
    state_unlock
  fi
}

# Merged-tree docs phase of do_merge_next: SPEC count probe, per-slug changelog-pending
# fold, pipeline-owned docs insert (docs-auto), and docs-watch regeneration, each
# committed on the scratch branch in the original order. $1=slug $2=scratch
# $3=merge_wt $4=branch $5=dev_tip. Refusals exit through fail() (dev untouched).
merge_next_docs_fold() {
  local slug="$1" scratch="$2" merge_wt="$3" branch="$4" dev_tip="$5"
  # Counts are computed by script/gate/spec-check.ts at gate time; nothing is stored in SPEC.md, so
  # there is no marker to re-count and no SPEC.md rewrite. Run the count probe as an early preflight —
  # unless the merged-tree gate already runs it: when the resolved gate is this repo's own
  # `bun run check` and its script chain includes check:spec, the standalone probe would run
  # the whole suite a second time under the merge lock for the same verdict.
  local spec_note="spec-check: not present in the merged tree; count probe skipped (non-repo fixture or no script/gate/spec-check.ts)"
  local gate_includes_spec=0 tree_rc=1
  if [ "$(resolve_check_cmd "$merge_wt")" = "bun run check" ] && [ -f "$merge_wt/package.json" ]; then
    case "$(jq -r '.scripts.check // ""' "$merge_wt/package.json" 2>/dev/null || printf '')" in
      *check:spec*|*spec-check*|*check-runner*) gate_includes_spec=1 ;;
    esac
  fi
  if [ "$gate_includes_spec" -eq 1 ]; then
    spec_note="spec-check: covered by the merged-tree gate (bun run check includes check:spec); standalone preflight skipped"
  elif [ "${COORDINATOR_SKIP_SPEC_WRITE:-0}" != "1" ] && command -v bun >/dev/null 2>&1 && present_or_unknown "$merge_wt/script/gate/spec-check.ts"; then
    if (cd "$merge_wt" && bun script/gate/spec-check.ts); then
      spec_note="spec-check: counts computed at gate time on $scratch (no marker to re-count)"
    else
      fail "spec-check failed in the merged tree (red suite or probe failure); dev untouched" \
        "fix the branch so 'bun test' is green in the merged tree, then re-run coordinator merge-next"
    fi
  fi
  # A branch that deleted the probe the dev tip carries must not land as a silent skip:
  # only repos that never had script/gate/spec-check.ts (non-repo fixtures) skip here.
  # An unknown probe answer (rc 2) is neither deletion nor never-carried: refuse on it.
  if [ "$gate_includes_spec" -eq 0 ] && [ "${COORDINATOR_SKIP_SPEC_WRITE:-0}" != "1" ] && [ -n "$dev_tip" ] && ! present_or_unknown "$merge_wt/script/gate/spec-check.ts"; then
    committed_tree_has "$dev_tip" "script/gate/spec-check.ts"; tree_rc=$?
    if [ "$tree_rc" -eq 2 ]; then
      fail "could not verify whether script/gate/spec-check.ts existed at the $DEV_BRANCH tip (presence probe failed); refusing to skip the spec count probe on an unknown (dev untouched)" \
        "retry the merge once git can read the $DEV_BRANCH tip, or set COORDINATOR_SKIP_SPEC_WRITE=1 to skip the probe deliberately"
    fi
    if [ "$tree_rc" -eq 0 ]; then
      fail "merged tree lost script/gate/spec-check.ts (present at the dev tip); refusing to skip the spec count probe silently (dev untouched)" \
        "restore script/gate/spec-check.ts in the branch, or set COORDINATOR_SKIP_SPEC_WRITE=1 to skip the probe deliberately"
    fi
  fi
  printf '%s\n' "$spec_note"

  # Changelog notes live in per-slug pending files so parallel agents never race docs/changelog.html.
  # Fold them into the shared page here and delete the pending files; docs-watch restamps afterwards.
  # Fold the canonical .goal-loop/changelog-pending and, during the migration window, a
  # pre-migration branch's legacy .term/changelog-pending; each dir folds and commits separately.
  local pending_dirs=("$merge_wt/.goal-loop/changelog-pending")
  if [ -d "$merge_wt/.term/changelog-pending" ] || [ -L "$merge_wt/.term/changelog-pending" ]; then
    pending_dirs+=("$merge_wt/.term/changelog-pending")
  fi
  local pending_dir pending_real pending_expected merge_real
  if ! merge_real=$(repo_dir_contained "$MAIN_ROOT" "$merge_wt"); then
    fail "merge worktree $merge_wt is outside $MAIN_ROOT or cannot be resolved safely; refusing to fold pending notes (dev untouched)" \
      "fix the configured worktreeDir or its symlink, then re-run coordinator merge-next"
  fi
  for pending_dir in "${pending_dirs[@]}"; do
    if [ "${COORDINATOR_SKIP_CHANGELOG_FOLD:-0}" != "1" ]; then
      if ! pending_real=$(repo_dir_contained "$MAIN_ROOT" "$pending_dir"); then
        fail "changelog pending path $pending_dir is outside $MAIN_ROOT or cannot be resolved safely; cannot fold pending notes (dev untouched)" \
          "replace the changelog-pending entry with a real directory inside the repository, then re-run coordinator merge-next"
      fi
      if ! present_or_unknown "$pending_dir"; then
        continue
      fi
      pending_expected="$merge_real/${pending_dir#"$merge_wt"/}"
      if [ "$pending_real" != "$pending_expected" ]; then
        fail "changelog pending path $pending_dir contains a symlink; refusing to read or delete notes through it (dev untouched)" \
          "replace the changelog-pending entry with a real directory inside the merged worktree, then re-run coordinator merge-next"
      fi
      if [ ! -d "$pending_real" ] || ! ls -A "$pending_real" >/dev/null 2>&1; then
        fail "changelog pending path $pending_dir is not a readable directory; cannot fold pending notes (dev untouched)" \
          "replace the changelog-pending entry with a real directory in the branch, then re-run coordinator merge-next"
      fi
      local changelog="$merge_wt/docs/changelog.html"
      local fold_marker="" tmp_changelog
      local p folded=0
      for p in "$pending_real"/*.md; do
        # A pending note is agent-authored branch content. A committed symlink would make `cat`
        # read any file readable on this machine and publish its bytes into docs/changelog.html.
        # Check -L before -f: a looped/dangling note fails -f and would otherwise be skipped
        # silently, losing the note with no trace.
        if [ -L "$p" ]; then
          printf 'warning: skipping symlinked changelog note %s\n' "$p" >&2
          continue
        fi
        [ -f "$p" ] || continue
        local note
        # A read failure is not an empty note: folding it to "" dropped the
        # agent-authored note and landed without it. Refuse the merge instead;
        # a proved-empty note still skips below.
        if ! note=$(cat "$p" 2>/dev/null); then
          fail "could not read the pending changelog note $p; refusing to drop it silently (dev untouched)" \
            "make the note on $branch a readable regular file, then re-run coordinator merge-next"
        fi
        [ -z "$note" ] && continue
        if [ ! -f "$changelog" ]; then
          fail "docs/changelog.html is missing in the merge worktree; cannot fold $p" \
            "restore docs/changelog.html on $branch, then re-run coordinator merge-next"
        fi
        if [ -z "$fold_marker" ]; then
          # Insert before the closing tags so the note stays inside the document. Older
          # pages without a body tag still have the changelog table's end marker.
          if grep -q '</body>' "$changelog"; then
            fold_marker='</body>'
          elif grep -qF '<!-- changes:end -->' "$changelog"; then
            fold_marker='<!-- changes:end -->'
          else
            fail "docs/changelog.html has no fold marker (expected </body> or <!-- changes:end -->)" \
              "add a fold marker to docs/changelog.html on $branch, then re-run coordinator merge-next"
          fi
        fi
        tmp_changelog="$changelog.fold.tmp"
        # Escape HTML metacharacters while preserving complete comments. Reject an unclosed
        # comment instead of letting it swallow the fold marker or the rest of the page.
        if ! CHANGELOG_FOLD_MARKER="$fold_marker" CHANGELOG_FOLD_NOTE="$note" awk '
          function escape_html_char(character) {
            if (character == "&") return "&amp;"
            if (character == "<") return "&lt;"
            if (character == ">") return "&gt;"
            if (character == "\"") return "&quot;"
            return character
          }
          function sanitize_note(text,    sanitized, position, character, in_comment) {
            sanitized = ""
            in_comment = 0
            for (position = 1; position <= length(text); position++) {
              character = substr(text, position, 1)
              if (!in_comment && substr(text, position, 4) == "<!--") {
                sanitized = sanitized "<!--"
                in_comment = 1
                position += 3
                continue
              }
              if (in_comment && substr(text, position, 3) == "-->") {
                sanitized = sanitized "-->"
                in_comment = 0
                position += 2
                continue
              }
              sanitized = sanitized escape_html_char(character)
            }
            if (in_comment) exit 3
            return sanitized
          }
          BEGIN { fold_note = sanitize_note(ENVIRON["CHANGELOG_FOLD_NOTE"]) }
          !inserted && index($0, ENVIRON["CHANGELOG_FOLD_MARKER"]) > 0 {
            print fold_note
            inserted = 1
          }
          { print }
          END { if (!inserted) exit 2 }
        ' "$changelog" > "$tmp_changelog"; then
          rm -f "$tmp_changelog"
          fail "could not insert the pending note at the fold marker in docs/changelog.html" \
            "inspect $merge_wt/docs/changelog.html, then re-run coordinator merge-next"
        fi
        mv "$tmp_changelog" "$changelog"
        rm -f "$p"
        folded=1
      done
      if [ "$folded" -eq 1 ]; then
        rmdir "$pending_dir" 2>/dev/null || true
        local pending_add_paths=(docs/changelog.html)
        if [ "$pending_dir" = "$merge_wt/.goal-loop/changelog-pending" ]; then
          pending_add_paths+=(.goal-loop/changelog-pending)
        else
          pending_add_paths+=(.term/changelog-pending)
        fi
        if ! git -C "$merge_wt" add -A -- "${pending_add_paths[@]}" ||
           ! git -C "$merge_wt" commit -q -m "docs: fold changelog pending for $slug"; then
          fail "could not commit the folded changelog on $scratch; dev untouched" \
            "inspect the merge worktree $merge_wt (git status), fix the cause, then re-run coordinator merge-next"
        fi
        printf 'docs: folded changelog pending for %s on %s\n' "$slug" "$scratch"
      fi
    fi
  done

  # Pipeline-owned docs, no hand editing: insert a factual `behavior-change` note for this slug when
  # absent (preserving agent-authored and folded pending notes) and ensure the per-slug SPEC anchor,
  # folding a .goal-loop/spec-pending/<slug>.md note into it when the lease committed one.
  # docs-watch runs afterwards to regenerate stamps + the changelog table; committed on the scratch branch.
  if [ "${COORDINATOR_SKIP_DOCS_AUTO:-0}" != "1" ] && command -v bun >/dev/null 2>&1 && present_or_unknown "$merge_wt/script/gate/docs-auto.ts"; then
    # docs-auto deletes the pending note it folds, so remember before it runs whether the
    # branch carries one (tracked: a pathspec git add can stage the deletion from).
    local spec_pending_tracked=0
    if [ -n "$(git -C "$merge_wt" ls-files -- .goal-loop/spec-pending 2>/dev/null)" ]; then
      spec_pending_tracked=1
    fi
    local docs_auto_out docs_auto_rc
    docs_auto_out=$(cd "$merge_wt" && bun script/gate/docs-auto.ts "$slug" "${dev_tip:-$DEV_BRANCH}" 2>&1)
    docs_auto_rc=$?
    if [ "$docs_auto_rc" -ne 0 ]; then
      printf '%s\n' "$docs_auto_out" >&2
      fail "docs-auto failed in the merged tree; dev untouched" \
        "fix docs/changelog.html or SPEC.md in the branch, then re-run coordinator merge-next"
    fi
    printf '%s\n' "$docs_auto_out"
    # docs-auto owns four pages, not two: besides the live changelog and SPEC it rotates
    # the oldest changelog notes into specs/archive/changelog-behavior-changes.html and
    # archived SPEC blocks into specs/archive/workstreams.md. Committing only the live
    # pages left a rotation's archive write uncommitted in the merge worktree, so the
    # notes were gone from the live page and never arrived in the archive (they survived
    # only as stashed scratch work). Include each archive only when it exists: git add
    # refuses an unmatched pathspec, and a project without one has nothing to commit.
    local -a docs_auto_paths=(docs/changelog.html SPEC.md)
    if [ "$spec_pending_tracked" -eq 1 ]; then docs_auto_paths+=(.goal-loop/spec-pending); fi
    local archive_rel
    for archive_rel in specs/archive/changelog-behavior-changes.html specs/archive/workstreams.md; do
      if present_or_unknown "$merge_wt/$archive_rel"; then docs_auto_paths+=("$archive_rel"); fi
    done
    if ! git -C "$merge_wt" diff --quiet -- "${docs_auto_paths[@]}"; then
      if ! git -C "$merge_wt" add -- "${docs_auto_paths[@]}" ||
         ! git -C "$merge_wt" commit -q -m "docs: refresh auto docs for $slug"; then
        fail "could not commit auto docs on $scratch; dev untouched" \
          "inspect the merge worktree $merge_wt (git status), fix the cause, then re-run coordinator merge-next"
      fi
      printf 'docs: auto docs refreshed for %s on %s\n' "$slug" "$scratch"
    else
      printf 'docs: auto docs already accurate for %s on %s\n' "$slug" "$scratch"
    fi
  fi

  # The changelog is pipeline-owned too: regenerate it (and page stamps) on the merged tree and
  # commit the result on the scratch branch, so parallel agents never race docs/changelog.html.
  if [ "${COORDINATOR_SKIP_DOCS_WATCH:-0}" != "1" ] && command -v bun >/dev/null 2>&1 && present_or_unknown "$merge_wt/script/gate/docs-watch.ts"; then
    local local_docs_out local_docs_rc
    local_docs_out=$(cd "$merge_wt" && bun script/gate/docs-watch.ts once 2>&1)
    local_docs_rc=$?
    if [ "$local_docs_rc" -eq 0 ]; then
      if ! git -C "$merge_wt" diff --quiet -- docs/; then
        if git -C "$merge_wt" add docs/ && git -C "$merge_wt" commit -q -m "docs: refresh changelog and stamps on the merged tree"; then
          printf 'docs: changelog and page stamps refreshed on %s\n' "$scratch"
        else
          fail "could not commit the docs refresh on $scratch; dev untouched" \
            "inspect the merge worktree $merge_wt (git status), fix the cause, then re-run coordinator merge-next"
        fi
      else
        printf 'docs: changelog and stamps already accurate on the merged tree\n'
      fi
    else
      printf '%s\n' "$local_docs_out" >&2
      fail "docs-watch once failed in the merged tree; dev untouched" \
        "fix docs freshness in the branch (bun script/gate/docs-watch.ts once and commit), then re-run coordinator merge-next"
    fi
  fi
  # Same deletion guard as the spec probe: a branch that deleted docs-watch.ts must not
  # land with regeneration silently skipped; repos that never carried it still skip.
  if [ "${COORDINATOR_SKIP_DOCS_WATCH:-0}" != "1" ] && [ -n "$dev_tip" ] && ! present_or_unknown "$merge_wt/script/gate/docs-watch.ts"; then
    committed_tree_has "$dev_tip" "script/gate/docs-watch.ts"; tree_rc=$?
    if [ "$tree_rc" -eq 2 ]; then
      fail "could not verify whether script/gate/docs-watch.ts existed at the $DEV_BRANCH tip (presence probe failed); refusing to skip docs regeneration on an unknown (dev untouched)" \
        "retry the merge once git can read the $DEV_BRANCH tip, or set COORDINATOR_SKIP_DOCS_WATCH=1 to skip regeneration deliberately"
    fi
    if [ "$tree_rc" -eq 0 ]; then
      fail "merged tree lost script/gate/docs-watch.ts (present at the dev tip); refusing to skip docs regeneration silently (dev untouched)" \
        "restore script/gate/docs-watch.ts in the branch, or set COORDINATOR_SKIP_DOCS_WATCH=1 to skip regeneration deliberately"
    fi
  fi
}

# Merged-tree gate phase of do_merge_next: resolve and run the target repo's check
# on the merged result (skip-with-notice when a repo declares no check, fail closed
# when the merged tree lost its check script), then the genuine-advancement
# comparison against dev's pre-merge tip. $1=slug $2=scratch $3=merge_wt
# $4=dev_tip $5=auto_rebased $6=wt_abs $7=branch. Refusals exit through fail().
merge_next_gate() {
  local slug="$1" scratch="$2" merge_wt="$3" dev_tip="$4" auto_rebased="$5" wt_abs="$6" branch="$7"
  # The gate runs on the merged result, not on dev's pre-merge HEAD. The command
  # comes from the target repo (or an explicit override); a repo that declares no
  # check skips the gate with a notice instead of failing every merge.
  local check_cmd advancement_green=no tree_rc=1 manifest_present=0
  check_cmd=$(resolve_check_cmd "$merge_wt")
  # A repo that genuinely declares no check may skip the gate; a merged tree that
  # LOST its check script must not land silently. Fail closed before the fast-forward.
  # Losing the manifest itself counts: package.json present at the dev tip but absent
  # in the merged tree is a deletion, not a repo that never declared a check. An
  # unknown probe answer (rc 2) refuses too: it proves neither absence nor presence.
  if [ -z "$check_cmd" ]; then
    if present_or_unknown "$merge_wt/package.json"; then
      manifest_present=1
    elif [ -n "$dev_tip" ]; then
      committed_tree_has "$dev_tip" "package.json"; tree_rc=$?
      if [ "$tree_rc" -eq 2 ]; then
        fail "could not verify whether package.json existed at the $DEV_BRANCH tip (presence probe failed); refusing to land without a check gate on an unknown (dev untouched)" \
          "retry the merge once git can read the $DEV_BRANCH tip, or set COORDINATOR_CHECK_CMD explicitly"
      fi
      if [ "$tree_rc" -eq 0 ]; then
        manifest_present=1
      fi
    fi
    if [ "$manifest_present" -eq 1 ]; then
      fail "merged result declares no check script; refusing to land (dev untouched)" \
        "restore scripts.check in the branch's package.json, or set COORDINATOR_CHECK_CMD explicitly"
    fi
  fi
  if [ -n "$check_cmd" ]; then
    # The check validates the merged tree on its own terms: scrub this merge's
    # control switches so a check script (or a nested coordinator suite it
    # spawns) cannot inherit the outer merge's skips or check-command override.
    # Output is captured to a log (discarded on success, as before) so a failed
    # gate can report why: an abort carrying no check output was undiagnosable.
    local gate_log gate_tail
    gate_log=$(mktemp "${TMPDIR:-/tmp}/coordinator-gate.XXXXXX" 2>/dev/null) || gate_log=""
    if ! (cd "$merge_wt" && unset COORDINATOR_SKIP_SPEC_WRITE COORDINATOR_SKIP_CHANGELOG_FOLD COORDINATOR_SKIP_DOCS_AUTO COORDINATOR_SKIP_DOCS_WATCH COORDINATOR_SKIP_TERM_MIGRATION COORDINATOR_CHECK_CMD CHECK_COMMAND COORDINATOR_TEST_FF_FAIL && eval "$check_cmd" >"${gate_log:-/dev/null}" 2>&1); then
      if [ -n "$gate_log" ] && [ -s "$gate_log" ]; then
        gate_tail=$(tail -n 60 "$gate_log")
        printf 'check output (last 60 lines):\n%s\n' "$gate_tail" >&2
      fi
      [ -n "$gate_log" ] && rm -f "$gate_log"
      # After an auto-rebase the branch ref already moved; point the recovery at
      # syncing the claimant worktree to it instead of the deleted scratch branch.
      local gate_recovery="fix the branch so '$check_cmd' is green in the merged tree (reproduce with: git worktree add /tmp/repro $scratch && cd /tmp/repro && $check_cmd), then re-run coordinator merge-next"
      [ "$auto_rebased" -eq 1 ] && gate_recovery="sync the claimant worktree to the auto-rebased branch (git -C $wt_abs reset --hard $branch), fix so '$check_cmd' is green there, commit, then re-run coordinator merge-next --wait"
      fail "merged result fails the check; aborting merge (dev untouched)" "$gate_recovery"
    fi
    [ -n "$gate_log" ] && rm -f "$gate_log"
    printf 'check: %s green on merged tree\n' "$check_cmd"
    advancement_green=yes
  else
    printf 'check: no check script in target repo; gate skipped\n'
  fi

  # Genuine-advancement gate: compare dev's pre-merge tip with the merged tree before dev moves.
  # Every item must read yes; a NO leaves dev untouched and names the items to fix.
  local advancement_json advancement_failed advancement_fixes
  if present_or_unknown "$ADVANCEMENT_BIN" && present_or_unknown "$merge_wt/docs/changelog.html" && present_or_unknown "$merge_wt/test"; then
    advancement_json=$(bash "$ADVANCEMENT_BIN" "$merge_wt" "$dev_tip" "$scratch" "$slug" "$advancement_green" 2>/dev/null || true)
    if [ -z "$advancement_json" ]; then
      fail "advancement checklist produced no verdict in the merged tree; refusing to land (dev untouched)" \
        "fix the advancement-checklist binary so it prints its JSON verdict, then re-run coordinator merge-next"
    fi
    if [ -n "$advancement_json" ]; then
      advancement_print "$advancement_json"
      advancement_append "$advancement_json"
      if [ "$(printf '%s' "$advancement_json" | jq -r '.verdict')" != "yes" ]; then
        advancement_failed=$(printf '%s' "$advancement_json" | jq -r '[.checks[] | select(.ok != "yes") | .id] | join(", ")')
        advancement_fixes=$(printf '%s' "$advancement_json" | jq -r '[.checks[] | select(.ok != "yes") | "  - " + .id + ": " + (.fix // "see the check above")] | join("\n")')
        fail "advancement checklist is NO for $slug (failed: $advancement_failed); dev untouched" \
          "$(printf 'fix these in the lease, commit, then re-run: coordinator merge-next (the lease stays submitted; merge reads the branch tip — no re-submit needed)\n%s' "$advancement_fixes")"
      fi
    fi
  else
    printf 'advancement checklist: skipped (no changelog page or test suite in merged tree)\n'
  fi
}

# After a local goal-loop merge, pick up the landed runtime without requiring a
# manual `goal-loop update` or OpenCode restart. Docs-only merges do not reload the
# host. Every step is best-effort: the merge has already landed, so a missing CLI,
# server registration, or reload route only prints a warning.
post_merge_local_pickup() {
  local dev_tip="$1"
  [ "${COORDINATOR_SKIP_LOCAL_PICKUP:-0}" != "1" ] || return 0
  [ -n "$dev_tip" ] || return 0
  [ -f "$MAIN_ROOT/bin/goal-loop.mjs" ] || return 0
  [ -f "$MAIN_ROOT/src/plugin/setup.ts" ] || return 0

  local changed
  if ! changed=$(git -C "$MAIN_ROOT" diff --name-only "$dev_tip" HEAD -- \
      bin/goal-loop.mjs src index.ts tui.ts rpc.ts dist packages/coordinator packages/harness package.json 2>/dev/null); then
    printf 'post-merge: local pickup skipped (could not inspect the merged paths)\n' >&2
    return 0
  fi
  [ -n "$changed" ] || return 0

  # Only a changed CLI needs its installed copy refreshed; source-only merges still
  # reload the plugin below. The explicit target keeps a checkout from self-refreshing.
  if printf '%s\n' "$changed" | grep -Fxq 'bin/goal-loop.mjs'; then
    local cli=""
    if [ -n "${GOAL_LOOP_BIN_DIR:-}" ]; then
      cli="$GOAL_LOOP_BIN_DIR/goal-loop"
    elif [ -n "${HOME:-}" ]; then
      cli="$HOME/.local/bin/goal-loop"
    fi
    if [ -n "$cli" ] && [ -f "$cli" ]; then
      local runtime=""
      if command -v bun >/dev/null 2>&1; then
        runtime=bun
      elif command -v node >/dev/null 2>&1; then
        runtime=node
      fi
      if [ -n "$runtime" ]; then
        # Reuse the CLI's existing local-checkout update path without changing the
        # CLI file: update() refreshes the standalone copy but never repins a local
        # checkout. Its expected local-checkout exit code is not a pickup failure.
        local -a runtime_args=()
        [ "$runtime" = node ] && runtime_args=(--input-type=module)
        local sync_output
        sync_output=$("$runtime" "${runtime_args[@]}" -e '
const { pathToFileURL } = await import("node:url");
const { update } = await import(pathToFileURL(process.argv[1]).href);
const result = await update([], { selfPath: process.argv[3], cwd: process.argv[2] });
if (result.stdout) process.stdout.write(result.stdout);
' "$MAIN_ROOT/bin/goal-loop.mjs" "$MAIN_ROOT" "$cli" 2>/dev/null) || true
        if [ -n "$sync_output" ]; then
          printf '%s\n' "$sync_output"
        else
          printf 'post-merge: CLI sync was not confirmed (the installed CLI was kept)\n' >&2
        fi
      else
        printf 'post-merge: CLI sync skipped (need node or bun on PATH)\n' >&2
      fi
    fi
  fi

  if declare -F opencode_config_reload >/dev/null 2>&1; then
    opencode_config_reload || true
  fi
  return 0
}

# Landing phase of do_merge_next: --review stop before the fast-forward, main-clean
# re-verify, the fast-forward itself, post-merge health pass, scratch cleanup, and
# finish_merged_lease. $1=slug $2=branch $3=scratch $4=merge_wt $5=merge_wt_rel
# $6=review $7=dev_tip. The --review path returns from this helper; do_merge_next
# calls it as its last statement, so the observable control flow is unchanged.
merge_next_land() {
  local slug="$1" branch="$2" scratch="$3" merge_wt="$4" merge_wt_rel="$5" review="$6" dev_tip="${7:-}"
  if [ "$review" -eq 1 ]; then
    printf 'review: merged result verified green on branch %s (worktree %s)\n' "$scratch" "$merge_wt_rel"
    printf 'inspect: git -C %s diff %s...%s\n' "$MAIN_ROOT" "$DEV_BRANCH" "$scratch"
    printf 'finish:  git -C %s merge --ff-only %s && coordinator merge-done %s\n' "$MAIN_ROOT" "$scratch" "$slug"
    printf 'discard: coordinator merge-abort %s\n' "$slug"
    # keep the lease submitted and the scratch branch; the caller finishes with merge-done
    safe_remove_worktree "$merge_wt" "${scratch}" "review" || true
    # Propagate a failed state restore: a review that lost its restore must not exit 0.
    release_merge_lock
    return $?
  fi

  # Re-verify the main checkout before moving dev (it must be on dev and tracked-clean).
  if ! require_main_clean "fast-forward dev"; then
    printf 'merged result kept on branch %s for manual recovery\n' "$scratch" >&2
    printf 'recovery: git -C %s merge --ff-only %s\n' "$MAIN_ROOT" "$scratch" >&2
    safe_remove_worktree "$merge_wt" "${scratch}" "fast-forward blocked"
    release_merge_lock
    exit 1
  fi
  # Test hook: simulate a fast-forward failure deterministically (never used in production paths).
  if [ "${COORDINATOR_TEST_FF_FAIL:-0}" = "1" ]; then
    printf 'error: cannot fast-forward %s onto the verified merge (COORDINATOR_TEST_FF_FAIL); merged result kept on %s\n' "$DEV_BRANCH" "$scratch" >&2
    printf 'recovery: git -C %s merge --ff-only %s\n' "$MAIN_ROOT" "$scratch" >&2
    safe_remove_worktree "$merge_wt" "${scratch}" "fast-forward blocked"
    release_merge_lock
    exit 1
  fi
  if ! git -C "$MAIN_ROOT" merge --ff-only "$scratch" >/dev/null 2>&1; then
    printf 'error: cannot fast-forward %s onto the verified merge; merged result kept on %s\n' "$DEV_BRANCH" "$scratch" >&2
    printf 'recovery: git -C %s merge --ff-only %s\n' "$MAIN_ROOT" "$scratch" >&2
    safe_remove_worktree "$merge_wt" "${scratch}" "fast-forward blocked"
    release_merge_lock
    exit 1
  fi
  # Post-merge health pass: a lightweight post-condition on the landed tree. The full gate already ran on the
  # merged result before the fast-forward; this checks that dev actually landed clean and the marker is present.
  # It reports problems but never undoes a successful merge.
  local health_raw health_dirty
  if health_raw=$(git -C "$MAIN_ROOT" status --porcelain --untracked-files=no 2>/dev/null); then
    health_dirty=$(printf '%s\n' "$health_raw" | grep -v ' \.goal-loop/coordinator/state\.json$' | grep -v ' \.term/coordinator/state\.json$' | grep -v ' \.goal-loop/coordinator/\.' | grep -v ' \.term/coordinator/\.' | grep -v ' \.goal-loop/coordinator/config\.json$' | grep -v ' \.term/coordinator/config\.json$' | grep -v -F " $WORKTREE_DIR/" | grep -c . || true)
    if [ "${health_dirty:-0}" = "0" ]; then
      printf 'post-merge: health ok (clean tracked tree; counts computed at gate time)\n'
    else
      printf 'post-merge: WARNING: %s uncommitted change(s) on %s after landing\n' "$health_dirty" "$DEV_BRANCH" >&2
    fi
  else
    # A failed status is unknown dirt, not a clean tree: the merge already landed, so
    # this only traces — but it must never print the definitive health-ok line.
    printf 'post-merge: WARNING: could not inspect the tracked tree after landing (git status failed)\n' >&2
  fi

  # remove the merge worktree first, then delete the scratch branch (a branch checked out
  # in a linked worktree refuses to be deleted — silently swallowed by `|| true`)
  safe_remove_worktree "$merge_wt" "${scratch}" "merged" || true
  git -C "$MAIN_ROOT" branch -D "$scratch" >/dev/null 2>&1 || true

  if ! finish_merged_lease "$slug" "$branch"; then
    printf 'error: could not finish lease %s; it stays submitted for retry\n' "$slug" >&2
    exit 1
  fi
  # finish already restored the stash, so a failure here is a second, distinct fault;
  # release_merge_lock has printed it, and the exit status must carry it past "merged".
  local _release_rc=0
  release_merge_lock || _release_rc=$?
  # The lease is done and the merge lock is free before any host reload is attempted.
  # merge-next may have been invoked from the worktree it just removed; run pickup
  # from the main checkout so child processes never inherit a deleted cwd.
  (cd "$MAIN_ROOT" && post_merge_local_pickup "$dev_tip") || true
  printf 'merged into %s\n' "$DEV_BRANCH"
  return "$_release_rc"
}

do_merge_next() {
  need_jq
  ensure_state
  read_config
  local review=0 target="" explicit_target=0 wait=0 force=0 wait_for_turn=0
  # Returns nonzero only when --help printed usage (error paths exit inside).
  if ! merge_next_parse_args "$@"; then return 0; fi

  local caller_slug=""
  local cur_branch
  cur_branch=$(git -C "$ROOT" branch --show-current 2>/dev/null || printf '')
  case "$cur_branch" in
    wt/*) caller_slug="${cur_branch#wt/}" ;;
  esac

  local slug branch
  if [ -n "$target" ]; then
    slug="$target"
  else
    # Default to the caller's own submitted lease; never land someone else's lease without --target.
    slug="$caller_slug"
    if [ -z "$slug" ]; then
      local any_submitted
      if ! any_submitted=$(fifo_head); then
        printf 'error: could not read submitted leases from coordinator state (state read failed)\n' >&2
        exit 1
      fi
      if [ -n "$any_submitted" ]; then
        printf 'error: merge-next must target a lease explicitly; run from your wt/<slug> worktree or pass --target <slug> (submitted: %s)\n' "$any_submitted" >&2
      else
        printf 'no submitted tasks\n'
      fi
      if [ -n "$any_submitted" ]; then exit 1; else return 0; fi
    fi
  fi

  # --wait / --wait-for-turn drain any peer merge before validating or reading the
  # FIFO head: while a merge runs, the live state file is reset to the committed
  # copy and a lease submitted after it started exists only in the pre-merge
  # snapshot, so reading live state first reports a queued lease as missing
  # ("no lease for") and the caller retries by hand. Pre-lock lease reads below
  # use that snapshot; the authoritative re-read happens inside the lock.
  if [ "$wait" -eq 1 ] || [ "$wait_for_turn" -eq 1 ]; then
    do_await_merge || exit 1
  fi

  # Validate target lease (re-read inside lock below as well) and ownership.
  local lease_status
  if ! lease_status=$(lease_field "$slug" status "" "$(merge_state_snapshot)"); then
    printf 'error: could not read lease %s from coordinator state (state read failed)\n' "$slug" >&2
    exit 1
  fi
  if [ -z "$lease_status" ]; then
    printf 'error: no lease for %s\n' "$slug" >&2
    exit 1
  fi
  if [ "$lease_status" != "submitted" ]; then
    if [ "$explicit_target" -eq 0 ] && [ -z "$caller_slug" ]; then
      printf 'no submitted tasks\n'
      return 0
    fi
    printf 'error: lease %s is %s, expected submitted\n' "$slug" "$lease_status" >&2
    exit 1
  fi
  if [ "$explicit_target" -eq 0 ] && [ "$slug" != "$caller_slug" ]; then
    printf 'error: refusing to land lease %s (not owned by caller); pass --target %s to land it explicitly\n' "$slug" "$slug" >&2
    exit 1
  fi

  # FIFO: the oldest submitted lease owns the next merge. Landing a non-head lease out of order is
  # what forces everyone behind it to rebase; refuse unless --force, or wait with --wait-for-turn.
  merge_next_wait_for_fifo_head "$slug" "$force" "$wait_for_turn"

  if ! branch=$(lease_field "$slug" branch "wt/$slug" "$(merge_state_snapshot)"); then
    printf 'error: could not read the branch of lease %s from coordinator state (state read failed); refusing to merge\n' "$slug" >&2
    exit 1
  fi

  # (--wait already drained the peer merge lock above; at the stale-base guard
  # below it auto-rebases a stale target onto current dev and the merged-tree
  # gate then validates what lands. The lock is still acquired below under the
  # same flock.)

  # acquire serial lock: flock (when available) plus a mkdir lock dir for visibility.
  # A peer merge can take the lock after the drain above -- especially during the FIFO
  # wait -- so --wait waits it out and retries instead of failing the landing to a
  # manual re-run. Without --wait the first refusal stays final.
  local lock_dir="$DATA_DIR/.merge-lock"
  local lock_file="$DATA_DIR/.merge-lock-file"
  local epoch started_iso
  while :; do
    epoch=$(now_epoch)
    started_iso=$(now_iso)
    if acquire_merge_lock "$lock_dir" "$lock_file" "$slug" "$branch" "$epoch" "$started_iso" "$wait"; then break; fi
    [ "$wait" -eq 1 ] || exit 1
    # Pacing: a holder is invisible to merge-status between flock and its holder record,
    # so a bare retry could spin; one second matches await-merge's poll interval.
    sleep 1
    do_await_merge >/dev/null || exit 1
  done

  # A wt branch that records only .goal-loop/coordinator/state.json lease bookkeeping must merge cleanly
  # through the gate. The state file is exempt from the cleanliness check below (claim/submit leave it
  # dirty by design), but the trial merge refuses path-level when the worktree copy differs from HEAD.
  # Stash the dirt for the duration of the merge and restore it before the lease is recorded done
  # (or on any failure), so the submitted record is never lost.
  local scratch="merge-check-${slug}-${epoch}-$$"
  local merge_wt="$MAIN_ROOT/$WORKTREE_DIR/wt-${scratch}"
  local merge_wt_rel="$WORKTREE_DIR/wt-${scratch}"
  # Auto-rebase scratch state (only used by `merge-next --wait`); cleared by fail()/release on any exit.
  local rebase_wt="" rebase_branch="" auto_rebased=0

  trap 'release_merge_lock' EXIT
  trap 'release_merge_lock; exit 143' TERM
  trap 'release_merge_lock; exit 130' INT
  trap 'release_merge_lock; exit 129' HUP
  # In-lock preflight: lease re-read, stale scratch pruning, main-clean check,
  # stale-base refusal, worktree drift guard, exempt-dirt stash (merge_next_preflight).
  # dev_tip/wt_rel/wt_abs/recorded are declared here: the phase reaches them via
  # dynamic scope and the docs/gate phases below read dev_tip/wt_abs back.
  local dev_tip="" merge_base="" wt_rel="" wt_abs="" recorded=""
  merge_next_preflight "$slug" "$epoch" "$wait"

  git -C "$MAIN_ROOT" fetch >/dev/null 2>&1 || true

  # Two-phase merge. Phase 1 (here): merge onto a scratch branch inside a DEDICATED worktree
  # (never the main checkout), re-count the SPEC marker on the merged tree, run the gate on the
  # merged result, and only then phase 2: fast-forward dev. --review stops before phase 2.
  local trial_rc=0
  trial_merge "$scratch" "$merge_wt" "$branch" "$DEV_BRANCH" "$MAIN_ROOT" "$WORKTREE_DIR" || trial_rc=$?
  if [ "$trial_rc" -ne 0 ]; then
    case "$trial_rc" in
      1) fail "cannot create scratch branch $scratch" ;;
      2) fail "cannot create merge worktree $merge_wt" "git -C $MAIN_ROOT branch -D $scratch" ;;
      4)
        fail "refusing to create merge worktree $merge_wt_rel outside $MAIN_ROOT or with an unresolved path" \
          "fix the configured worktreeDir or its symlink, then re-run coordinator merge-next"
        ;;
      3)
        local wt_path wt_abs
        if ! recorded=$(lease_field "$slug" worktree); then
          fail "could not read the worktree field of lease $slug (state read failed); refusing to act on it (dev untouched)" \
            "fix the worktree field in .goal-loop/coordinator/state.json for $slug, then re-run merge-next"
        fi
        if ! wt_rel=$(contained_worktree_rel "$slug" "$recorded" "" 1); then
          fail "lease $slug records a worktree outside $WORKTREE_DIR/; refusing to act on it" \
            "fix the worktree field in .goal-loop/coordinator/state.json for $slug, then re-run merge-next"
        fi
        wt_abs="$MAIN_ROOT/$wt_rel"
        fail "merge conflict merging $branch into $DEV_BRANCH (dev untouched)" \
          "resolve in the claimant's worktree: git -C $wt_abs rebase $DEV_BRANCH, git -C $wt_abs add <resolved>, git -C $wt_abs rebase --continue, re-run '$(check_advice_cmd "$wt_abs")' there, then coordinator merge-next"
        ;;
    esac
  fi

  # Merged-tree docs phase: SPEC count probe, changelog fold, docs insert,
  # docs-watch regeneration (merge_next_docs_fold).
  merge_next_docs_fold "$slug" "$scratch" "$merge_wt" "$branch" "$dev_tip"

  if ! preflight_merge_risks "$scratch" "$slug"; then
    fail "shared-module semantic conflict blocks landing (dev untouched)" \
      "refactor the shared module or resolve the affected leases, commit the fix, then re-run coordinator merge-next; --force and scope widening do not bypass this check"
  fi

  # Gate + genuine-advancement verdict on the merged tree (merge_next_gate).
  merge_next_gate "$slug" "$scratch" "$merge_wt" "$dev_tip" "$auto_rebased" "$wt_abs" "$branch"

  # Landing phase: --review stop, re-verify + fast-forward + health (merge_next_land).
  # Last statement: the --review path returns from the helper, ending the command.
  merge_next_land "$slug" "$branch" "$scratch" "$merge_wt" "$merge_wt_rel" "$review" "$dev_tip"
}

# Bookkeeping commit for a merged lease: write the committed state.json as the union
# of live state plus safe committed-only keys (never a done/absent live key), then
# commit it on DEV_BRANCH only. $1=slug. Extracted verbatim from finish_merged_lease;
# the state-restore ordering above it and every message stay identical.
commit_merged_lease_bookkeeping() {
  local slug="$1"
  # Bookkeeping policy: merge-next auto-commits the coordinator state file on dev.
  # Live is the source of truth. When writing the committed copy, only include a committed
  # key if the live file lacks it and its branch still exists and has unmerged commits.
  # Never carry a key whose live status is done/absent (prevents resurrecting dead leases).
  if [ -f "$STATE_FILE" ] && command -v jq >/dev/null 2>&1; then
    state_lock
    local _head_tmp _out_tmp _head_ok=0
    _head_tmp=$(mktemp "$DATA_DIR/.state-head.XXXXXX" 2>/dev/null || mktemp)
    _out_tmp=$(mktemp "$DATA_DIR/.state-union.XXXXXX" 2>/dev/null || mktemp)
    if git -C "$MAIN_ROOT" show HEAD:.goal-loop/coordinator/state.json > "$_head_tmp" 2>/dev/null; then
      _head_ok=1
    fi
    if [ "$_head_ok" -eq 1 ]; then
      # Start from live leases (source of truth), mergeLock cleared.
      jq -n --slurpfile live "$STATE_FILE" \
        '$live[0] * {version: ($live[0].version // 1), leases: ($live[0].leases // {}), mergeLock: null}' > "$_out_tmp" 2>/dev/null || cp "$STATE_FILE" "$_out_tmp"
      # Preserve committed-only keys only when safe: branch still exists with unmerged commits,
      # or the committed record is terminal (done) bookkeeping that cannot be chased by merge-next.
      # Never resurrect absent live keys that represent active/claimable work.
      local _k _branch _ahead _kstatus
      local _committed_keys
      if ! _committed_keys=$(jq -r '.leases | keys[]? // empty' "$_head_tmp" 2>/dev/null); then
        printf 'warning: could not enumerate committed-only leases; not carrying any of them into committed state\n' >&2
      else
        while IFS= read -r _k; do
          [ -z "$_k" ] && continue
          if jq -e --arg k "$_k" '.leases[$k]' "$STATE_FILE" >/dev/null 2>&1; then
            continue
          fi
          # A committed-only record that cannot be read is unknown, not absent: warn and
          # skip carrying it (the merge has landed; this only traces, like the health pass).
          if ! _kstatus=$(jq -r --arg k "$_k" '.leases[$k].status // empty' "$_head_tmp" 2>/dev/null); then
            printf 'warning: could not read committed-only lease %s; not carrying it into committed state\n' "$_k" >&2
            continue
          fi
          if ! _branch=$(jq -r --arg k "$_k" '.leases[$k].branch // ("wt/" + $k)' "$_head_tmp" 2>/dev/null); then
            printf 'warning: could not read committed-only lease %s; not carrying it into committed state\n' "$_k" >&2
            continue
          fi
          local _keep=0
          if [ "$_kstatus" = "done" ]; then
            _keep=1
          elif [ -n "$_branch" ] && git -C "$MAIN_ROOT" show-ref --verify --quiet "refs/heads/$_branch"; then
            _ahead=$(git -C "$MAIN_ROOT" rev-list --count "$DEV_BRANCH..$_branch" 2>/dev/null | tr -d ' ') || _ahead=x
            if [ "$_ahead" = "x" ]; then
              printf 'warning: could not count unmerged commits for committed-only lease %s; not carrying it into committed state\n' "$_k" >&2
            elif [ -n "$_ahead" ] && [ "$_ahead" != "0" ]; then
              _keep=1
            fi
          fi
          if [ "$_keep" -eq 1 ]; then
            local _tmp2
            _tmp2=$(mktemp "$DATA_DIR/.state-union.XXXXXX" 2>/dev/null || mktemp)
            if jq --arg k "$_k" --slurpfile head "$_head_tmp" '.leases[$k] = $head[0].leases[$k]' "$_out_tmp" > "$_tmp2" 2>/dev/null; then
              mv -f "$_tmp2" "$_out_tmp"
            else
              rm -f "$_tmp2"
            fi
          fi
        done <<< "$_committed_keys"
      fi
      chmod 644 "$_out_tmp" 2>/dev/null || true
      mv -f "$_out_tmp" "$STATE_FILE" || rm -f "$_out_tmp"
    else
      rm -f "$_out_tmp"
      state_write_filter '.mergeLock = null'
    fi
    rm -f "$_head_tmp"
    state_unlock
  fi
  # The bookkeeping commit must land on DEV_BRANCH only; on any other checkout the union stays as
  # exempt dirt instead of committing to the wrong branch.
  local cur_main
  cur_main=$(git -C "$MAIN_ROOT" branch --show-current 2>/dev/null || printf '')
  if [ "$cur_main" = "$DEV_BRANCH" ] && git -C "$MAIN_ROOT" add -- .goal-loop/coordinator/state.json >/dev/null 2>&1; then
    if ! git -C "$MAIN_ROOT" diff --cached --quiet -- .goal-loop/coordinator/state.json; then
      if ! git -C "$MAIN_ROOT" commit -q -m "chore(coordinator): record ${slug} lease done after merge" >/dev/null 2>&1; then
        printf 'warning: could not commit .goal-loop/coordinator/state.json bookkeeping; it remains as exempt dirt\n' >&2
      fi
    fi
  elif [ "$cur_main" != "$DEV_BRANCH" ]; then
    printf 'warning: main checkout is on %s, expected %s; state.json bookkeeping left as exempt dirt (not committed)\n' "${cur_main:-<detached>}" "$DEV_BRANCH" >&2
  fi
}

# Mark a lease done after its scratch branch landed on dev, remove its worktree
# (preserving any uncommitted bytes), delete the wt branch, and commit the
# bookkeeping union of state.json. Shared by merge-next and merge-done.
finish_merged_lease() {
  local slug="$1" branch="$2"
  # Bring back the exempt dirt (it carries this lease's submitted record) before flipping it done.
  # If the restore fails, the committed tree still has the pre-merge snapshot: flipping the lease
  # done here would lose the done record and any lease claimed during the merge. Keep it submitted.
  if ! restore_state_stash; then
    printf 'error: could not restore live state; lease %s stays submitted (stash kept at %s)\n' "$slug" "$STATE_STASH" >&2
    return 1
  fi

  local ts
  ts=$(now_iso)
  state_jq --arg s "$slug" --arg ts "$ts" --arg dev "$DEV_BRANCH" '.leases[$s].status = "done" | .leases[$s].mergedAt = $ts | .leases[$s].mergedInto = $dev | .mergeLock = null'
  # best-effort cleanup: remove the worktree and the wt branch so the repo does not fill with merged checkouts
  local wt_rel wt_abs recorded
  if ! recorded=$(lease_field "$slug" worktree); then
    printf 'warning: could not read the worktree field of lease %s; skipped cleanup (no path was touched)\n' "$slug" >&2
    wt_rel=""
  elif wt_rel=$(contained_worktree_rel "$slug" "$recorded"); then
    warn_legacy_lease_path "$wt_rel"
    wt_abs="$MAIN_ROOT/$wt_rel"
    safe_remove_worktree "$wt_abs" "$slug" "merged lease" "1" || true
  else
    printf 'warning: lease %s records a worktree outside %s/; skipped cleanup (no path was touched)\n' "$slug" "$WORKTREE_DIR" >&2
  fi
  git -C "$MAIN_ROOT" branch -d "$branch" >/dev/null 2>&1 || true
  # Bookkeeping union write + DEV_BRANCH-only commit.
  commit_merged_lease_bookkeeping "$slug"
}

# finish a two-phase (--review) merge: dev was already fast-forwarded by hand (or by the caller);
# mark the lease done and clean up. Refuses when dev does not contain the scratch branch.
do_merge_done() {
  need_jq
  ensure_state
  read_config
  local slug="" _argc=$#
  while [ $# -gt 0 ]; do
    case "$1" in
      -h|--help)
        if [ "$_argc" -ne 1 ]; then printf 'error: -h/--help must be the only argument\n' >&2; exit 1; fi
        printf 'usage: coordinator merge-done <slug>\n'
        return 0 ;;
      -*)
        printf 'error: unknown flag %s\n' "$1" >&2; exit 1 ;;
      *)
        [ -n "$1" ] || { printf 'error: empty argument\n' >&2; exit 1; }
        if [ -n "$slug" ]; then printf 'error: unexpected argument %s\n' "$1" >&2; exit 1; fi
        slug="$1"; shift ;;
    esac
  done
  if [ -z "$slug" ]; then
    printf 'usage: coordinator merge-done <slug>\n' >&2
    exit 1
  fi
  # accept the qualified wt/<slug> lease name, like release and merge-next
  case "$slug" in wt/*) slug="${slug#wt/}" ;; esac
  valid_slug "$slug" || {
    printf 'error: invalid lease name %s (expected slugify output)\n' "$slug" >&2
    exit 1
  }
  local status
  if ! status=$(lease_field "$slug" status); then
    printf 'error: could not read lease %s from coordinator state (state read failed)\n' "$slug" >&2
    exit 1
  fi
  if [ "$status" != "submitted" ]; then
    printf 'error: lease %s is %s, expected submitted\n' "$slug" "${status:-<missing>}" >&2
    exit 1
  fi
  local branch="wt/$slug"
  local scratch matched=0
  local list
  list=$(git -C "$MAIN_ROOT" branch --format='%(refname:short)' --list "merge-check-${slug}-*")
  # delete EVERY ancestor scratch (dev may have been fast-forwarded onto the newest one); a leftover
  # older scratch is just clutter, not a blocker. Remember any contained scratch for the no-match check.
  for scratch in $list; do
    if git -C "$MAIN_ROOT" merge-base --is-ancestor "$scratch" "$DEV_BRANCH" 2>/dev/null; then
      git -C "$MAIN_ROOT" branch -D "$scratch" >/dev/null 2>&1 || true
      matched=1
    fi
  done
  if [ "$matched" -eq 1 ]; then
    :
  elif [ -n "$list" ]; then
    printf 'error: no merge-check scratch for %s is contained in %s (found: %s)\n' "$slug" "$DEV_BRANCH" "$(printf '%s' "$list" | tr '\n' ' ')" >&2
    printf 'recovery: git -C %s merge --ff-only <scratch>   (pick one of: %s)\n' "$MAIN_ROOT" "$(printf '%s' "$list" | tr '\n' ' ')" >&2
    exit 1
  else
    # No scratch at all (never created, --review then --abort, or pruned): the lease may
    # still be sound if its branch was fast-forwarded by hand. Verify before claiming land.
    if ! git -C "$MAIN_ROOT" merge-base --is-ancestor "$branch" "$DEV_BRANCH" 2>/dev/null; then
      printf 'error: %s is not contained in %s; refusing to mark %s done\n' "$branch" "$DEV_BRANCH" "$slug" >&2
      printf 'recovery: land %s on %s first (git -C %s merge --ff-only %s)\n' "$branch" "$DEV_BRANCH" "$MAIN_ROOT" "$branch" >&2
      exit 1
    fi
  fi
  if ! finish_merged_lease "$slug" "$branch"; then
    printf 'error: could not finish lease %s; it stays submitted for retry\n' "$slug" >&2
    exit 1
  fi
  printf 'merged into %s\n' "$DEV_BRANCH"
}

# discard a two-phase (--review) merge: delete the scratch branch; lease stays submitted.
do_merge_abort() {
  need_jq
  ensure_state
  read_config
  local slug="" _argc=$#
  while [ $# -gt 0 ]; do
    case "$1" in
      -h|--help)
        if [ "$_argc" -ne 1 ]; then printf 'error: -h/--help must be the only argument\n' >&2; exit 1; fi
        printf 'usage: coordinator merge-abort <slug>\n'
        return 0 ;;
      -*)
        printf 'error: unknown flag %s\n' "$1" >&2; exit 1 ;;
      *)
        [ -n "$1" ] || { printf 'error: empty argument\n' >&2; exit 1; }
        if [ -n "$slug" ]; then printf 'error: unexpected argument %s\n' "$1" >&2; exit 1; fi
        slug="$1"; shift ;;
    esac
  done
  if [ -z "$slug" ]; then
    printf 'usage: coordinator merge-abort <slug>\n' >&2
    exit 1
  fi
  # accept the qualified wt/<slug> lease name, like release and merge-next
  case "$slug" in wt/*) slug="${slug#wt/}" ;; esac
  # The slug is interpolated into a git branch glob below. Without a charset check, '*' expands to
  # merge-check-*-* and deletes every other in-flight merge's scratch branch and worktree.
  valid_slug "$slug" || {
    printf 'error: invalid lease name %s (expected slugify output)\n' "$slug" >&2
    exit 1
  }
  # Serialize cleanup with merge-next. With flock, hold its descriptor; without
  # flock, hold the same mkdir lock used by acquire_merge_lock. The latter is
  # reclaimed with the merge protocol's stale-lock rule and removed on every exit.
  local abort_lock_held=0 abort_mkdir_lock=0
  local abort_lock_dir="$DATA_DIR/.merge-lock"
  if command -v flock >/dev/null 2>&1; then
    if ! exec 9<>"$DATA_DIR/.merge-lock-file"; then
      printf 'error: could not open the merge lock; refusing to discard scratch branches for %s\n' "$slug" >&2
      exit 1
    fi
    if ! flock -n 9; then
      printf 'error: a merge holds the merge lock; refusing to discard scratch branches for %s\n' "$slug" >&2
      printf 'recovery: let the running merge finish, then retry merge-abort\n' >&2
      exit 1
    fi
    abort_lock_held=1
  else
    if ! mkdir "$abort_lock_dir" 2>/dev/null; then
      if [ -d "$abort_lock_dir" ] && { [ -n "$(find "$abort_lock_dir" -maxdepth 0 -mmin +60 2>/dev/null)" ] || merge_holder_stale "$abort_lock_dir"; }; then
        local abort_holder abort_lock_mtime abort_reclaimed_age
        abort_holder=$(cat "$abort_lock_dir/holder" 2>/dev/null || cat "$DATA_DIR/.merge-lock-file" 2>/dev/null || printf 'unknown')
        abort_lock_mtime=$(path_mtime_epoch "$abort_lock_dir")
        if [ "$abort_lock_mtime" -gt 0 ]; then
          abort_reclaimed_age=$(( ( $(now_epoch) - abort_lock_mtime ) / 60 ))
          printf 'warning: reclaiming stale merge lock; it held: %s (lock dir age %s min)\n' "${abort_holder%$'\n'}" "$abort_reclaimed_age" >&2
        else
          printf 'warning: reclaiming stale merge lock; it held: %s (lock dir age unknown)\n' "${abort_holder%$'\n'}" >&2
        fi
        # mv is atomic: exactly one contender renames the stale dir aside.
        if mv "$abort_lock_dir" "${abort_lock_dir}.stale.$$" 2>/dev/null; then
          rm -rf "${abort_lock_dir}.stale.$$"
        else
          printf 'error: a merge holds the merge lock; refusing to discard scratch branches for %s\n' "$slug" >&2
          printf 'recovery: let the running merge finish, then retry merge-abort\n' >&2
          exit 1
        fi
        state_lock
        local _reclaim_rc=0
        ( state_write_filter '.mergeLock = null' ) || _reclaim_rc=1
        state_unlock
        if [ "$_reclaim_rc" -ne 0 ]; then
          printf 'error: could not clear the stale merge lock; refusing to discard scratch branches for %s\n' "$slug" >&2
          exit 1
        fi
        # acquire_merge_lock replaces this legacy record when it reclaims a dir.
        : > "$DATA_DIR/.merge-lock-file" 2>/dev/null || true
        if ! mkdir "$abort_lock_dir" 2>/dev/null; then
          printf 'error: a merge holds the merge lock; refusing to discard scratch branches for %s\n' "$slug" >&2
          printf 'recovery: let the running merge finish, then retry merge-abort\n' >&2
          exit 1
        fi
      else
        printf 'error: a merge holds the merge lock; refusing to discard scratch branches for %s\n' "$slug" >&2
        printf 'recovery: let the running merge finish, then retry merge-abort\n' >&2
        exit 1
      fi
    fi
    abort_lock_held=1
    abort_mkdir_lock=1
    # The path is global, so this also runs after an early exit from this function.
    trap 'rmdir "$DATA_DIR/.merge-lock" 2>/dev/null || true' EXIT
  fi
  # A live merge for this slug owns the scratch branch below: discarding it under the gate would
  # delete verified work. Read the holder before touching anything.
  local lock_slug state_pid holder_slug holder_pid holder_unknown=0
  local state_slug_unknown=0 holder_read_unknown=0
  if ! lock_slug=$(merge_lock_slug); then
    lock_slug=""
    state_slug_unknown=1
    holder_unknown=1
  fi
  local state_lock_shape=""
  if ! state_lock_shape=$(jq -r 'if .mergeLock == null then "absent" elif (.mergeLock|type) == "string" then (if .mergeLock != "" then "string" else "invalid" end) elif (.mergeLock|type) == "object" then (if (.mergeLock.slug|type) == "string" and .mergeLock.slug != "" then "object" else "invalid" end) else "invalid" end' "$STATE_FILE" 2>/dev/null); then
    state_lock_shape="invalid"
  fi
  if [ "$state_lock_shape" = "invalid" ]; then
    state_slug_unknown=1
    holder_unknown=1
  elif [ "$state_lock_shape" != "absent" ] && [ -z "$lock_slug" ]; then
    state_slug_unknown=1
    holder_unknown=1
  fi
  if [ -n "$lock_slug" ] && ! valid_slug "$lock_slug"; then
    lock_slug=""
    state_slug_unknown=1
    holder_unknown=1
  fi
  if ! state_pid=$(jq -r '.mergeLock.pid // empty' "$STATE_FILE" 2>/dev/null); then
    state_pid=""
    holder_unknown=1
  fi
  local holder_line=""
  if ! holder_line=$(merge_holder_line); then
    holder_line=""
    holder_read_unknown=1
    holder_unknown=1
  fi
  holder_slug=$(merge_holder_field "$holder_line" slug)
  if [ -n "$holder_slug" ] && ! valid_slug "$holder_slug"; then
    holder_slug=""
    holder_unknown=1
  fi
  holder_pid=$(merge_holder_field "$holder_line" pid)
  # A record that names a slug but has no numeric pid is unknown. With neither
  # record present, an empty pid is the normal no-lock abort path.
  if [ -n "$holder_line" ]; then
    if [ -z "$holder_slug" ] || [ -z "$holder_pid" ]; then holder_unknown=1; fi
  fi
  if [ -n "$lock_slug" ] && [ -z "$state_pid" ]; then holder_unknown=1; fi
  case "$state_pid" in
    *[!0-9]*) holder_unknown=1 ;;
  esac
  case "$holder_pid" in
    *[!0-9]*) holder_unknown=1 ;;
  esac
  # Conflicting state and holder evidence is unknown, never permission to delete.
  if [ -n "$lock_slug" ] && [ -n "$holder_slug" ] && [ "$lock_slug" != "$holder_slug" ]; then
    holder_unknown=1
  elif [ -n "$lock_slug" ] && [ "$lock_slug" = "$holder_slug" ]; then
    if [ -z "$state_pid" ] || [ -z "$holder_pid" ] || [ "$state_pid" != "$holder_pid" ]; then
      holder_unknown=1
    fi
  fi
  if [ -z "$holder_line" ]; then holder_pid="$state_pid"; fi
  # The holder file remains authoritative when a trial merge stashed the state mirror.
  local holder_may_own_target=0
  if [ "$state_slug_unknown" -eq 1 ] || [ "$holder_read_unknown" -eq 1 ]; then
    holder_may_own_target=1
  elif [ "$holder_slug" = "$slug" ] || [ "$lock_slug" = "$slug" ]; then
    holder_may_own_target=1
  elif [ -n "$holder_line" ] && [ -z "$holder_slug" ]; then
    holder_may_own_target=1
  elif [ -z "$holder_slug" ] && [ -z "$lock_slug" ]; then
    holder_may_own_target=1
  fi
  # An unreadable holder (slug or pid) is unknown, not "no live merge": discarding the
  # scratch branches below could delete a running merge's verified work. Refuse when
  # the lock might be this slug's; a proved-different slug makes the pid irrelevant.
  if [ "$holder_unknown" -eq 1 ] && [ "$holder_may_own_target" -eq 1 ]; then
    printf 'error: could not read the merge holder pid (holder record or state read failed); refusing to discard scratch branches for %s\n' "$slug" >&2
    printf 'recovery: let any running merge finish (coordinator merge-status), then retry merge-abort\n' >&2
    exit 1
  fi
  local scratches scratch wt
  scratches=$(git -C "$MAIN_ROOT" branch --format='%(refname:short)' --list "merge-check-${slug}-*")
  if [ -n "$scratches" ] && [ "$holder_may_own_target" -eq 1 ] && [ -n "$holder_pid" ] && merge_holder_alive "$holder_pid"; then
    printf 'error: a merge for %s is running (holder pid %s); refusing to discard its scratch branch\n' "$slug" "$holder_pid" >&2
    printf 'recovery: let the merge finish (coordinator merge-status) or interrupt it before aborting\n' >&2
    exit 1
  fi
  for scratch in $scratches; do
    wt="$MAIN_ROOT/$WORKTREE_DIR/wt-${scratch}"
    if present_or_unknown "$wt" && ! safe_remove_worktree "$wt" "$scratch" "merge-abort"; then
      printf 'error: could not safely remove worktree %s; keeping scratch branch %s for recovery\n' "$wt" "$scratch" >&2
      continue
    fi
    git -C "$MAIN_ROOT" branch -D "$scratch" >/dev/null 2>&1 || true
    printf 'discarded %s\n' "$scratch"
  done
  # clear a recorded merge lock left by an interrupted merge for THIS slug when no live holder owns it
  if [ -n "$lock_slug" ] && [ "$lock_slug" = "$slug" ] && { [ -z "$holder_pid" ] || ! merge_holder_alive "$holder_pid"; }; then
    # state_write_filter requires the state lock; without it a concurrent claim/submit that lands
    # during our read-modify-write is erased by the mv.
    state_lock
    # state_write_filter exits the shell on failure, so `|| true` never caught it and
    # 2>/dev/null hid its error: the process died mid-report with the lock still recorded.
    # Run it in a subshell, unlock, then warn and fail — never claim the lock was cleared.
    local _clear_rc=0
    ( state_write_filter '.mergeLock = null' ) || _clear_rc=1
    state_unlock
    if [ "$_clear_rc" -ne 0 ]; then
      printf 'warning: could not clear the merge lock in coordinator state for %s; recorded mergeLock kept — clear it once no merge is running (coordinator merge-status)\n' "$slug" >&2
      printf 'lease %s stays submitted\n' "$slug"
      exit 1
    fi
    printf 'cleared stale merge lock for %s\n' "$slug"
  fi
  if [ "$abort_lock_held" -eq 1 ]; then
    if [ "$abort_mkdir_lock" -eq 1 ]; then
      rmdir "$abort_lock_dir" 2>/dev/null || true
      trap - EXIT
    else
      flock -u 9 2>/dev/null || true
      exec 9>&-
    fi
  fi
  printf 'lease %s stays submitted\n' "$slug"
}
