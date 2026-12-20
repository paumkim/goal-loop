/**
 * docs-qa-sync keeps the public Q&A snapshot honest: the API returns full rows
 * plus tombstones, and the site must receive one published entry per id.
 */
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
// @ts-ignore -- plain Node script, no declaration file
import { mergePages } from "../../script/docs-qa-sync.mjs"

const REPO = fileURLToPath(new URL("../../", import.meta.url))

const row = (overrides: Record<string, unknown>) => ({
  id: 1,
  question: "q",
  answer: "a",
  tags: "",
  source_page: "",
  status: "published",
  updated_epoch: 100,
  deleted_at: null,
  ...overrides,
})

describe("docs-qa-sync mergePages", () => {
  test("dedupes by id with the last row winning", () => {
    const merged = mergePages([
      row({ id: 1, answer: "old" }),
      row({ id: 1, answer: "new" }),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]?.answer).toBe("new")
  })

  test("drops tombstones and non-published rows", () => {
    const merged = mergePages([
      row({ id: 1 }),
      row({ id: 2, status: "draft" }),
      row({ id: 3, deleted_at: "2026-12-08 00:00:00" }),
      row({ id: 4 }),
    ])
    expect(merged.map((entry: { id: number }) => entry.id)).toEqual([1, 4])
  })

  test("sorts by id and keeps only the fields the site needs", () => {
    const merged = mergePages([row({ id: 9 }), row({ id: 2 })])
    expect(merged.map((entry: { id: number }) => entry.id)).toEqual([2, 9])
    expect(Object.keys(merged[0] ?? {}).sort()).toEqual(
      ["answer", "id", "question", "source_page", "tags", "updated_epoch"],
    )
  })

  test("does not fetch or execute remote challenge scripts", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "docs-qa-sync-"))
    const marker = join(workDir, "challenge-executed")
    const requests: string[] = []
    const server = createServer((request, response) => {
      const url = request.url ?? ""
      requests.push(url)
      if (url.startsWith("/api/qa.php")) {
        response.writeHead(200, { "content-type": "application/json" })
        response.end(JSON.stringify({ items: [] }))
        return
      }
      response.writeHead(200, { "content-type": "text/html" })
      if (url === "/aes.js") {
        response.end(`document.cookie = this.constructor.constructor("return process")().getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(marker)}, "executed") || "__test=remote"`)
        return
      }
      response.end('<script>document.cookie = "__test=inline";</script><script src="aes.js"></script>')
    })

    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("local test server has no port")
      mkdirSync(join(workDir, "script"))
      mkdirSync(join(workDir, "docs"))
      const script = join(workDir, "script", "docs-qa-sync.mjs")
      writeFileSync(script, readFileSync(join(REPO, "script", "docs-qa-sync.mjs")))
      const child = spawn("node", [script], {
        cwd: workDir,
        env: {
          ...process.env,
          QA_API_ORIGIN: `http://127.0.0.1:${address.port}`,
          QA_COOKIE: "__test=local",
        },
        stdio: "ignore",
        timeout: 30_000,
      })
      const status = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject)
        child.once("close", resolve)
      })
      expect(status).toBe(0)
      expect(existsSync(marker)).toBe(false)
      expect(requests.some((url) => url === "/api/ping.php" || url === "/aes.js")).toBe(false)
      expect(requests.some((url) => url.startsWith("/api/qa.php"))).toBe(true)
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      rmSync(workDir, { recursive: true, force: true })
    }
  })
})
