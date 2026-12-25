/**
 * Workspace refresh for generated scaffold files.
 *
 * Create-if-missing seeding keeps an old workspace frozen forever: every generated file
 * already exists, so a newer goal-loop never updates it and an agent reads instructions
 * from several versions at once. This module brings those files up to the current
 * templates without clobbering user edits.
 *
 * `.goal-loop/scaffold-manifest.json` records the hash of the content the generator last
 * wrote for each managed file:
 * - a file that still matches its recorded hash is unedited generator output and is
 *   refreshed to the current template;
 * - a file that differs from its recorded hash was edited by the user and is kept;
 * - a file with no manifest entry predates the manifest: it is refreshed after its
 *   previous content is copied to `.goal-loop/scaffold-backup/<timestamp>/`, except files
 *   marked `adopt` (the project's own documents), which are kept and never recorded: a
 *   recorded hash would read as generator output on the next run and replace the document
 *   with the starter template.
 *
 * The marker-delimited AGENTS.md maintenance block follows the same rule under its own
 * manifest key (`AGENTS.md#maintenance`): it is refreshed in place only while it still
 * matches the hash the generator recorded. A project that edits the block owns it, so it
 * is kept as-is instead of being rewritten on every startup.
 *
 * `GOAL_LOOP_NO_WORKSPACE_UPDATE=1` opts out entirely. Only the main checkout refreshes:
 * a linked worktree's tracked files belong to a lease branch, and rewriting them there
 * would dirty every agent's worktree.
 */
import { errorSignature } from "../errors/index.ts"
import { createHash } from "node:crypto"
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { coordinatorRoot, findRepository } from "../coordinator/git.ts"
import { isRecord } from "./record.ts"
import { parseBool } from "../parse.ts"
import { provesAbsence } from "./presence.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"
import { MAINTENANCE_END_MARKER, MAINTENANCE_START_MARKER, maintenancePointerBlock } from "./workflow.ts"

export const NO_WORKSPACE_UPDATE_ENV = "GOAL_LOOP_NO_WORKSPACE_UPDATE"
/**
 * Manifest key for the AGENTS.md maintenance block. It is not a file path: the block lives
 * inside a user-owned file, so its hash is recorded separately from the whole-file entries.
 */
export const AGENTS_MAINTENANCE_MANIFEST_KEY = "AGENTS.md#maintenance"
export const SCAFFOLD_MANIFEST_REL = ".goal-loop/scaffold-manifest.json"
export const SCAFFOLD_BACKUP_REL = ".goal-loop/scaffold-backup"
export const SCAFFOLD_MANIFEST_VERSION = 1

/** One scaffold file the workspace generator owns. */
export interface ManagedFile {
  /** Path relative to the project root, `/`-separated. */
  readonly rel: string
  /** Current generated content, read lazily so one vanished source only fails its own entry. */
  readonly read: () => Buffer
  /** Policy when the file predates the manifest: refresh it (with a backup) or adopt it
   * untouched and unrecorded, so it is never mistaken for generator output. */
  readonly legacy: "refresh" | "adopt"
}

export interface WorkspaceRefreshOptions {
  readonly projectRoot: string
  readonly entries: readonly ManagedFile[]
  /** Maintenance check command for the AGENTS.md pointer block. */
  readonly checkCommand: string
  readonly env?: NodeJS.ProcessEnv
  /** Clock for the backup stamp; tests pin it. */
  readonly now?: Date
}

export interface WorkspaceRefreshResult {
  readonly updated: string[]
  readonly kept: string[]
  readonly adopted: string[]
  readonly notes: string[]
}

const hash = (content: Buffer): string => createHash("sha256").update(content).digest("hex")

/**
 * Whether `projectRoot` is the main checkout. A linked worktree's `.git` is a pointer into
 * `<main>/.git/worktrees/<name>`; its tracked files belong to a lease branch, so the
 * refresh leaves them to the branch owner. A folder outside git is its own workspace.
 */
function isMainCheckout(projectRoot: string): boolean {
  const repository = findRepository(projectRoot)
  if (!repository) return true
  if (basename(dirname(repository.gitDir)) === "worktrees") return false
  return resolve(coordinatorRoot(repository)) === resolve(repository.root)
}

interface ManifestState {
  readonly status: "missing" | "ok" | "skipped"
  readonly files: Record<string, string>
}

/** Parse the manifest; a missing one is the ordinary legacy workspace. An unreadable or
 * malformed one is never read as empty: that would turn every file into a legacy refresh. */
function loadManifest(path: string, notes: string[]): ManifestState {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    if (provesAbsence(error)) return { status: "missing", files: {} }
    notes.push(`${SCAFFOLD_MANIFEST_REL}: could not be read (${errorSignature(error)}); workspace files were not refreshed`)
    return { status: "skipped", files: {} }
  }
  const invalid = `${SCAFFOLD_MANIFEST_REL}: has invalid shape (expected {"version": ${SCAFFOLD_MANIFEST_VERSION}, "files": {path: hash}}); workspace files were not refreshed`
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    notes.push(`${SCAFFOLD_MANIFEST_REL}: has invalid shape (${errorSignature(error)}); workspace files were not refreshed`)
    return { status: "skipped", files: {} }
  }
  const record = isRecord(parsed) ? parsed : undefined
  if (record?.version !== SCAFFOLD_MANIFEST_VERSION || !isRecord(record.files)) {
    notes.push(invalid)
    return { status: "skipped", files: {} }
  }
  const files = record.files
  const out: Record<string, string> = {}
  for (const [rel, value] of Object.entries(files)) {
    if (typeof value !== "string") {
      notes.push(invalid)
      return { status: "skipped", files: {} }
    }
    out[rel] = value
  }
  return { status: "ok", files: out }
}

function writeManifest(projectRoot: string, path: string, files: Record<string, string>, notes: string[]): void {
  // The manifest lives under `.goal-loop/`, which a repository can commit as a symlink:
  // writing through it would put the manifest (and later reads of it) outside the project.
  const containmentError = workspaceContainmentError(projectRoot, [path])
  if (containmentError !== undefined) {
    notes.push(`${SCAFFOLD_MANIFEST_REL}: ${containmentError}; not written`)
    return
  }
  const sorted: Record<string, string> = {}
  for (const rel of Object.keys(files).sort()) sorted[rel] = files[rel] as string
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ version: SCAFFOLD_MANIFEST_VERSION, files: sorted }, null, 2)}\n`, "utf8")
}

/**
 * Refresh one managed file. Returns whether the manifest changed. Never writes a
 * presence-unknown path, a symlink, or a file whose previous content could not be backed up.
 */
function refreshEntry(projectRoot: string, entry: ManagedFile, files: Record<string, string>, stamp: string, result: WorkspaceRefreshResult): boolean {
  const path = join(projectRoot, entry.rel)
  try {
    if (lstatSync(path).isSymbolicLink()) {
      result.notes.push(`${entry.rel}: is a symlink, left unchanged`)
      return false
    }
  } catch (error) {
    // One stat, not a presence probe plus a stat: absent stays silent, any other failure is noted.
    if (!provesAbsence(error)) result.notes.push(`${entry.rel}: could not be inspected (${errorSignature(error)}), left unchanged`)
    return false
  }
  // `lstatSync` above only judges the last component: a symlinked ancestor directory still
  // redirects every read and write. Containment covers all existing components.
  const containmentError = workspaceContainmentError(projectRoot, [path])
  if (containmentError !== undefined) {
    result.notes.push(`${entry.rel}: ${containmentError}; left unchanged`)
    result.kept.push(entry.rel)
    return false
  }
  let disk: Buffer
  try {
    disk = readFileSync(path)
  } catch (error) {
    result.notes.push(`${entry.rel}: could not be read (${errorSignature(error)}), left unchanged`)
    return false
  }
  let desired: Buffer
  try {
    desired = entry.read()
  } catch (error) {
    result.notes.push(`${entry.rel}: current template could not be read (${errorSignature(error)}), left unchanged`)
    return false
  }
  const diskHash = hash(disk)
  const desiredHash = hash(desired)
  if (diskHash === desiredHash) {
    if (files[entry.rel] === desiredHash) return false
    files[entry.rel] = desiredHash
    return true
  }
  const recorded = files[entry.rel]
  // Adopt-policy files are project-owned even when a manifest recorded their bytes.
  if (recorded === diskHash && entry.legacy !== "adopt") {
    try {
      writeFileSync(path, desired)
    } catch (error) {
      result.notes.push(`${entry.rel}: could not be refreshed (${errorSignature(error)}), left unchanged`)
      return false
    }
    files[entry.rel] = desiredHash
    result.updated.push(entry.rel)
    result.notes.push(`${entry.rel}: updated to the current template`)
    return true
  }
  if (recorded !== undefined) {
    result.kept.push(entry.rel)
    return false
  }
  if (entry.legacy === "adopt") {
    // Never record an adopted document: `files` means "content the generator wrote", and a
    // recorded hash equal to the disk makes the next run refresh it to the starter template.
    result.adopted.push(entry.rel)
    return false
  }
  const backup = join(projectRoot, SCAFFOLD_BACKUP_REL, stamp, entry.rel)
  const backupContainmentError = workspaceContainmentError(projectRoot, [backup])
  if (backupContainmentError !== undefined) {
    result.notes.push(`${entry.rel}: ${backupContainmentError}; left unchanged`)
    return false
  }
  try {
    mkdirSync(dirname(backup), { recursive: true })
    copyFileSync(path, backup)
  } catch (error) {
    result.notes.push(`${entry.rel}: could not back up the previous content (${errorSignature(error)}), left unchanged`)
    return false
  }
  try {
    writeFileSync(path, desired)
  } catch (error) {
    result.notes.push(`${entry.rel}: could not be refreshed (${errorSignature(error)}), left unchanged`)
    return false
  }
  files[entry.rel] = desiredHash
  result.updated.push(entry.rel)
  result.notes.push(`${entry.rel}: updated to the current template (previous content backed up under ${SCAFFOLD_BACKUP_REL}/${stamp}/)`)
  return true
}

/**
 * Replace the bytes between the AGENTS.md maintenance markers with the current block,
 * preserving everything outside them, but only while the block is still generator output.
 * The block is generator-owned when it matches the hash recorded under
 * `AGENTS.md#maintenance`; a block with no record, or one edited since, belongs to the
 * project and is kept. Unbalanced markers are left to the seeding pass. Returns whether the
 * manifest changed.
 */
function refreshAgentsPointer(projectRoot: string, checkCommand: string, files: Record<string, string>, result: WorkspaceRefreshResult): boolean {
  const path = join(projectRoot, "AGENTS.md")
  try {
    if (lstatSync(path).isSymbolicLink()) {
      result.notes.push("AGENTS.md: is a symlink, left unchanged")
      return false
    }
  } catch (error) {
    if (!provesAbsence(error)) result.notes.push(`AGENTS.md: could not be inspected (${errorSignature(error)}), left unchanged`)
    return false
  }
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    result.notes.push(`AGENTS.md: could not be read (${errorSignature(error)}), left unchanged`)
    return false
  }
  const start = text.indexOf(MAINTENANCE_START_MARKER)
  const end = text.indexOf(MAINTENANCE_END_MARKER)
  if (start === -1 || end <= start) return false
  const after = end + MAINTENANCE_END_MARKER.length
  const current = text.slice(start, after)
  const desired = maintenancePointerBlock(checkCommand)
  const desiredHash = hash(Buffer.from(desired))
  const recorded = files[AGENTS_MAINTENANCE_MANIFEST_KEY]
  const refresh = current !== desired && recorded === hash(Buffer.from(current))
  const changed = recorded !== desiredHash
  if (refresh) {
    try {
      writeFileSync(path, text.slice(0, start) + desired + text.slice(after), "utf8")
      result.notes.push("AGENTS.md: maintenance pointer refreshed")
    } catch (error) {
      result.notes.push(`AGENTS.md: could not be refreshed (${errorSignature(error)}), left unchanged`)
      return false
    }
  }
  files[AGENTS_MAINTENANCE_MANIFEST_KEY] = desiredHash
  return changed
}

/**
 * Bring the managed scaffold files in `projectRoot` up to the current templates.
 * Best effort and idempotent: a second run over an unchanged workspace writes nothing.
 */
export function refreshWorkspaceScaffold(options: WorkspaceRefreshOptions): WorkspaceRefreshResult {
  const { projectRoot, entries, checkCommand } = options
  const env = options.env ?? process.env
  const result: WorkspaceRefreshResult = { updated: [], kept: [], adopted: [], notes: [] }
  if (parseBool(env[NO_WORKSPACE_UPDATE_ENV]) === true) {
    result.notes.push(`workspace: ${NO_WORKSPACE_UPDATE_ENV} is set; generated files were not refreshed`)
    return result
  }
  if (!isMainCheckout(projectRoot)) return result
  const manifestPath = join(projectRoot, SCAFFOLD_MANIFEST_REL)
  const manifest = loadManifest(manifestPath, result.notes)
  if (manifest.status === "skipped") return result
  const files = { ...manifest.files }
  const stamp = (options.now ?? new Date()).toISOString().replace(/[:.]/g, "-")
  let dirty = false
  for (const entry of entries) dirty = refreshEntry(projectRoot, entry, files, stamp, result) || dirty
  dirty = refreshAgentsPointer(projectRoot, checkCommand, files, result) || dirty
  if (dirty) writeManifest(projectRoot, manifestPath, files, result.notes)
  return result
}
