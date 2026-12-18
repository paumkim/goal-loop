import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"

const ROOT = join(import.meta.dir, "..", "..")
const SCRIPT = join(ROOT, "bin", "apply-provider-model-limits.mjs")
const DATA = join(ROOT, "bin", "provider-model-limits.json")

function run(configDir: string) {
  const result = spawnSync(process.execPath, [SCRIPT, configDir], { encoding: "utf8" })
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() }
}

describe("provider model limits", () => {
  test("data file declares freepi deepseek-v4.1-flash with context limit and source", () => {
    const data = JSON.parse(readFileSync(DATA, "utf8")) as { providers: Record<string, { models: Record<string, { limit?: { context?: number; output?: number }; source?: string }> }> }
    const model = data.providers.freepi?.models["deepseek-v4.1-flash"]
    expect(model?.limit?.context).toBe(500000)
    expect(model?.limit?.output).toBe(65536)
    expect(typeof model?.source).toBe("string")
    expect((model?.source ?? "").length).toBeGreaterThan(20)
  })

  test("applies missing limit to opencode.json and opencode.jsonc and is idempotent", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-limits-"))
    try {
      writeFileSync(join(dir, "opencode.json"), JSON.stringify({
        provider: {
          freepi: {
            options: { baseURL: "https://inference.freepi.ai/v1" },
            models: { "deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash" } },
          },
        },
      }, null, 2) + "\n")
      writeFileSync(join(dir, "opencode.jsonc"), `{
  "provider": {
    "freepi": {
      "models": {
        "deepseek-v4.1-flash": {
          "name": "DeepSeek V4.1 Flash"
        }
      }
    }
  }
}
`)

      const first = run(dir)
      expect(first.status).toBe(0)
      const firstReport = JSON.parse(first.stdout) as { results: Array<{ file: string; changed: boolean; skipped: boolean }> }
      expect(firstReport.results).toEqual([
        { file: "opencode.json", changed: true, skipped: false },
        { file: "opencode.jsonc", changed: true, skipped: false },
      ])

      const json = JSON.parse(readFileSync(join(dir, "opencode.json"), "utf8")) as { provider: { freepi: { options: { baseURL: string }; models: Record<string, { name: string; limit: { context: number; output: number } }> } } }
      expect(json.provider.freepi.options.baseURL).toBe("https://inference.freepi.ai/v1")
      expect(json.provider.freepi.models["deepseek-v4.1-flash"]).toEqual({
        name: "DeepSeek V4.1 Flash",
        limit: { context: 500000, output: 65536 },
      })

      const jsonc = readFileSync(join(dir, "opencode.jsonc"), "utf8")
      expect(jsonc).toContain('"name": "DeepSeek V4.1 Flash",')
      expect(jsonc).toContain('"limit": { "context": 500000, "output": 65536 }')

      const second = run(dir)
      expect(second.status).toBe(0)
      const secondReport = JSON.parse(second.stdout) as { results: Array<{ changed: boolean }> }
      expect(secondReport.results.every((entry) => entry.changed === false)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
