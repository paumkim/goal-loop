/**
 * Precompiles the TUI entry to dist/tui.js.
 *
 * OpenCode compiles plugin JSX with OpenTUI's Solid transform, but that transform skips every file under
 * node_modules, so an installed package must ship already-compiled Solid output. Host-provided modules stay
 * external: OpenCode rewrites them to its own runtime instances at load time.
 *
 *   bun script/gate/build.ts                     # write dist/tui.js
 *   bun script/gate/build.ts --check             # fail when the committed artifact is stale; never repairs it
 *   bun script/gate/build.ts --check --target X  # compare against X instead (tests)
 *
 * Publishing is atomic: the build runs off to the side and each committed artifact is renamed into place,
 * so opencode's plugin watcher never reads a missing or half-written `dist/tui.js` mid-rebuild (that race
 * surfaced in the TUI as "Plugin failed: goal-loop").
 *
 * `--check` exists because `bun run check` used to rebuild the artifact without ever comparing it to the
 * committed copy: a stale dist/tui.js (committed TUI behind src/tui.tsx) passed every gate and shipped. The
 * check builds into a temporary directory and compares that output to the committed artifact without ever
 * writing to dist, so a failed check leaves the tree exactly as it was and `bun run compile` stays the only
 * repair. This holds even when the artifact is missing.
 */
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, rmdirSync, statSync } from "node:fs"
import path from "node:path"
const root = path.resolve(import.meta.dir, "..", "..")
const args = process.argv.slice(2)
if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
  console.log("usage: bun script/gate/build.ts [--check] [--target <file>]")
  process.exit(0)
}
// Validate args before any temp dir is created or any build starts: a trailing
// --target or an unknown flag must fail fast instead of building the wrong thing.
let check = false
let targetValue: string | undefined
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index]!
  if (arg === "--check") {
    if (check) {
      console.error("usage: bun script/gate/build.ts [--check] [--target <file>] (duplicate --check)")
      process.exit(1)
    }
    check = true
  } else if (arg === "--target") {
    if (targetValue !== undefined) {
      console.error("usage: bun script/gate/build.ts [--check] [--target <file>] (duplicate --target)")
      process.exit(1)
    }
    const targetArgValue = args[index + 1]
    if (targetArgValue === undefined || targetArgValue.trim() === "" || targetArgValue.startsWith("-")) {
      console.error("usage: bun script/gate/build.ts [--check] [--target <file>] (--target requires a value)")
      process.exit(1)
    }
    targetValue = targetArgValue
    index += 1
  } else {
    console.error(`usage: bun script/gate/build.ts [--check] [--target <file>] (unknown argument "${arg}")`)
    process.exit(1)
  }
}
const artifact = path.join(root, "dist", "tui.js")
// The comparison target: the artifact itself unless a test points somewhere else.
const outFile = targetValue !== undefined ? path.resolve(targetValue) : artifact
/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}
const entrypoint = path.join(root, "src", "tui.tsx")
// Probe the entry before any temp dir exists: an absent entry is a FAIL line, not a raw
// Bun.build ENOENT stack, and a check leaves the tree exactly as found. A looped or
// unreadable entry still throws here, failing loudly instead of reading as missing.
try {
  statSync(entrypoint)
} catch (error) {
  if (!provesAbsence(error)) throw error
  console.error("FAIL: src/tui.tsx is missing; restore src/tui.tsx and rerun")
  process.exit(1)
}
// Captured before the build: a comparison against what the build just wrote proves nothing.
const compared = check ? await Bun.file(outFile).text().catch(() => undefined) : undefined
// A check builds off to the side: dist is never a write target, so there is nothing to restore when the
// artifact is absent or the comparison fails. The temp dir lives under dist so Bun's module-path comments
// stay relative to the checkout and normalize identically to a normal compile.
// Both temp dirs live under dist/, so an absent dist/ is created first — otherwise a checkout without
// one dies in mkdtempSync with a raw ENOENT before the check can report its missing artifact or the
// compile it prescribes as the repair can run. A check removes a dist/ it created (finish below):
// --check is read-only and must leave the tree exactly as found.
const distDir = path.join(root, "dist")
const createdDist = !existsSync(distDir)
if (createdDist) mkdirSync(distDir, { recursive: true })
const checkDir = check ? mkdtempSync(path.join(root, "dist", ".check-")) : undefined
// Build off to the side in compile mode too. Bun.build writes entrypoint outputs into its outdir; pointing
// that at dist/tui.js made the committed artifact briefly disappear on every rebuild. The host reconciles
// plugins by reading that file, so the window produced an ENOENT and a "Plugin failed" toast.
const buildDir = check ? undefined : mkdtempSync(path.join(root, "dist", ".build-"))
const outdir = checkDir ?? buildDir ?? path.join(root, "dist")
const finish: (code: number) => never = (code) => {
  if (checkDir) rmSync(checkDir, { recursive: true, force: true })
  if (buildDir) rmSync(buildDir, { recursive: true, force: true })
  // Compile keeps a created dist/ (the artifact is published into it); a check removes it again once
  // its temp dir is gone and nothing else landed there, restoring the tree exactly as found.
  if (check && createdDist && existsSync(distDir) && readdirSync(distDir).length === 0) rmdirSync(distDir)
  process.exit(code)
}
/** A path fit for a message: repo-relative inside the checkout, absolute outside it (tests point at temp files). */
const label = (file: string): string => {
  const relative = path.relative(root, file)
  return relative.startsWith("..") ? file : relative
}
const result = await Bun.build({
  entrypoints: [entrypoint],
  outdir,
  target: "bun",
  format: "esm",
  external: ["@opencode/plugin", "@opencode/plugin/*", "@opentui/*", "solid-js", "solid-js/*"],
  plugins: [createSolidTransformPlugin({ moduleName: "@opentui/solid" })],
})
if (!result.success) {
  for (const log of result.logs) console.error(log)
  finish(1)
}
// Bun writes module-path comments relative to the outdir, so a build from a worktree emits
// `// ../../node_modules/...` while a build from the repo root emits `// node_modules/...`.
// Bun also resolves a symlinked node_modules to its real path, so in a scratch checkout whose
// node_modules links outside the root the comment becomes `// ../../../<real>/.../node_modules/...`
// (ordinary directory names before node_modules, not just `..`/`.` segments).
// Normalize every such prefix to outdir-independent `// node_modules/...` so the artifact is
// byte-stable no matter where it is built and how node_modules is provided.
const built = await Bun.file(path.join(outdir, "tui.js")).text()
const normalized = built.replace(/^\/\/ .*?node_modules\//gm, "// node_modules/")
if (check) {
  if (compared === undefined) {
    console.error(`FAIL: ${label(outFile)} is missing; run \`bun run compile\` and commit it`)
    finish(1)
  }
  if (compared !== normalized) {
    console.error(
      `FAIL: ${label(outFile)} is stale — a fresh build of src/tui.tsx differs (on disk ${compared.length} bytes, fresh ${normalized.length} bytes)`,
    )
    console.error("fix: bun run compile, then commit dist/tui.js")
    finish(1)
  }
  console.log(`ok: ${label(outFile)} matches a fresh build`)
  finish(0)
}
// A reader sees either the previous bytes or the new bytes, never a missing or partially written file.
const publish = async (target: string, body: string) => {
  const staged = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.tmp`)
  await Bun.write(staged, body)
  renameSync(staged, target)
}
await publish(artifact, normalized)
console.log(`built ${path.relative(root, artifact)} (${normalized.length} bytes)`)
await publish(
  path.join(root, "dist", "tui.d.ts"),
  'import type { Definition } from "@opencode/plugin/tui/plugin"\ndeclare const plugin: Definition\nexport default plugin\n',
)
finish(0)
