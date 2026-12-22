import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { spawn, spawnSync } from "node:child_process"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

const ROOT = join(import.meta.dir, "..", "..")
const SCRIPT = join(ROOT, "bin", "apply-provider-model-limits.mjs")
const DATA = join(ROOT, "bin", "provider-model-limits.json")
const CLI = join(ROOT, "bin", "goal-loop.mjs")

type LimitsData = {
  providers: Record<string, { models: Record<string, { limit?: { context?: number; output?: number }; source?: string }> }>
}

function run(configDir: string, extraArgs: string[] = [], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [SCRIPT, configDir, ...extraArgs], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  })
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() }
}

// Async spawn for --fetch: the fixture HTTP server lives in this process, so a
// synchronous spawn would block its event loop and deadlock the fetch.
function runAsync(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(args[0]!, args.slice(1), { env: { ...process.env, ...env } })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString() })
    child.on("error", reject)
    child.on("close", (status) => resolve({ status, stdout: stdout.trim(), stderr: stderr.trim() }))
  })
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

  test("data file declares subq savant and snap models with provenance on every entry", () => {
    const data = JSON.parse(readFileSync(DATA, "utf8")) as LimitsData & { $schema_note?: string }
    for (const modelId of ["subq-savant-1.4", "subq-savant-1.5", "subq-savant-latest"]) {
      const model = data.providers.subq?.models[modelId]
      expect(model?.limit).toEqual({ context: 4194304, output: 4194304 })
      expect(typeof model?.source).toBe("string")
      expect((model?.source ?? "").length).toBeGreaterThan(20)
      expect(model?.source ?? "").toMatch(/subq|models\.dev/i)
    }
    for (const modelId of ["subq-snap-1.3", "subq-snap-latest"]) {
      const model = data.providers.subq?.models[modelId]
      expect(model?.limit).toEqual({ context: 393216, output: 393216 })
      expect(model?.source ?? "").toMatch(/393216|384K/)
      expect(model?.source ?? "").toMatch(/decision/i)
    }
    for (const [providerId, provider] of Object.entries(data.providers)) {
      for (const [modelId, model] of Object.entries(provider.models)) {
        expect(typeof model.source, `${providerId}/${modelId} source`).toBe("string")
        expect((model.source ?? "").trim().length, `${providerId}/${modelId} source length`).toBeGreaterThan(20)
      }
    }
    expect(data.$schema_note ?? "").toMatch(/200000/)
    expect(data.$schema_note ?? "").toMatch(/models\.dev/)
    expect(data.$schema_note ?? "").toMatch(/--fetch/)
  })

  test("apply replaces the OpenCode default on provider and providers shapes in json and jsonc idempotently", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-limits-default-"))
    try {
      writeFileSync(join(dir, "opencode.json"), JSON.stringify({
        provider: {
          subq: {
            models: { "subq-savant-1.5": { name: "Savant 1.5", limit: { context: 200000, output: 32000 } } },
          },
          other: {
            models: { "subq-savant-1.5": { limit: { context: 200000, output: 32000 } } },
          },
        },
        providers: {
          subq: {
            models: { "subq-snap-1.3": { disabled: false } },
          },
        },
      }, null, 2) + "\n")
      writeFileSync(join(dir, "opencode.jsonc"), `{
  "provider": {
    "other": { "models": { "subq-savant-1.5": { "limit": { "context": 200000, "output": 32000 } } } },
    "subq": { "models": { "subq-savant-1.5": { "name": "Savant 1.5", "limit": { "context": 200000, "output": 32000 } } } }
  },
  "providers": {
    "subq": { "models": { "subq-snap-1.3": { "disabled": false } } }
  }
}
`)

      const first = run(dir)
      expect(first.status, first.stderr).toBe(0)
      const report = JSON.parse(first.stdout) as { replacedDefault?: number; results: Array<{ file: string; changed: boolean }> }
      expect(report.replacedDefault ?? 0).toBeGreaterThanOrEqual(1)

      const json = JSON.parse(readFileSync(join(dir, "opencode.json"), "utf8")) as {
        provider: Record<string, { models: Record<string, { name?: string; disabled?: boolean; limit?: { context: number; output: number } }> }>
        providers: Record<string, { models: Record<string, { disabled?: boolean; limit?: { context: number; output: number } }> }>
      }
      expect(json.provider.subq?.models["subq-savant-1.5"]?.limit).toEqual({ context: 4194304, output: 4194304 })
      expect(json.provider.other?.models["subq-savant-1.5"]?.limit).toEqual({ context: 200000, output: 32000 })
      expect(json.providers.subq?.models["subq-snap-1.3"]).toEqual({
        disabled: false,
        limit: { context: 393216, output: 393216 },
      })

      const jsonc = readFileSync(join(dir, "opencode.jsonc"), "utf8")
      expect(jsonc).toContain('"subq": { "models": { "subq-savant-1.5": { "name": "Savant 1.5", "limit": { "context": 4194304, "output": 4194304 } } } }')
      expect(jsonc).toContain('"subq-snap-1.3": { "limit": { "context": 393216, "output": 393216 }, "disabled": false }')
      // The colliding model under "other" (first occurrence in the file) is untouched.
      expect(jsonc).toContain('"other": { "models": { "subq-savant-1.5": { "limit": { "context": 200000, "output": 32000 } } } }')
      expect(jsonc).toContain('"disabled": false')

      const second = run(dir)
      expect(second.status, second.stderr).toBe(0)
      const secondReport = JSON.parse(second.stdout) as { results: Array<{ changed: boolean }>; replacedDefault?: number }
      expect(secondReport.results.every((entry) => entry.changed === false)).toBe(true)
      expect(secondReport.replacedDefault ?? 0).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("--fetch records unknown models from models.dev and the provider /models endpoint, leaving the rest unresolved", async () => {
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json")
      if (req.url === "/api.json") {
        res.end(JSON.stringify({ acme: { models: { "acme-2": { limit: { context: 524288, output: 32768 } } } } }))
      } else if (req.url === "/v1/models") {
        res.end(JSON.stringify({ data: [{ id: "acme-1", context_length: 1000000, max_output_tokens: 64000 }] }))
      } else {
        res.statusCode = 404
        res.end(JSON.stringify({ error: "not found" }))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-limits-fetch-"))
    try {
      const dataPath = join(dir, "provider-model-limits.json")
      writeFileSync(dataPath, JSON.stringify({ $schema_note: "test copy", providers: {} }, null, 2) + "\n")
      const configDir = join(dir, "config")
      mkdirSync(configDir, { recursive: true })
      writeFileSync(join(configDir, "opencode.json"), JSON.stringify({
        provider: {
          acme: {
            options: { baseURL: `http://127.0.0.1:${port}/v1` },
            models: {
              "acme-1": { name: "Acme 1" },
              "acme-2": { name: "Acme 2" },
              "acme-3": { name: "Acme 3" },
            },
          },
        },
      }, null, 2) + "\n")

      const result = await runAsync([process.execPath, SCRIPT, configDir, "--fetch"], {
        GOAL_LOOP_LIMITS_DATA: dataPath,
        GOAL_LOOP_MODELS_DEV_URL: `http://127.0.0.1:${port}/api.json`,
      })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).not.toContain("\n")
      const report = JSON.parse(result.stdout) as { fetched?: string[]; unresolved?: string[] }
      expect(report.fetched).toContain("acme/acme-1")
      expect(report.fetched).toContain("acme/acme-2")
      expect(report.unresolved).toContain("acme/acme-3")

      const data = JSON.parse(readFileSync(dataPath, "utf8")) as LimitsData
      expect(data.providers.acme?.models["acme-1"]?.limit).toEqual({ context: 1000000, output: 64000 })
      expect(data.providers.acme?.models["acme-1"]?.source ?? "").toMatch(/provider.*\/models|Fetched/i)
      expect(data.providers.acme?.models["acme-2"]?.limit).toEqual({ context: 524288, output: 32768 })
      expect(data.providers.acme?.models["acme-2"]?.source ?? "").toMatch(/models\.dev/i)
      expect(data.providers.acme?.models["acme-3"]).toBeUndefined()

      const json = JSON.parse(readFileSync(join(configDir, "opencode.json"), "utf8")) as {
        provider: { acme: { models: Record<string, { limit?: { context: number; output: number } }> } }
      }
      expect(json.provider.acme.models["acme-1"]?.limit).toEqual({ context: 1000000, output: 64000 })
      expect(json.provider.acme.models["acme-2"]?.limit).toEqual({ context: 524288, output: 32768 })
      expect(json.provider.acme.models["acme-3"]?.limit).toBeUndefined()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("goal-loop install --global applies known model limits in the same run", () => {
    const xdg = mkdtempSync(join(tmpdir(), "goal-loop-install-limits-"))
    try {
      const configDir = join(xdg, "opencode")
      mkdirSync(configDir, { recursive: true })
      writeFileSync(join(configDir, "opencode.jsonc"), `{
  "providers": {
    "subq": { "models": { "subq-savant-1.5": { "disabled": false } } }
  }
}
`)
      const result = spawnSync(process.execPath, [CLI, "install", "--global"], {
        encoding: "utf8",
        env: { ...process.env, XDG_CONFIG_HOME: xdg },
      })
      expect(result.status, result.stderr).toBe(0)
      const text = readFileSync(join(configDir, "opencode.jsonc"), "utf8")
      expect(text).toContain("github:paumkim/goal-loop")
      expect(text).toContain('"limit": { "context": 4194304, "output": 4194304 }')
      expect(text).toContain('"disabled": false')
      expect(result.stdout).toContain("model limits")
    } finally {
      rmSync(xdg, { recursive: true, force: true })
    }
  })
})
