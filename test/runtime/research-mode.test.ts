import { describe, expect, test } from "bun:test"
import type { StoragePort } from "../../src/runtime/ports.ts"
import { createResearchModeStore } from "../../src/runtime/research-mode.ts"

function memoryStorage(): { port: StoragePort; map: Map<string, unknown> } {
  const map = new Map<string, unknown>()
  const port: StoragePort = {
    get: async (key) => map.get(key),
    set: async (key, value) => void map.set(key, value),
    remove: async (key) => void map.delete(key),
    scan: async () => ({ entries: [] }),
  }
  return { port, map }
}

describe("research mode store", () => {
  test("persists one prefixed marker per session and deactivates it", async () => {
    const { port, map } = memoryStorage()
    const store = createResearchModeStore(port)
    const key = "goal/research-mode/v1/ses_a"

    expect(await store.isActive("ses_a")).toBe(false)
    await store.activate("ses_a")
    expect(store.generation("ses_a")).toBe(1)
    expect(map.get(key)).toBe("research")
    expect(await createResearchModeStore(port).isActive("ses_a")).toBe(true)

    // Presence, rather than the stored value's truthiness, is the marker contract.
    map.set(key, false)
    expect(await store.isActive("ses_a")).toBe(true)
    await store.deactivate("ses_a")
    expect(store.generation("ses_a")).toBe(2)
    expect(map.has(key)).toBe(false)
    expect(await store.isActive("ses_a")).toBe(false)

    await store.activate("ses_b")
    expect(await store.isActive("ses_b")).toBe(true)
    expect(await store.isActive("ses_a")).toBe(false)
  })

  test("distinguishes research-first writes from plain read-only research", async () => {
    const { port, map } = memoryStorage()
    const store = createResearchModeStore(port)
    const key = "goal/research-mode/v1/ses_first"

    await store.activate("ses_first", "research-first")
    expect(await store.mode("ses_first")).toBe("research-first")
    expect(map.get(key)).toBe("research-first")

    map.set("goal/research-mode/v1/ses_legacy", true)
    expect(await store.mode("ses_legacy")).toBe("research")
  })

  test("uses an isolated in-memory map when storage is omitted", async () => {
    const first = createResearchModeStore()
    const second = createResearchModeStore()

    await first.activate("ses_a")
    expect(await first.isActive("ses_a")).toBe(true)
    expect(await second.isActive("ses_a")).toBe(false)
    await first.deactivate("ses_a")
    expect(await first.isActive("ses_a")).toBe(false)
  })

  test("propagates storage read, write and remove failures", async () => {
    const port: StoragePort = {
      get: async () => { throw new Error("get failed") },
      set: async () => { throw new Error("set failed") },
      remove: async () => { throw new Error("remove failed") },
      scan: async () => ({ entries: [] }),
    }
    const store = createResearchModeStore(port)

    await expect(store.isActive("ses_a")).rejects.toThrow("get failed")
    await expect(store.activate("ses_a")).rejects.toThrow("set failed")
    await expect(store.deactivate("ses_a")).rejects.toThrow("remove failed")
    expect(store.generation("ses_a")).toBe(0)
  })
})
