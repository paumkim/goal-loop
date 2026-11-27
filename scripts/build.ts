/**
 * Precompiles the TUI entry to dist/tui.js.
 *
 * OpenCode compiles plugin JSX with OpenTUI's Solid transform, but that transform skips every file under
 * node_modules, so an installed package must ship already-compiled Solid output. Host-provided modules stay
 * external: OpenCode rewrites them to its own runtime instances at load time.
 *
 *   bun scripts/build.ts                     # write dist/tui.js
 *   bun scripts/build.ts --check             # fail when the committed artifact is stale; never repairs it
 *   bun scripts/build.ts --check --target X  # compare against X instead (tests)
 *
 * `--check` exists because `bun run check` used to rebuild the artifact without ever comparing it to the
 * committed copy: a stale dist/tui.js (committed TUI behind src/tui.tsx) passed every gate and shipped. The
 * check builds into a temporary directory and compares that output to the committed artifact without ever
 * writing to dist, so a failed check leaves the tree exactly as it was and `bun run compile` stays the only
 * repair. This holds even when the artifact is missing.
 */
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"
import { mkdtempSync, rmSync } from "node:fs"
import path from "node:path"
const root = path.resolve(import.meta.dir, "..")
const args = process.argv.slice(2)
const check = args.includes("--check")
const targetArg = args.indexOf("--target")
const artifact = path.join(root, "dist", "tui.js")
// The comparison target: the artifact itself unless a test points somewhere else.
const outFile = targetArg >= 0 ? path.resolve(args[targetArg + 1] ?? artifact) : artifact
// Captured before the build: a comparison against what the build just wrote proves nothing.
const compared = check ? await Bun.file(outFile).text().catch(() => undefined) : undefined
// A check builds off to the side: dist is never a write target, so there is nothing to restore when the
// artifact is absent or the comparison fails. The temp dir lives under dist so Bun's module-path comments
// stay relative to the checkout and normalize identically to a normal compile.
const checkDir = check ? mkdtempSync(path.join(root, "dist", ".check-")) : undefined
const outdir = checkDir ?? path.join(root, "dist")
const finish: (code: number) => never = (code) => {
  if (checkDir) rmSync(checkDir, { recursive: true, force: true })
  process.exit(code)
}
/** A path fit for a message: repo-relative inside the checkout, absolute outside it (tests point at temp files). */
const label = (file: string): string => {
  const relative = path.relative(root, file)
  return relative.startsWith("..") ? file : relative
}
const result = await Bun.build({
  entrypoints: [path.join(root, "src", "tui.tsx")],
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
// Normalize to outdir-independent paths so the artifact is byte-stable no matter where it is built.
const built = await Bun.file(path.join(outdir, "tui.js")).text()
const normalized = built.replace(/^\/\/ (?:[.\/]*\/)*node_modules\//gm, "// node_modules/")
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
await Bun.write(artifact, normalized)
for (const output of result.outputs) console.log(`built ${path.relative(root, output.path)} (${output.size} bytes)`)
await Bun.write(
  path.join(root, "dist", "tui.d.ts"),
  'import type { Definition } from "@opencode/plugin/tui/plugin"\ndeclare const plugin: Definition\nexport default plugin\n',
)
