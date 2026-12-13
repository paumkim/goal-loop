/**
 * File watcher. Records timestamp, source=fs, kind, repo, cwd/path, branch when known.
 * Debounces rapid saves per path; never reads or captures file contents; ignore rules
 * drop noise, generated files, sensitive files and VCS/dependency/build internals.
 */
import { watch, statSync, type FSWatcher } from "node:fs"
import { resolve, dirname } from "node:path"
import { makeFsEvent, scrubEvent, type ContextEvent } from "./events.ts"
import { isIgnoredPath, loadIgnoreRules, type IgnoreRules } from "./ignore.ts"
import { repoInfoFor } from "./repo.ts"
import { errorMessage, errorSignature } from "./errors.ts"

export interface WatchedRoot {
  readonly root: string
  readonly watcher: FSWatcher
  readonly rules: IgnoreRules
}

export interface WatcherHandle {
  readonly roots: readonly WatchedRoot[]
  close(): void
  /** Number of events emitted so far. */
  readonly emitted: number
}

/** Debounce window for rapid saves. */
export const FS_DEBOUNCE_MS = 250

const KIND_RANK: Record<string, number> = { rename: 0, change: 1 }

/** Lower rank wins when coalescing; unknown kinds rank last so a known kind always beats one. */
const kindRank = (rawKind: string): number => KIND_RANK[rawKind] ?? Number.POSITIVE_INFINITY

export function startWatcher(
  roots: readonly string[],
  emit: (event: ContextEvent) => void,
  extraPatterns: readonly RegExp[] = [],
  debounceMs: number = FS_DEBOUNCE_MS,
  onError?: (error: unknown) => void,
): WatcherHandle {
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; rawKind: string; root: string; rules: IgnoreRules }>()
  const watched: WatchedRoot[] = []
  let emitted = 0

  for (const rootInput of roots) {
    const root = resolve(rootInput)
    const rules = loadIgnoreRules(root, onError)
    // One reporter for both the synchronous watch() failure and the async FSWatcher
    // `error` event: silently, a dead watcher reads as a healthy capture that simply
    // stopped seeing changes. Via `onError` when given (wrapped with the root, cause
    // preserved), else the stderr line the synchronous path always used. Fenced: a
    // throwing hook must never break the watcher or the other roots.
    const reportWatchFailure = (error: unknown): void => {
      try {
        if (onError) {
          onError(
            new Error(
              `local-context watcher failed for ${root}: ${errorMessage(error)}`,
              { cause: error },
            ),
          )
        } else {
          process.stderr.write(`local-context: cannot watch ${root}: ${errorSignature(error)}\n`)
        }
      } catch {
        // Reporting runs in a catch; a throwing reporter must not take capture down.
      }
    }
    let watcher: FSWatcher
    try {
      watcher = watch(root, { recursive: true }, (rawKind, name) => {
        if (name === null) return
        const absPath = resolve(root, String(name))
        if (isIgnoredPath(absPath, root, rules)) return
        const key = `${root}\0${absPath}`
        const existing = pending.get(key)
        // Prefer `rename` (structure change) over `change` when coalescing: lower rank
        // wins, so a create-then-write burst stays a create.
        const rawKindWinner = existing && kindRank(existing.rawKind) <= kindRank(rawKind) ? existing.rawKind : rawKind
        if (existing) clearTimeout(existing.timer)
        const timer = setTimeout(() => {
          pending.delete(key)
          const event = buildEvent(absPath, rawKindWinner, root, rules, extraPatterns, reportWatchFailure)
          if (!event) return
          emitted += 1
          emit(event)
        }, Math.min(debounceMs, 2_147_483_647)) // clamp: delays overflow above 2^31-1 (Bun fires at once instead)
        pending.set(key, { timer, rawKind: rawKindWinner, root, rules })
      })
    } catch (error) {
      // A root that cannot be watched must not kill other roots.
      reportWatchFailure(error)
      continue
    }
    watcher.on("error", (error) => reportWatchFailure(error))
    watched.push({ root, watcher, rules })
  }

  return {
    roots: watched,
    get emitted() {
      return emitted
    },
    close() {
      for (const { timer } of pending.values()) clearTimeout(timer)
      pending.clear()
      for (const { watcher } of watched) watcher.close()
    },
  }
}

/** Only these stat failures prove the path is absent; anything else leaves existence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

type StatOutcome = { readonly isDirectory: () => boolean; readonly mtimeMs: number; readonly size: number }

export const buildEvent = (
  absPath: string,
  rawKind: string,
  root: string,
  _rules: IgnoreRules,
  extraPatterns: readonly RegExp[],
  onStatError?: (error: unknown) => void,
  statPath: (path: string) => StatOutcome = statSync,
): ContextEvent | null => {
  let kind: string
  let mtimeMs: number | undefined
  let size: number | undefined
  let exists = false
  try {
    const stat = statPath(absPath)
    exists = true
    // Ignore directory-level noise; only files (and removed paths) produce events.
    if (stat.isDirectory()) return null
    mtimeMs = stat.mtimeMs
    size = stat.size
  } catch (error) {
    if (!provesAbsence(error)) {
      // EACCES/EMFILE/ELOOP say nothing about existence: recording a delete would store a false
      // fact. Drop this event instead and surface the failure through the watcher's reporter.
      try {
        onStatError?.(error)
      } catch {
        // Reporting runs in a catch; a throwing reporter must not take capture down.
      }
      return null
    }
    exists = false
  }
  if (rawKind === "rename") {
    kind = exists ? "create" : "delete"
  } else {
    kind = exists ? "change" : "delete"
  }
  const { repo, branch } = repoInfoFor(exists ? absPath : dirname(absPath))
  const event = makeFsEvent(
    { kind, path: absPath, cwd: dirname(absPath), repo, branch, watchedRoot: root, mtimeMs, size, ts: Date.now() },
    extraPatterns,
  )
  return scrubEvent(event, extraPatterns)
}

