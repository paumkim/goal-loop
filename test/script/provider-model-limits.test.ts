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
  providers: Record<string, { models: Record<string, { limit?: { context?: number; output?: number }; source?: string; deprecated?: boolean; shutdown?: string; replacement?: string }> }>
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
      expect(jsonc).toContain('"subq-savant-1.5": { "name": "Savant 1.5", "limit": { "context": 4194304, "output": 4194304 } }')
      expect(jsonc).toContain('"subq-snap-1.3": { "limit": { "context": 393216, "output": 393216 }, "disabled": false }')
      // Deprecated subq models are inserted disabled into both subq blocks.
      expect(jsonc).toContain('"subq-snap-1.2": { "disabled": true }')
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

  test("data file declares the five deprecated subq models as lifecycle records with no limit", () => {
    const data = JSON.parse(readFileSync(DATA, "utf8")) as LimitsData & { $schema_note?: string }
    const expected: Record<string, { shutdown: string; replacement: string; stillReturned?: boolean }> = {
      "subq-snap-1.2": { shutdown: "2026-12-07", replacement: "subq-snap-1.3", stillReturned: true },
      "subq-preview": { shutdown: "2026-11-25", replacement: "subq-savant-1.4" },
      "subq-1p2-medium": { shutdown: "2026-11-25", replacement: "subq-savant-1.4" },
      "subq-snap-1.1": { shutdown: "2026-11-11", replacement: "subq-snap-1.3", stillReturned: true },
      "subq-snap-preview": { shutdown: "2026-11-11", replacement: "subq-snap-1.3", stillReturned: true },
    }
    for (const [modelId, want] of Object.entries(expected)) {
      const model = data.providers.subq?.models[modelId]
      expect(model?.deprecated, `${modelId} deprecated`).toBe(true)
      expect(model?.shutdown, `${modelId} shutdown`).toBe(want.shutdown)
      expect(model?.replacement, `${modelId} replacement`).toBe(want.replacement)
      expect(model?.limit, `${modelId} has no limit`).toBeUndefined()
      expect("limit" in (model ?? {}), `${modelId} limit key absent`).toBe(false)
      expect(typeof model?.source, `${modelId} source`).toBe("string")
      expect((model?.source ?? "").length, `${modelId} source length`).toBeGreaterThan(20)
      expect(model?.source ?? "", `${modelId} source cites SubQ docs`).toMatch(/SubQ docs models\.md/)
      expect(model?.source ?? "", `${modelId} source cites deprecated table`).toMatch(/Deprecated models/)
      if (want.stillReturned) expect(model?.source ?? "").toMatch(/still returned by api\.subq\.ai\/v1\/models 2026-12-22/)
    }
    // Active savant/snap limits unchanged.
    for (const modelId of ["subq-savant-1.4", "subq-savant-1.5", "subq-savant-latest"]) {
      expect(data.providers.subq?.models[modelId]?.limit).toEqual({ context: 4194304, output: 4194304 })
      expect(data.providers.subq?.models[modelId]?.deprecated).toBeUndefined()
    }
    for (const modelId of ["subq-snap-1.3", "subq-snap-latest"]) {
      expect(data.providers.subq?.models[modelId]?.limit).toEqual({ context: 393216, output: 393216 })
    }
    expect(data.$schema_note ?? "").toMatch(/deprecated/i)
    expect(data.$schema_note ?? "").toMatch(/disabled/)
    expect(data.$schema_note ?? "").toMatch(/no auto-expiry/)
  })

  test("json apply disables declared deprecated models and inserts discovery-only ones, idempotently", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-limits-deprecated-json-"))
    try {
      // subq-snap-1.1 (and the other deprecated ids) are NOT declared here.
      writeFileSync(join(dir, "opencode.json"), JSON.stringify({
        providers: {
          subq: {
            models: {
              "subq-savant-1.5": { name: "Savant 1.5" },
              "subq-snap-1.3": { disabled: false },
            },
          },
        },
      }, null, 2) + "\n")

      const first = run(dir)
      expect(first.status, first.stderr).toBe(0)
      const report = JSON.parse(first.stdout) as { deprecatedDisabled?: number; results: Array<{ changed: boolean; skipped: boolean }> }
      expect(report.deprecatedDisabled ?? 0).toBeGreaterThanOrEqual(3)
      expect(report.results.filter((entry) => !entry.skipped).every((entry) => entry.changed)).toBe(true)

      const json = JSON.parse(readFileSync(join(dir, "opencode.json"), "utf8")) as {
        providers: { subq: { models: Record<string, { name?: string; disabled?: boolean; limit?: { context: number; output: number } }> } }
      }
      const models = json.providers.subq.models
      expect(models["subq-savant-1.5"]?.limit).toEqual({ context: 4194304, output: 4194304 })
      expect(models["subq-snap-1.3"]).toEqual({ disabled: false, limit: { context: 393216, output: 393216 } })
      for (const modelId of ["subq-snap-1.1", "subq-snap-1.2", "subq-snap-preview", "subq-preview", "subq-1p2-medium"]) {
        expect(models[modelId], `${modelId} inserted disabled`).toEqual({ disabled: true })
      }
      const afterFirst = readFileSync(join(dir, "opencode.json"), "utf8")

      const second = run(dir)
      expect(second.status, second.stderr).toBe(0)
      const secondReport = JSON.parse(second.stdout) as { deprecatedDisabled?: number; results: Array<{ changed: boolean }> }
      expect(secondReport.deprecatedDisabled ?? -1).toBe(0)
      expect(secondReport.results.every((entry) => entry.changed === false)).toBe(true)
      expect(readFileSync(join(dir, "opencode.json"), "utf8")).toBe(afterFirst)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("jsonc apply inserts an undeclared deprecated model only in its own provider block and keeps user disabled:true on active models", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-limits-deprecated-jsonc-"))
    try {
      writeFileSync(join(dir, "opencode.jsonc"), `{
  "provider": {
    "other": { "models": { "subq-snap-1.2": { "limit": { "context": 200000, "output": 32000 } } } },
    "subq": { "models": { "subq-savant-1.5": { "disabled": true }, "subq-snap-1.3": { "name": "Snap 1.3" } } }
  }
}
`)
      const first = run(dir)
      expect(first.status, first.stderr).toBe(0)
      const report = JSON.parse(first.stdout) as { deprecatedDisabled?: number; results: Array<{ changed: boolean }> }
      expect(report.deprecatedDisabled ?? 0).toBeGreaterThanOrEqual(1)

      const text = readFileSync(join(dir, "opencode.jsonc"), "utf8")
      // The colliding model under "other" is untouched.
      expect(text).toContain('"other": { "models": { "subq-snap-1.2": { "limit": { "context": 200000, "output": 32000 } } } }')
      // subq-snap-1.2 was undeclared for subq: exactly one inserted disabled entry there.
      expect(text).toContain('"subq-snap-1.2": { "disabled": true }')
      expect(text.split('"subq-snap-1.2"').length - 1).toBe(2)
      // Active savant keeps the user-set disabled:true and still gets its limit.
      expect(text).toContain('"disabled": true')
      expect(text).toContain('"limit": { "context": 4194304, "output": 4194304 }')
      expect(text).toContain('"subq-snap-1.3"')
      expect(text).toContain('"limit": { "context": 393216, "output": 393216 }')

      const second = run(dir)
      expect(second.status, second.stderr).toBe(0)
      const secondReport = JSON.parse(second.stdout) as { deprecatedDisabled?: number; results: Array<{ changed: boolean }> }
      expect(secondReport.deprecatedDisabled ?? -1).toBe(0)
      expect(secondReport.results.every((entry) => entry.changed === false)).toBe(true)
      expect(readFileSync(join(dir, "opencode.jsonc"), "utf8")).toBe(text)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("--fetch records models.dev and provider deprecations with no limit and disables them in config", async () => {
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json")
      if (req.url === "/api.json") {
        res.end(JSON.stringify({
          acme: {
            models: {
              "acme-old": { status: "deprecated", limit: { context: 111111, output: 22222 } },
              "acme-wasactive": { status: "deprecated", limit: { context: 333333, output: 44444 } },
              "acme-new": { limit: { context: 524288, output: 32768 } },
            },
          },
        }))
      } else if (req.url === "/v1/models") {
        res.end(JSON.stringify({ data: [{ id: "acme-prov-old", deprecated: true, context_length: 1000000, max_output_tokens: 64000 }] }))
      } else {
        res.statusCode = 404
        res.end(JSON.stringify({ error: "not found" }))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-limits-fetch-deprecated-"))
    try {
      const dataPath = join(dir, "provider-model-limits.json")
      writeFileSync(dataPath, JSON.stringify({
        $schema_note: "test copy",
        providers: {
          acme: {
            models: {
              "acme-wasactive": { limit: { context: 999999, output: 111111 }, source: "Previous active entry seeded for the conversion test, with provenance." },
            },
          },
        },
      }, null, 2) + "\n")
      const configDir = join(dir, "config")
      mkdirSync(configDir, { recursive: true })
      writeFileSync(join(configDir, "opencode.json"), JSON.stringify({
        provider: {
          acme: {
            options: { baseURL: `http://127.0.0.1:${port}/v1` },
            models: {
              "acme-old": { name: "Acme Old" },
              "acme-wasactive": { name: "Acme Wasactive" },
              "acme-new": { name: "Acme New" },
              "acme-prov-old": { name: "Acme Prov Old" },
            },
          },
        },
      }, null, 2) + "\n")

      const result = await runAsync([process.execPath, SCRIPT, configDir, "--fetch"], {
        GOAL_LOOP_LIMITS_DATA: dataPath,
        GOAL_LOOP_MODELS_DEV_URL: `http://127.0.0.1:${port}/api.json`,
      })
      expect(result.status, result.stderr).toBe(0)
      const report = JSON.parse(result.stdout) as { fetched?: string[]; deprecatedDisabled?: number }
      expect(report.fetched).toContain("acme/acme-old")
      expect(report.fetched).toContain("acme/acme-wasactive")
      expect(report.deprecatedDisabled ?? 0).toBeGreaterThanOrEqual(3)

      const data = JSON.parse(readFileSync(dataPath, "utf8")) as LimitsData
      const oldModel = data.providers.acme?.models["acme-old"]
      expect(oldModel?.deprecated).toBe(true)
      expect(oldModel?.limit).toBeUndefined()
      expect(oldModel?.source ?? "").toMatch(/models\.dev/)
      expect(oldModel?.source ?? "").toMatch(/status=deprecated/)
      expect(oldModel?.source ?? "").toMatch(/Fetched \d{4}-\d{2}-\d{2}/)
      const wasActive = data.providers.acme?.models["acme-wasactive"]
      expect(wasActive?.deprecated).toBe(true)
      expect(wasActive?.limit).toBeUndefined()
      expect(wasActive?.source ?? "").toMatch(/convert/i)
      expect(wasActive?.source ?? "").toContain("Previous active entry seeded")
      const provOld = data.providers.acme?.models["acme-prov-old"]
      expect(provOld?.deprecated).toBe(true)
      expect(provOld?.limit).toBeUndefined()
      expect(data.providers.acme?.models["acme-new"]?.limit).toEqual({ context: 524288, output: 32768 })

      const json = JSON.parse(readFileSync(join(configDir, "opencode.json"), "utf8")) as {
        provider: { acme: { models: Record<string, { disabled?: boolean; limit?: { context: number; output: number } }> } }
      }
      expect(json.provider.acme.models["acme-old"]?.disabled).toBe(true)
      expect(json.provider.acme.models["acme-wasactive"]?.disabled).toBe(true)
      expect(json.provider.acme.models["acme-prov-old"]?.disabled).toBe(true)
      expect(json.provider.acme.models["acme-new"]?.limit).toEqual({ context: 524288, output: 32768 })
      expect(json.provider.acme.models["acme-new"]?.disabled).toBeUndefined()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("provider absent from the config file is skipped: no crash and no invented provider block", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-limits-deprecated-absent-"))
    try {
      writeFileSync(join(dir, "opencode.json"), JSON.stringify({
        provider: {
          freepi: { models: { "deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash" } } },
        },
      }, null, 2) + "\n")
      const result = run(dir)
      expect(result.status, result.stderr).toBe(0)
      const json = JSON.parse(readFileSync(join(dir, "opencode.json"), "utf8")) as { provider: Record<string, unknown>; providers?: unknown }
      expect(Object.keys(json.provider)).toEqual(["freepi"])
      expect(json.providers).toBeUndefined()
      expect(JSON.stringify(json)).not.toContain("subq-snap-1.1")
    } finally {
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
