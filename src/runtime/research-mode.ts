import type { StoragePort } from "./ports.ts"
import { enqueueSerialized } from "../core/foundation/serial-queue.ts"

export type ResearchMode = "research" | "research-first"

export interface ResearchModeStore {
  isActive(sessionID: string): Promise<boolean>
  mode(sessionID: string): Promise<ResearchMode | undefined>
  generation(sessionID: string): number
  activate(sessionID: string, mode?: ResearchMode): Promise<void>
  deactivate(sessionID: string): Promise<void>
}

const RESEARCH_MODE_PREFIX = "goal/research-mode/v1/"
// A timed-out deactivate can still be pending; chain durable mutations so it cannot erase a newer activation.
const RESEARCH_MODE_CHAINS_KEY = Symbol.for("goal-loop.research-mode-chains")
const researchModeChains = ((globalThis as Record<symbol, Map<string, Promise<unknown>> | undefined>)[RESEARCH_MODE_CHAINS_KEY] ??= new Map())

/** Keep research-only mode durable when host storage is available, or local to this store for probes. */
export function createResearchModeStore(storage?: StoragePort): ResearchModeStore {
  const memory = new Map<string, unknown>()
  const generations = new Map<string, number>()
  const keyFor = (sessionID: string): string => `${RESEARCH_MODE_PREFIX}${sessionID}`
  const bumpGeneration = (key: string): void => {
    generations.set(key, (generations.get(key) ?? 0) + 1)
  }
  const readMode = async (sessionID: string): Promise<ResearchMode | undefined> => {
    const storedValue = storage === undefined ? memory.get(keyFor(sessionID)) : await storage.get(keyFor(sessionID))
    if (storedValue === undefined) return undefined
    // Older markers and malformed values stay read-only, but never opt into backlog writes.
    return storedValue === "research-first" ? "research-first" : "research"
  }

  return {
    async isActive(sessionID: string): Promise<boolean> {
      return (await readMode(sessionID)) !== undefined
    },
    mode: readMode,
    generation(sessionID: string): number {
      return generations.get(keyFor(sessionID)) ?? 0
    },
    async activate(sessionID: string, mode: ResearchMode = "research"): Promise<void> {
      const key = keyFor(sessionID)
      if (storage === undefined) {
        memory.set(key, mode)
        bumpGeneration(key)
        return
      }
      await enqueueSerialized(researchModeChains, key, async () => {
        await storage.set(key, mode)
        bumpGeneration(key)
      })
    },
    async deactivate(sessionID: string): Promise<void> {
      const key = keyFor(sessionID)
      if (storage === undefined) {
        memory.delete(key)
        bumpGeneration(key)
        return
      }
      await enqueueSerialized(researchModeChains, key, async () => {
        await storage.remove(key)
        bumpGeneration(key)
      })
    },
  }
}
