import type { StoragePort } from "./ports.ts"

export type ResearchMode = "research" | "research-first"

export interface ResearchModeStore {
  isActive(sessionID: string): Promise<boolean>
  mode(sessionID: string): Promise<ResearchMode | undefined>
  generation(sessionID: string): number
  activate(sessionID: string, mode?: ResearchMode): Promise<void>
  deactivate(sessionID: string): Promise<void>
}

type ResearchModeMutation = ResearchMode | null

interface ResearchModeMutationState {
  sequence: number
  mode: ResearchModeMutation
  pending: number
  latestPending: boolean
}

const RESEARCH_MODE_PREFIX = "goal/research-mode/v1/"
const RESEARCH_MODE_MUTATIONS_KEY = Symbol.for("goal-loop.research-mode-mutations")
const researchModeMutations = ((globalThis as Record<symbol, WeakMap<StoragePort, Map<string, ResearchModeMutationState>> | undefined>)[RESEARCH_MODE_MUTATIONS_KEY] ??= new WeakMap())
const RESEARCH_MODE_GENERATIONS_KEY = Symbol.for("goal-loop.research-mode-generations")
const researchModeGenerations = ((globalThis as Record<symbol, WeakMap<StoragePort, Map<string, number>> | undefined>)[RESEARCH_MODE_GENERATIONS_KEY] ??= new WeakMap())

const mutationMapFor = (storage: StoragePort): Map<string, ResearchModeMutationState> => {
  const existing = researchModeMutations.get(storage)
  if (existing !== undefined) return existing
  const mutations = new Map<string, ResearchModeMutationState>()
  researchModeMutations.set(storage, mutations)
  return mutations
}

const generationMapFor = (storage: StoragePort): Map<string, number> => {
  const existing = researchModeGenerations.get(storage)
  if (existing !== undefined) return existing
  const generations = new Map<string, number>()
  researchModeGenerations.set(storage, generations)
  return generations
}

const writeResearchMode = async (storage: StoragePort, key: string, mode: ResearchModeMutation, onWritten: () => void): Promise<void> => {
  if (mode === null) await storage.remove(key)
  else await storage.set(key, mode)
  onWritten()
}

/** Reapply the latest intent when an older storage call finishes after a newer mutation. */
const repairResearchMode = async (storage: StoragePort, key: string, state: ResearchModeMutationState, onWritten: () => void): Promise<void> => {
  for (;;) {
    const sequence = state.sequence
    await writeResearchMode(storage, key, state.mode, onWritten)
    if (state.sequence === sequence) return
  }
}

/** Keep research-only mode durable when host storage is available, or local to this store for probes. */
export function createResearchModeStore(storage?: StoragePort): ResearchModeStore {
  const memory = new Map<string, unknown>()
  const generations = storage === undefined ? new Map<string, number>() : generationMapFor(storage)
  const durable = storage === undefined ? undefined : { storage, mutations: mutationMapFor(storage) }
  const keyFor = (sessionID: string): string => `${RESEARCH_MODE_PREFIX}${sessionID}`
  const bumpGeneration = (key: string): void => {
    generations.set(key, (generations.get(key) ?? 0) + 1)
  }
  const readMode = async (sessionID: string): Promise<ResearchMode | undefined> => {
    const key = keyFor(sessionID)
    for (;;) {
      const state = durable?.mutations.get(key)
      if (state?.pending) {
        // The latest intent keeps reads fail-closed without letting an older hung call block a completed retry.
        if (state.latestPending) throw new Error("research mode mutation is in flight")
        return state.mode ?? undefined
      }
      const generation = generations.get(key) ?? 0
      const storedValue = durable === undefined ? memory.get(key) : await durable.storage.get(key)
      // A mutation may settle while the storage read is pending; retry instead of returning its stale snapshot.
      if (durable !== undefined && (durable.mutations.get(key) !== state || (generations.get(key) ?? 0) !== generation)) continue
      if (storedValue === undefined) return undefined
      // Older markers and malformed values stay read-only, but never opt into backlog writes.
      return storedValue === "research-first" ? "research-first" : "research"
    }
  }
  const mutate = async (key: string, mode: ResearchModeMutation): Promise<void> => {
    if (durable === undefined) return
    const { storage, mutations } = durable
    const state: ResearchModeMutationState = mutations.get(key) ?? { sequence: 0, mode: null, pending: 0, latestPending: false }
    mutations.set(key, state)
    const sequence = ++state.sequence
    state.mode = mode
    state.pending += 1
    state.latestPending = true
    let failure: unknown
    let failed = false
    try {
      try {
        await writeResearchMode(storage, key, mode, () => bumpGeneration(key))
      } catch (error) {
        failure = error
        failed = true
      }
      if (state.sequence !== sequence) {
        try {
          await repairResearchMode(storage, key, state, () => bumpGeneration(key))
        } catch (error) {
          failure = failed ? new AggregateError([failure, error], "research mode mutation and repair failed") : error
          failed = true
        }
      }
    } finally {
      if (sequence === state.sequence && !failed) state.latestPending = false
      state.pending -= 1
      if (state.pending === 0 && mutations.get(key) === state) mutations.delete(key)
    }
    if (failed) throw failure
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
      if (durable === undefined) {
        memory.set(key, mode)
        bumpGeneration(key)
        return
      }
      await mutate(key, mode)
    },
    async deactivate(sessionID: string): Promise<void> {
      const key = keyFor(sessionID)
      if (durable === undefined) {
        memory.delete(key)
        bumpGeneration(key)
        return
      }
      await mutate(key, null)
    },
  }
}
