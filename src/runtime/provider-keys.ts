/**
 * Encrypted provider API key store, scoped per session and provider.
 *
 * Layout under the root dir (default `$XDG_CONFIG_HOME/goal-loop/provider-keys` or
 * `~/.config/goal-loop/provider-keys`, overridable with GOAL_LOOP_API_KEYS_DIR):
 *   master.key       32-byte master key, hex, mode 0600 (created on first store)
 *   entries/<hash>.json  one AES-256-GCM entry per (session, provider), mode 0600
 *
 * The ciphertext is bound to its session and provider through AAD, and a decrypted key is only
 * returned to the in-process caller. Plaintext is never written, logged or included in an error.
 */
import { createHash, randomBytes } from "node:crypto"
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import {
  API_KEYS_DIR_ENV,
  decryptProviderKey,
  encryptProviderKey,
  generateMasterKey,
  normalizeProviderName,
} from "../core/credentials/index.ts"
import type { ProviderKeySummary, ResolvedProviderKey } from "../core/credentials/index.ts"
import { isRecord } from "../core/foundation/record.ts"

export const MASTER_KEY_FILE = "master.key"
export const ENTRIES_DIR = "entries"
export const MASTER_KEY_HEX = /^[0-9a-fA-F]{64}$/

interface StoredProviderKey {
  readonly version: 1
  readonly sessionID: string
  readonly provider: string
  readonly providerID: string
  readonly baseURL?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly iv: string
  readonly tag: string
  readonly ciphertext: string
}

export interface ProviderKeyStoreOptions {
  readonly rootDir: string
  readonly now?: () => number
}

export interface PutProviderKeyInput {
  readonly sessionID: string
  readonly provider: string
  readonly apiKey: string
  readonly baseURL?: string
}

export interface ProviderKeyStore {
  readonly rootDir: string
  put(input: PutProviderKeyInput): Promise<ProviderKeySummary>
  get(sessionID: string, provider: string): Promise<ResolvedProviderKey | undefined>
  list(sessionID: string): Promise<readonly ProviderKeySummary[]>
  remove(sessionID: string, provider: string): Promise<boolean>
  removeSession(sessionID: string): Promise<number>
}

const fsCode = (error: unknown): string | undefined =>
  isRecord(error) && typeof error.code === "string" ? error.code : undefined

const isAbsent = (error: unknown): boolean => {
  const code = fsCode(error)
  return code === "ENOENT" || code === "ENOTDIR"
}

const isExisting = (error: unknown): boolean => fsCode(error) === "EEXIST"

function homeFromEnv(env: Readonly<Record<string, string | undefined>>): string {
  const fromEnv = env.HOME?.trim()
  return fromEnv ? fromEnv : homedir()
}

/** Root directory for the encrypted key store, following the XDG rule used by run state. */
export function defaultProviderKeysDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homeFromEnv(env),
): string {
  const override = env[API_KEYS_DIR_ENV]?.trim()
  if (override) return resolve(override)
  const xdg = env.XDG_CONFIG_HOME?.trim()
  const configHome = xdg && isAbsolute(xdg) ? xdg : join(home, ".config")
  return join(configHome, "goal-loop", "provider-keys")
}

/** Provider identity used for lookup, storage filenames and AAD: case-insensitive, trimmed. */
export function providerKeyID(provider: string): string {
  return normalizeProviderName(provider).toLowerCase()
}

function entryFilename(sessionID: string, providerID: string): string {
  // A deterministic hash keeps arbitrary provider names and session IDs out of paths.
  const hash = createHash("sha256").update(`${sessionID}\u0000${providerID}`).digest("hex")
  return `${hash}.json`
}

function parseStoredProviderKey(value: unknown): StoredProviderKey | undefined {
  if (!isRecord(value)) return undefined
  const entry = value as Partial<StoredProviderKey>
  if (entry.version !== 1) return undefined
  if (typeof entry.sessionID !== "string" || entry.sessionID === "") return undefined
  if (typeof entry.provider !== "string" || entry.provider === "") return undefined
  if (typeof entry.providerID !== "string" || entry.providerID === "") return undefined
  if (entry.baseURL !== undefined && typeof entry.baseURL !== "string") return undefined
  if (typeof entry.createdAt !== "number" || !Number.isFinite(entry.createdAt)) return undefined
  if (typeof entry.updatedAt !== "number" || !Number.isFinite(entry.updatedAt)) return undefined
  if (typeof entry.iv !== "string" || typeof entry.tag !== "string" || typeof entry.ciphertext !== "string") return undefined
  return entry as StoredProviderKey
}

async function writePrivateFile(path: string, contents: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
  try {
    await writeFile(tmp, contents, { mode: 0o600 })
    await chmod(tmp, 0o600)
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

function summaryOf(entry: StoredProviderKey): ProviderKeySummary {
  return {
    provider: entry.provider,
    ...(entry.baseURL !== undefined ? { baseURL: entry.baseURL } : {}),
    updatedAt: entry.updatedAt,
  }
}

export function createProviderKeyStore(options: ProviderKeyStoreOptions): ProviderKeyStore {
  const rootDir = resolve(options.rootDir)
  const entriesDir = join(rootDir, ENTRIES_DIR)
  const masterKeyPath = join(rootDir, MASTER_KEY_FILE)
  const now = options.now ?? (() => Date.now())

  const readMasterKey = async (): Promise<Buffer> => {
    const raw = (await readFile(masterKeyPath, "utf8")).trim()
    if (!MASTER_KEY_HEX.test(raw)) throw new Error("provider key master key is invalid")
    return Buffer.from(raw, "hex")
  }

  const loadOrCreateMasterKey = async (): Promise<Buffer> => {
    try {
      return await readMasterKey()
    } catch (error) {
      if (!isAbsent(error)) throw error
    }
    await mkdir(rootDir, { recursive: true, mode: 0o700 })
    const hex = generateMasterKey().toString("hex")
    try {
      await writeFile(masterKeyPath, `${hex}\n`, { flag: "wx", mode: 0o600 })
      await chmod(masterKeyPath, 0o600)
      return Buffer.from(hex, "hex")
    } catch (error) {
      if (isExisting(error)) return readMasterKey()
      throw error
    }
  }

  const readEntryFile = async (path: string): Promise<StoredProviderKey | undefined> => {
    let raw: string
    try {
      raw = await readFile(path, "utf8")
    } catch (error) {
      if (isAbsent(error)) return undefined
      throw new Error("stored provider key entry could not be read")
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error("stored provider key entry has invalid shape")
    }
    const entry = parseStoredProviderKey(parsed)
    if (!entry) throw new Error("stored provider key entry has invalid shape")
    return entry
  }

  const readEntryPath = (sessionID: string, provider: string): Promise<StoredProviderKey | undefined> => {
    const providerID = providerKeyID(provider)
    if (sessionID === "" || providerID === "") return Promise.resolve(undefined)
    return readEntryFile(join(entriesDir, entryFilename(sessionID, providerID)))
  }

  const allEntries = async (): Promise<StoredProviderKey[]> => {
    let names: string[]
    try {
      names = await readdir(entriesDir)
    } catch (error) {
      if (isAbsent(error)) return []
      throw new Error("stored provider key directory could not be read")
    }
    const entries: StoredProviderKey[] = []
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      const entry = await readEntryFile(join(entriesDir, name))
      if (entry) entries.push(entry)
    }
    return entries
  }

  return {
    rootDir,
    async put(input) {
      const sessionID = typeof input.sessionID === "string" ? input.sessionID.trim() : ""
      if (sessionID === "") throw new Error("session id is required to store a provider key")
      const provider = normalizeProviderName(typeof input.provider === "string" ? input.provider : "")
      if (provider === "") throw new Error("provider name is required to store a provider key")
      if (typeof input.apiKey !== "string" || input.apiKey === "") throw new Error("API key is required to store a provider key")
      const providerID = providerKeyID(provider)
      const path = join(entriesDir, entryFilename(sessionID, providerID))
      let existing: StoredProviderKey | undefined
      try {
        existing = await readEntryFile(path)
      } catch {
        // A corrupt previous entry is replaced by the new valid one.
        existing = undefined
      }
      const masterKey = await loadOrCreateMasterKey()
      const encrypted = encryptProviderKey({ plaintext: input.apiKey, masterKey, sessionID, providerID })
      const timestamp = now()
      const baseURL = input.baseURL ?? existing?.baseURL
      const record: StoredProviderKey = {
        version: 1,
        sessionID,
        provider,
        providerID,
        ...(baseURL !== undefined ? { baseURL } : {}),
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
        ...encrypted,
      }
      await mkdir(entriesDir, { recursive: true, mode: 0o700 })
      await writePrivateFile(path, JSON.stringify(record))
      return summaryOf(record)
    },
    async get(sessionID, provider) {
      const entry = await readEntryPath(sessionID, provider)
      if (!entry) return undefined
      let masterKey: Buffer
      try {
        masterKey = await readMasterKey()
      } catch (error) {
        if (isAbsent(error)) throw new Error("provider key master key is missing; register the key again")
        throw error
      }
      const apiKey = decryptProviderKey({
        masterKey,
        sessionID: entry.sessionID,
        providerID: entry.providerID,
        iv: entry.iv,
        tag: entry.tag,
        ciphertext: entry.ciphertext,
      })
      return {
        provider: entry.provider,
        apiKey,
        ...(entry.baseURL !== undefined ? { baseURL: entry.baseURL } : {}),
        updatedAt: entry.updatedAt,
      }
    },
    async list(sessionID) {
      const entries = await allEntries()
      return entries
        .filter((entry) => entry.sessionID === sessionID)
        .map(summaryOf)
        .sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0))
    },
    async remove(sessionID, provider) {
      const providerID = providerKeyID(provider)
      if (sessionID === "" || providerID === "") return false
      const path = join(entriesDir, entryFilename(sessionID, providerID))
      try {
        await rm(path)
        return true
      } catch (error) {
        if (isAbsent(error)) return false
        throw error
      }
    },
    async removeSession(sessionID) {
      if (sessionID === "") return 0
      const entries = await allEntries()
      const owned = entries.filter((entry) => entry.sessionID === sessionID)
      for (const entry of owned) {
        await rm(join(entriesDir, entryFilename(entry.sessionID, entry.providerID)), { force: true })
      }
      return owned.length
    },
  }
}
