/**
 * Workspace evolution: let the project's own shape grow its blueprint.
 *
 * Bootstrap is universal on purpose (workflow docs, maintenance scaffold, runtime and
 * coordinator layout), but a game, an app and a website do not share a layout. The
 * blueprint that `workspace-template.ts` materializes is the adaptation surface: this
 * module reads what the project actually became, proposes the areas the blueprint does
 * not record yet, and records them as `.gitkeep` directory markers (git does not track
 * an empty directory, so the marker is what makes an area survive a clone).
 *
 * Additive by construction: it only ever creates a missing directory or a missing
 * marker file, never overwrites, moves or deletes project content, and it never records
 * a path outside the project root. Detection is advisory text for the agent, never a
 * branch: the same code path serves every project kind.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { findRepository } from "../coordinator/git.ts"
import { isRecord } from "./record.ts"
import { pathPresence } from "./presence.ts"
import { TEMPLATE_KEEPER_FILE, WORKSPACE_TEMPLATE_REL } from "./workspace-template.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"

/** Top-level entries that are runtime, tooling or generated output, never project shape. */
export const WORKSPACE_IGNORED_NAMES: readonly string[] = [
  "node_modules",
  "worktree",
  "worktrees",
  "dist",
  "build",
  "out",
  "coverage",
  "target",
  "vendor",
  "__pycache__",
  "tmp",
  "temp",
  "logs",
]

/** One capture is capped so a noisy root cannot turn the blueprint into a dump. */
export const WORKSPACE_AREA_CAP = 32
/** Explicit `add` paths are capped in depth for the same reason (auto capture is top-level only). */
export const WORKSPACE_AREA_MAX_DEPTH = 4

export interface WorkspaceShape {
  readonly root: string
  /** Top-level project directories, sorted. */
  readonly areas: readonly string[]
  /** Advisory project-kind hints read from marker files; text only, never a branch. */
  readonly signals: readonly string[]
  /** Top-level entries skipped as runtime/tooling/output. */
  readonly ignored: readonly string[]
  readonly notes: readonly string[]
}

export interface WorkspaceEvolutionPlan {
  readonly root: string
  readonly areas: readonly string[]
  readonly templateAreas: readonly string[]
  /** Project areas the blueprint does not record yet. */
  readonly additions: readonly string[]
  /** Blueprint areas the project lacks; the next startup materializes them. */
  readonly pending: readonly string[]
  readonly signals: readonly string[]
  readonly ignored: readonly string[]
  readonly notes: readonly string[]
}

export interface WorkspaceEvolutionResult {
  readonly root: string
  /** Areas newly recorded in the blueprint. */
  readonly recorded: readonly string[]
  /** Project directories created by this call. */
  readonly created: readonly string[]
  /** Project directories that already existed. */
  readonly existing: readonly string[]
  readonly notes: readonly string[]
}

/** Anchor at the repository root so a capture from a subfolder never records a subtree as the shape. */
function workspaceRoot(directory: string): string {
  return findRepository(directory)?.root ?? resolve(directory)
}

/** Sorted entry names of a directory, or none when it is absent/unreadable (a caller notes that). */
function entryNames(dir: string): string[] {
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}

function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Read the project's top-level shape. A dot entry is host/tooling state (`.git`, `.goal-loop`,
 * `.agents`), a known generated/runtime name is skipped, and a symlink is never a shape
 * decision (it may point anywhere): both are reported, not captured.
 */
export function scanWorkspaceShape(directory: string): WorkspaceShape {
  const root = workspaceRoot(directory)
  const areas: string[] = []
  const ignored: string[] = []
  const notes: string[] = []
  for (const name of entryNames(root)) {
    const full = join(root, name)
    let entry
    try {
      entry = lstatSync(full)
    } catch {
      ignored.push(name)
      continue
    }
    if (name.startsWith(".") || WORKSPACE_IGNORED_NAMES.includes(name)) {
      ignored.push(name)
      continue
    }
    if (entry.isSymbolicLink()) {
      notes.push(`${name}: skipped symlink; the blueprint records real directories only`)
      continue
    }
    if (!entry.isDirectory()) continue
    areas.push(name)
  }
  return { root, areas, signals: detectWorkspaceSignals(root, notes), ignored, notes }
}

/** Read one marker file's text, or undefined when it is absent/unreadable (never throws). */
function markerText(root: string, name: string): string | undefined {
  try {
    return readFileSync(join(root, name), "utf8")
  } catch {
    return undefined
  }
}

function packageDependencies(root: string, notes: string[]): readonly string[] {
  const text = markerText(root, "package.json")
  if (text === undefined) return []
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed)) return []
    const names: string[] = []
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      const section = parsed[field]
      if (isRecord(section)) names.push(...Object.keys(section))
    }
    return names
  } catch {
    notes.push("package.json: could not be parsed; dependency signals skipped")
    return []
  }
}

/**
 * Advisory project-kind hints. A hint names evidence ("game (Godot)"), it never selects a
 * layout or a code path: the agent reads it and decides which areas matter.
 */
export function detectWorkspaceSignals(root: string, notes: string[] = []): string[] {
  const signals: string[] = []
  const deps = packageDependencies(root, notes)
  const has = (name: string): boolean => deps.includes(name)
  const marker = (name: string): boolean => pathPresence(join(root, name)) === "present"

  if (marker("project.godot")) signals.push("game (Godot)")
  if (marker("Assets") && marker("ProjectSettings")) signals.push("game (Unity)")
  if (entryNames(root).some((name) => name.endsWith(".uproject"))) signals.push("game (Unreal)")
  if (has("phaser") || has("pixi.js") || has("three") || has("babylonjs")) signals.push("game (web engine)")
  if (marker("index.html")) signals.push("website (index.html)")
  if (has("next") || has("nuxt") || has("gatsby") || has("astro")) signals.push("website framework")
  if (has("react") || has("vue") || has("svelte") || has("solid-js")) signals.push("web app (component framework)")
  if (has("vite") || has("webpack") || has("parcel")) signals.push("bundler")
  if (has("electron") || has("tauri")) signals.push("desktop app")
  if (has("expo") || has("react-native")) signals.push("mobile app")
  if (marker("pyproject.toml") || marker("requirements.txt")) signals.push("python")
  if (marker("Cargo.toml")) signals.push("rust")
  if (marker("go.mod")) signals.push("go")
  if (marker("pubspec.yaml")) signals.push("dart/flutter")
  if (marker("Gemfile")) signals.push("ruby")
  if (marker("composer.json")) signals.push("php")
  if (entryNames(root).some((name) => name.endsWith(".csproj") || name.endsWith(".sln"))) signals.push(".NET")
  if (marker("Dockerfile")) signals.push("containerized")
  return [...new Set(signals)]
}

/** Template area paths (relative, `/`-separated), walking the blueprint tree without following links. */
export function workspaceTemplateAreas(root: string): string[] {
  const areas: string[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const name of entryNames(dir)) {
      if (name === TEMPLATE_KEEPER_FILE) continue
      const full = join(dir, name)
      let entry
      try {
        entry = lstatSync(full)
      } catch {
        continue
      }
      if (!entry.isDirectory()) continue
      const rel = prefix ? `${prefix}/${name}` : name
      areas.push(rel)
      walk(full, rel)
    }
  }
  walk(join(root, WORKSPACE_TEMPLATE_REL), "")
  return areas.sort()
}

/** True when a template area already covers `area` (itself or as an ancestor of a deeper entry). */
function covered(area: string, templateAreas: readonly string[]): boolean {
  return templateAreas.some((entry) => entry === area || entry.startsWith(`${area}/`))
}

/** Read-only proposal: what the project has, what the blueprint records, and the delta. */
export function planWorkspaceEvolution(directory: string): WorkspaceEvolutionPlan {
  const shape = scanWorkspaceShape(directory)
  const templateAreas = workspaceTemplateAreas(shape.root)
  const additions = shape.areas.filter((area) => !covered(area, templateAreas))
  const pending = templateAreas.filter((area) => pathPresence(join(shape.root, area)) === "absent")
  const notes = [...shape.notes]
  if (additions.length > WORKSPACE_AREA_CAP) {
    notes.push(`only the first ${WORKSPACE_AREA_CAP} of ${additions.length} new areas are captured per call`)
  }
  return {
    root: shape.root,
    areas: shape.areas,
    templateAreas,
    additions: additions.slice(0, WORKSPACE_AREA_CAP),
    pending,
    signals: shape.signals,
    ignored: shape.ignored,
    notes,
  }
}

/**
 * Normalize one explicit area path: relative, `/`-separated, no `.`/`..` segment, no ignored
 * root, depth-capped. Returns undefined (with a reason) for anything that could escape the root.
 */
export function normalizeWorkspaceArea(raw: string): { area: string } | { reason: string } {
  const trimmed = raw.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "")
  if (!trimmed) return { reason: "empty path" }
  const segments = trimmed.split("/")
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return { reason: "path must be relative with no . or .. segment" }
  }
  if (trimmed.startsWith("/") || /^[A-Za-z]:/.test(trimmed)) return { reason: "path must be relative to the project root" }
  if (segments.length > WORKSPACE_AREA_MAX_DEPTH) return { reason: `deeper than ${WORKSPACE_AREA_MAX_DEPTH} levels` }
  if (segments[0]!.startsWith(".") || WORKSPACE_IGNORED_NAMES.includes(segments[0]!)) {
    return { reason: `${segments[0]} is runtime/tooling state, not project shape` }
  }
  return { area: segments.join("/") }
}

/**
 * Record areas in the blueprint and create them in the project. With `explicit` paths only
 * those are recorded (an agent naming a precise area); without it, every top-level area the
 * blueprint misses. Existing project content always wins: nothing is overwritten.
 */
export function applyWorkspaceEvolution(directory: string, options: { readonly explicit?: readonly string[] } = {}): WorkspaceEvolutionResult {
  const plan = planWorkspaceEvolution(directory)
  const root = plan.root
  const notes = [...plan.notes]
  const recorded: string[] = []
  const created: string[] = []
  const existing: string[] = []

  let wanted: string[]
  if (options.explicit !== undefined) {
    wanted = []
    for (const raw of options.explicit.slice(0, WORKSPACE_AREA_CAP)) {
      const normalized = normalizeWorkspaceArea(raw)
      if ("reason" in normalized) {
        notes.push(`${raw}: ${normalized.reason}`)
        continue
      }
      if (!wanted.includes(normalized.area)) wanted.push(normalized.area)
    }
    if (options.explicit.length > WORKSPACE_AREA_CAP) notes.push(`only the first ${WORKSPACE_AREA_CAP} explicit paths were read`)
  } else {
    wanted = [...plan.additions]
  }

  for (const area of wanted) {
    const projectDir = join(root, area)
    const projectPresence = pathPresence(projectDir)
    if (projectPresence === "unknown") {
      notes.push(`${area}: project path presence is unknown; left untouched`)
      continue
    }
    const projectContainmentError = workspaceContainmentError(root, [projectDir])
    if (projectContainmentError !== undefined) {
      notes.push(`${area}: ${projectContainmentError}; left untouched`)
      continue
    }
    if (projectPresence === "present" && !isDirectory(projectDir)) {
      notes.push(`${area}: exists as a file in the project; not recorded as a directory`)
      continue
    }

    if (projectPresence === "present") existing.push(area)

    const templateDir = join(root, WORKSPACE_TEMPLATE_REL, area)
    const keeper = join(templateDir, TEMPLATE_KEEPER_FILE)
    const keeperPresence = pathPresence(keeper)
    if (keeperPresence === "unknown") {
      notes.push(`${area}: blueprint path presence is unknown; left untouched`)
      continue
    }
    const blueprintContainmentError = workspaceContainmentError(root, [templateDir, keeper])
    if (blueprintContainmentError !== undefined) {
      notes.push(`${area}: ${blueprintContainmentError}; left untouched`)
      continue
    }

    if (projectPresence === "absent") {
      try {
        mkdirSync(projectDir, { recursive: true })
        created.push(area)
      } catch (error) {
        notes.push(`${area}: could not create the project directory (${(error as Error).message})`)
        continue
      }
    }

    if (keeperPresence === "present") {
      notes.push(`${area}: already recorded in the blueprint`)
      continue
    }
    try {
      mkdirSync(templateDir, { recursive: true })
      writeFileSync(keeper, "", { flag: "wx" })
      recorded.push(area)
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "EEXIST") notes.push(`${area}: already recorded in the blueprint`)
      else notes.push(`${area}: could not record the blueprint marker (${(error as Error).message})`)
    }
  }

  return { root, recorded, created, existing, notes }
}

/** One fact line: `label (n): a, b` or `label (0): none`. */
function listed(label: string, items: readonly string[], empty = "none"): string {
  return `${label} (${items.length}): ${items.length > 0 ? items.join(", ") : empty}`
}

/** Compact text for a tool/command reply: facts first, one line each, no walls. */
export function formatWorkspacePlan(plan: WorkspaceEvolutionPlan): string {
  const lines = [`workspace blueprint: ${plan.root}`, `signals: ${plan.signals.join(", ") || "none detected"}`]
  lines.push(listed("project areas", plan.areas))
  lines.push(listed("blueprint areas", plan.templateAreas))
  lines.push(listed("missing from blueprint", plan.additions))
  if (plan.pending.length > 0) lines.push(listed("in blueprint, absent now", plan.pending))
  if (plan.ignored.length > 0) lines.push(`ignored: ${plan.ignored.join(", ")}`)
  lines.push(...plan.notes)
  return lines.join("\n")
}

/** Compact text for a capture reply. */
export function formatWorkspaceResult(result: WorkspaceEvolutionResult): string {
  const lines = [`workspace blueprint: ${result.root}`, listed("recorded", result.recorded)]
  if (result.created.length > 0) lines.push(listed("created", result.created))
  if (result.existing.length > 0) lines.push(listed("already present", result.existing))
  lines.push(...result.notes)
  return lines.join("\n")
}
