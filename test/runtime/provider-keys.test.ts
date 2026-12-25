import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createProviderKeyStore,
  defaultProviderKeysDir,
  providerKeyID,
} from "../../src/runtime/provider-keys.ts"

const rootDirs: string[] = []
const makeRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "goal-loop-provider-keys-"))
  rootDirs.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of rootDirs) rmSync(dir, { recursive: true, force: true })
})

const SECRET = "provider-test-key"

describe("encrypted provider key store", () => {
  test("stores, lists and resolves a key for its session only", async () => {
    const store = createProviderKeyStore({ rootDir: makeRoot(), now: () => 1000 })
    const summary = await store.put({
      sessionID: "ses_1",
      provider: "Test Provider",
      apiKey: SECRET,
      baseURL: "https://api.example.test/v1",
    })
    expect(summary).toEqual({ provider: "Test Provider", baseURL: "https://api.example.test/v1", updatedAt: 1000 })
    expect(await store.list("ses_1")).toEqual([summary])
    expect(await store.get("ses_1", "  test   provider ")).toEqual({
      provider: "Test Provider",
      apiKey: SECRET,
      baseURL: "https://api.example.test/v1",
      updatedAt: 1000,
    })
    expect(await store.list("ses_other")).toEqual([])
    expect(await store.get("ses_other", "Test Provider")).toBeUndefined()
  })

  test("writes only ciphertext and private file permissions", async () => {
    const root = makeRoot()
    const store = createProviderKeyStore({ rootDir: root })
    await store.put({ sessionID: "ses_1", provider: "Empero", apiKey: SECRET })
    const masterPath = join(root, "master.key")
    const entriesDir = join(root, "entries")
    const entryFiles = readdirSync(entriesDir)
    expect(entryFiles).toHaveLength(1)
    const entryPath = join(entriesDir, entryFiles[0]!)
    expect(readFileSync(masterPath, "utf8")).not.toContain(SECRET)
    expect(readFileSync(entryPath, "utf8")).not.toContain(SECRET)
    expect(statSync(masterPath).mode & 0o777).toBe(0o600)
    expect(statSync(entryPath).mode & 0o777).toBe(0o600)
    expect(statSync(entriesDir).mode & 0o777).toBe(0o700)
    expect((statSync(root).mode & 0o777) & 0o077).toBe(0)
  })

  test("persists across store instances and keeps the base URL on update", async () => {
    const root = makeRoot()
    const first = createProviderKeyStore({ rootDir: root, now: () => 1000 })
    await first.put({ sessionID: "ses_1", provider: "Empero", apiKey: SECRET, baseURL: "https://api.example.test/v1" })
    const second = createProviderKeyStore({ rootDir: root, now: () => 2000 })
    expect((await second.get("ses_1", "empero"))?.apiKey).toBe(SECRET)
    const updated = await second.put({ sessionID: "ses_1", provider: "EMPERO", apiKey: "new-test-key" })
    expect(updated.provider).toBe("EMPERO")
    expect(updated.baseURL).toBe("https://api.example.test/v1")
    expect(updated.updatedAt).toBe(2000)
    expect((await second.get("ses_1", "empero"))?.apiKey).toBe("new-test-key")
  })

  test("removes one provider or every provider of a session", async () => {
    const store = createProviderKeyStore({ rootDir: makeRoot() })
    await store.put({ sessionID: "ses_1", provider: "one", apiKey: "key-one" })
    await store.put({ sessionID: "ses_1", provider: "two", apiKey: "key-two" })
    await store.put({ sessionID: "ses_2", provider: "other", apiKey: "key-other" })
    expect(await store.remove("ses_1", "one")).toBe(true)
    expect(await store.remove("ses_1", "one")).toBe(false)
    expect((await store.list("ses_1")).map((entry) => entry.provider)).toEqual(["two"])
    expect(await store.removeSession("ses_1")).toBe(1)
    expect(await store.list("ses_1")).toEqual([])
    expect((await store.list("ses_2")).map((entry) => entry.provider)).toEqual(["other"])
  })

  test("uses the GOAL_LOOP_API_KEYS_DIR override and the XDG config default", () => {
    expect(defaultProviderKeysDir({ GOAL_LOOP_API_KEYS_DIR: "/tmp/custom-keys" })).toBe("/tmp/custom-keys")
    expect(defaultProviderKeysDir({ XDG_CONFIG_HOME: "/tmp/xdg", HOME: "/home/user" })).toBe("/tmp/xdg/goal-loop/provider-keys")
    expect(defaultProviderKeysDir({ XDG_CONFIG_HOME: "relative", HOME: "/home/user" })).toBe("/home/user/.config/goal-loop/provider-keys")
    expect(providerKeyID("  Test   Provider ")).toBe("test provider")
  })
})
