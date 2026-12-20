/**
 * Adopt the old template's exact generated files without deleting project content.
 * Backups and the marker live under the already-ignored scaffold-backup directory.
 */
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { basename, dirname, join, resolve } from "node:path"
import { coordinatorRoot, findRepository } from "../coordinator/git.ts"
import type { Repository } from "../coordinator/git.ts"
import { errorSignature } from "../errors/index.ts"
import { parseBool } from "../parse.ts"
import { provesAbsence } from "./presence.ts"
import { NO_WORKSPACE_UPDATE_ENV, SCAFFOLD_BACKUP_REL } from "./workspace-refresh.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"

const MARKER_REL = ".goal-loop/scaffold-backup/legacy-workspace-migration.txt"
const MIGRATION_BACKUP_REL = ".goal-loop/scaffold-backup/legacy-workspace-migration"
const LEGACY_FILES = [
  { rel: "DESIGN.md", size: 2904, sha256: "5d6220f508a0a74658d886e80d23f549fa17a612f985c10c3a06ef9d062d60f7" },
  { rel: "design/README.md", size: 611, sha256: "0251cb9f8e9d51a02a253c85c149882fc4203e6c3f6c3828fd1b6b7e65f96022" },
  { rel: "design/tokens.css", size: 2717, sha256: "621914caf8a025d7c6f1e95b92d145b2c503be37958a713bdd0c84648e157b4d" },
] as const

type LegacyFile = (typeof LEGACY_FILES)[number]
type ExactFile = LegacyFile & { readonly path: string }

export interface LegacyWorkspaceMigrationOptions {
  readonly env?: NodeJS.ProcessEnv
}

export interface LegacyWorkspaceMigrationResult {
  readonly adopted: string[]
  readonly existing: string[]
  readonly notes: string[]
}

interface Inspection {
  readonly existing: string[]
  readonly exact: ExactFile[]
  readonly safe: boolean
  readonly notes: string[]
}

const hash = (content: Buffer): string => createHash("sha256").update(content).digest("hex")
const empty = (): LegacyWorkspaceMigrationResult => ({ adopted: [], existing: [], notes: [] })

function canonical(path: string): boolean {
  try {
    return realpathSync(path) === resolve(path)
  } catch {
    return false
  }
}

function sameRoot(left: string, right: string): boolean {
  if (resolve(left) === resolve(right)) return true
  try {
    return realpathSync(left) === realpathSync(right)
  } catch {
    return false
  }
}

function linked(repository: Repository): boolean {
  return basename(dirname(repository.gitDir)) === "worktrees"
}

function sameRepository(project: Repository, plugin: Repository): boolean {
  try {
    return realpathSync(coordinatorRoot(project)) === realpathSync(coordinatorRoot(plugin))
  } catch {
    return true
  }
}

function readAdopted(root: string): { adopted: Set<string>; error?: string } {
  const marker = join(root, MARKER_REL)
  const backup = join(root, SCAFFOLD_BACKUP_REL)
  const goalLoop = join(root, ".goal-loop")
  if (!canonical(root) || workspaceContainmentError(root, [marker]) !== undefined) {
    return { adopted: new Set(), error: "workspace root or migration marker is unsafe" }
  }
  try {
    const entry = lstatSync(goalLoop)
    if (!entry.isDirectory() || entry.isSymbolicLink() || !canonical(goalLoop)) return { adopted: new Set(), error: ".goal-loop is not a regular directory" }
  } catch (error) {
    if (!provesAbsence(error)) return { adopted: new Set(), error: `.goal-loop could not be inspected (${errorSignature(error)})` }
  }
  try {
    const entry = lstatSync(backup)
    if (!entry.isDirectory() || entry.isSymbolicLink() || !canonical(backup)) return { adopted: new Set(), error: "scaffold backup is not a regular directory" }
  } catch (error) {
    if (!provesAbsence(error)) return { adopted: new Set(), error: `scaffold backup could not be inspected (${errorSignature(error)})` }
  }
  try {
    const entry = lstatSync(marker)
    if (!entry.isFile() || entry.isSymbolicLink() || !canonical(marker)) return { adopted: new Set(), error: "migration marker is not a regular file" }
  } catch (error) {
    if (!provesAbsence(error)) return { adopted: new Set(), error: `migration marker could not be inspected (${errorSignature(error)})` }
  }
  let text: string
  try {
    text = readFileSync(marker, "utf8")
  } catch (error) {
    if (provesAbsence(error)) return { adopted: new Set() }
    return { adopted: new Set(), error: `migration marker could not be read (${errorSignature(error)})` }
  }
  const adopted = new Set(text.split("\n").filter(Boolean))
  if ([...adopted].some((rel) => !LEGACY_FILES.some((file) => file.rel === rel))) {
    return { adopted: new Set(), error: "migration marker contains an unknown path" }
  }
  return { adopted }
}

function parentError(root: string, path: string): string | undefined {
  const parent = dirname(path)
  if (resolve(parent) === resolve(root)) return undefined
  try {
    const entry = lstatSync(parent)
    if (!entry.isDirectory() || entry.isSymbolicLink() || !canonical(parent)) return "parent is not a regular directory"
  } catch (error) {
    if (!provesAbsence(error)) return `parent could not be inspected (${errorSignature(error)})`
  }
  return undefined
}

function inspect(root: string): Inspection {
  const existing: string[] = []
  const exact: ExactFile[] = []
  const notes: string[] = []
  let safe = true
  for (const file of LEGACY_FILES) {
    const path = join(root, file.rel)
    const parentFailure = parentError(root, path)
    if (parentFailure) {
      safe = false
      notes.push(`${file.rel}: ${parentFailure}; preserved`)
      continue
    }
    let stat
    try {
      stat = lstatSync(path)
    } catch (error) {
      if (provesAbsence(error)) continue
      safe = false
      notes.push(`${file.rel}: could not be inspected (${errorSignature(error)})`)
      continue
    }
    existing.push(file.rel)
    if (!stat.isFile() || stat.isSymbolicLink() || !canonical(path) || workspaceContainmentError(root, [path]) !== undefined) {
      safe = false
      notes.push(`${file.rel}: not a regular contained file; preserved`)
      continue
    }
    let content: Buffer
    try {
      content = readFileSync(path)
    } catch (error) {
      safe = false
      notes.push(`${file.rel}: could not be read (${errorSignature(error)})`)
      continue
    }
    if (content.length !== file.size || hash(content) !== file.sha256) {
      safe = false
      notes.push(`${file.rel}: content differs from the old template; preserved`)
      continue
    }
    exact.push({ ...file, path })
  }
  return { existing, exact, safe, notes }
}

function backup(root: string, file: ExactFile): string | undefined {
  const backupRoot = join(root, MIGRATION_BACKUP_REL)
  const destination = join(backupRoot, file.rel)
  if (workspaceContainmentError(root, [destination]) !== undefined || workspaceContainmentError(root, [file.path]) !== undefined || !canonical(file.path)) return "source or backup is unsafe"
  try {
    const source = lstatSync(file.path)
    if (!source.isFile() || source.isSymbolicLink()) return "source is not a regular file"
    try {
      const existingRoot = lstatSync(backupRoot)
      if (!existingRoot.isDirectory() || existingRoot.isSymbolicLink() || !canonical(backupRoot)) return "backup root is not a regular directory"
    } catch (error) {
      if (!provesAbsence(error)) return `backup root could not be inspected (${errorSignature(error)})`
    }
    mkdirSync(dirname(destination), { recursive: true })
    if (!canonical(dirname(destination))) return "backup directory contains a symlink"
    try {
      const existing = lstatSync(destination)
      if (!existing.isFile() || existing.isSymbolicLink() || !canonical(destination)) return "backup is not a regular file"
    } catch (error) {
      if (!provesAbsence(error)) return `backup could not be inspected (${errorSignature(error)})`
    }
    try {
      copyFileSync(file.path, destination, constants.COPYFILE_EXCL)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return errorSignature(error)
    }
    if (hash(readFileSync(destination)) !== file.sha256) return "backup content does not match"
    return undefined
  } catch (error) {
    return errorSignature(error)
  }
}

function writeMarker(root: string, adopted: ReadonlySet<string>): string | undefined {
  const marker = join(root, MARKER_REL)
  if (workspaceContainmentError(root, [marker]) !== undefined || !canonical(dirname(marker))) return "marker is unsafe"
  try {
    const existing = lstatSync(marker)
    if (!existing.isFile() || existing.isSymbolicLink() || !canonical(marker)) return "marker is not a regular file"
  } catch (error) {
    if (!provesAbsence(error)) return `marker could not be inspected (${errorSignature(error)})`
  }
  try {
    writeFileSync(marker, `${[...adopted].sort().join("\n")}\n`, "utf8")
    return undefined
  } catch (error) {
    return errorSignature(error)
  }
}

/** Adopt exact legacy files, preserving every original and failing closed on uncertainty. */
export function migrateLegacyWorkspace(
  projectRoot: string,
  pluginRoot?: string,
  options: LegacyWorkspaceMigrationOptions = {},
): LegacyWorkspaceMigrationResult {
  try {
    const env = options.env ?? process.env
    if (parseBool(env[NO_WORKSPACE_UPDATE_ENV]) === true) {
      return { adopted: [], existing: [], notes: [`workspace: ${NO_WORKSPACE_UPDATE_ENV}=true; legacy files were not migrated`] }
    }
    if (!pluginRoot || sameRoot(projectRoot, pluginRoot)) return empty()
    const projectRepository = findRepository(projectRoot)
    const pluginRepository = findRepository(pluginRoot)
    if (projectRepository && pluginRepository && (linked(projectRepository) || linked(pluginRepository) || sameRepository(projectRepository, pluginRepository))) return empty()

    const state = readAdopted(projectRoot)
    if (state.error) return { adopted: [], existing: [], notes: [state.error] }
    const inspection = inspect(projectRoot)
    if (!inspection.safe) return { adopted: [], existing: inspection.existing, notes: inspection.notes }
    const fresh = inspection.exact.filter((file) => !state.adopted.has(file.rel))
    if (fresh.length === 0) return { adopted: [], existing: inspection.existing, notes: inspection.notes }

    for (const file of fresh) {
      const failure = backup(projectRoot, file)
      if (failure) return { adopted: [], existing: inspection.existing, notes: [...inspection.notes, `workspace: backup failed for ${file.rel} (${failure})`] }
    }
    const adopted = new Set([...state.adopted, ...fresh.map((file) => file.rel)])
    const markerError = writeMarker(projectRoot, adopted)
    if (markerError) return { adopted: [], existing: inspection.existing, notes: [...inspection.notes, `workspace: could not record migration (${markerError})`] }
    return {
      adopted: fresh.map((file) => file.rel),
      existing: inspection.existing,
      notes: [...inspection.notes, `workspace: adopted legacy files (${fresh.map((file) => file.rel).join(", ")}); originals preserved, backups under ${MIGRATION_BACKUP_REL}/`],
    }
  } catch (error) {
    return { adopted: [], existing: [], notes: [`workspace: legacy migration failed closed (${errorSignature(error)})`] }
  }
}
