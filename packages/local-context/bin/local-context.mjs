#!/usr/bin/env bun
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import path from "node:path"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const cli = path.join(root, "src", "cli.ts")
const spawnResult = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { stdio: "inherit" })
if (spawnResult.error) {
  console.error(`local-context: could not start ${cli}: ${spawnResult.error.message}`)
  process.exit(1)
}
process.exit(spawnResult.status ?? 1)
