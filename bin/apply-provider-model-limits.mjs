#!/usr/bin/env node
/**
 * Apply known provider model metadata from provider-model-limits.json.
 * Source of truth: bin/provider-model-limits.json (provenance per entry).
 * goal-loop data is the authority: known models never keep OpenCode's
 * 200000/32000 fallback. Deprecated entries are lifecycle records (no
 * limit): the applier writes "disabled": true for them, inserting
 * discovery-only models into an existing provider models block, so they
 * vanish from OpenCode's model lists. Updates opencode.json /
 * opencode.jsonc in the target config dir, handling both the singular
 * "provider" shape and the plural "providers" shape.
 *
 * Usage:
 *   node bin/apply-provider-model-limits.mjs [config-dir] [--fetch]
 *   # default config-dir: $XDG_CONFIG_HOME/opencode or ~/.config/opencode
 *   # --fetch (any position): resolve declared models missing from the data
 *   #   file from models.dev, then the provider /models endpoint, record
 *   #   them back into the data file, then apply. The default run is
 *   #   offline and makes no network requests.
 *
 * Env:
 *   GOAL_LOOP_LIMITS_DATA      data file path (default: sibling
 *                              provider-model-limits.json next to this script)
 *   GOAL_LOOP_MODELS_DEV_URL   models.dev api.json URL override (--fetch only)
 *
 * Idempotent. Extend by adding entries to provider-model-limits.json.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const argv = process.argv.slice(2)
const fetchMode = argv.includes('--fetch')
const positional = argv.filter((arg) => !arg.startsWith('--'))
const root = path.resolve(positional[0] || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode'))
const limitsPath = process.env.GOAL_LOOP_LIMITS_DATA
  ? path.resolve(process.env.GOAL_LOOP_LIMITS_DATA)
  : path.join(path.dirname(new URL(import.meta.url).pathname), 'provider-model-limits.json')
const db = JSON.parse(fs.readFileSync(limitsPath, 'utf8'))
if (!db.providers || typeof db.providers !== 'object') db.providers = {}

const OPENCODE_DEFAULT_LIMIT = { context: 200000, output: 32000 }
const stats = { replaced: 0, replacedDefault: 0, deprecatedDisabled: 0 }

function noteReplaced(previousLimit, wantedLimit) {
  if (!previousLimit) return
  if (JSON.stringify(previousLimit) === JSON.stringify(wantedLimit)) return
  stats.replaced += 1
  if (previousLimit.context === OPENCODE_DEFAULT_LIMIT.context && previousLimit.output === OPENCODE_DEFAULT_LIMIT.output) {
    stats.replacedDefault += 1
  }
}

function applyJson(file) {
  const filePath = path.join(root, file)
  if (!fs.existsSync(filePath)) return { file, changed: false, skipped: true }
  let json
  try {
    json = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return { file, changed: false, skipped: true }
  }
  let changed = false
  for (const shape of ['provider', 'providers']) {
    for (const [providerId, provider] of Object.entries(db.providers)) {
      const providerEntry = json[shape]?.[providerId]
      if (!providerEntry?.models) continue
      for (const [modelId, meta] of Object.entries(provider.models)) {
        const model = providerEntry.models[modelId]
        if (meta.deprecated) {
          // Lifecycle wins over any limit: ensure disabled:true, inserting
          // discovery-only models the user never declared.
          if (model && typeof model === 'object') {
            if (model.disabled !== true) { model.disabled = true; changed = true; stats.deprecatedDisabled += 1 }
          } else if (!model) {
            providerEntry.models[modelId] = { disabled: true }
            changed = true
            stats.deprecatedDisabled += 1
          }
          continue
        }
        if (!model) continue
        if (meta.name && model.name !== meta.name) { model.name = meta.name; changed = true }
        if (meta.limit) {
          if (JSON.stringify(model.limit) !== JSON.stringify(meta.limit)) {
            noteReplaced(model.limit, meta.limit)
            model.limit = meta.limit
            changed = true
          }
        }
        // Active entries never clear a user-set disabled:true.
      }
    }
  }
  if (changed) fs.writeFileSync(filePath, JSON.stringify(json, null, 2) + '\n')
  return { file, changed, skipped: false }
}

// --- JSONC text handling ----------------------------------------------------
// The JSONC applier works on raw text so comments survive. Model blocks are
// located inside their own provider block (never by a global first search),
// so a colliding model id under another provider stays untouched.

function findMatchingBrace(text, openIndex) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = openIndex; index < text.length; index++) {
    const ch = text[index]
    const next = text[index + 1]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', index)
      if (end < 0) return -1
      index = end
      continue
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2)
      if (end < 0) return -1
      index = end + 1
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') depth++
    if (ch === '}') { depth--; if (depth === 0) return index }
  }
  return -1
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function findProviderModelsBlocks(text, providerId, modelId) {
  const blocks = []
  const providerPattern = new RegExp(`"${escapeRegExp(providerId)}"\\s*:`, 'g')
  let providerMatch
  while ((providerMatch = providerPattern.exec(text)) !== null) {
    const providerOpen = text.indexOf('{', providerMatch.index + providerMatch[0].length)
    if (providerOpen < 0) continue
    const providerClose = findMatchingBrace(text, providerOpen)
    if (providerClose < 0) continue
    const modelsMatch = /"models"\s*:/.exec(text.slice(providerOpen, providerClose))
    if (!modelsMatch) continue
    const modelsOpen = text.indexOf('{', providerOpen + modelsMatch.index + modelsMatch[0].length)
    if (modelsOpen < 0 || modelsOpen > providerClose) continue
    const modelsClose = findMatchingBrace(text, modelsOpen)
    if (modelsClose < 0 || modelsClose > providerClose) continue
    let modelOpen = null
    let modelClose = null
    const modelPattern = new RegExp(`"${escapeRegExp(modelId)}"\\s*:`)
    const modelMatch = modelPattern.exec(text.slice(modelsOpen, modelsClose))
    if (modelMatch) {
      const candidateOpen = text.indexOf('{', modelsOpen + modelMatch.index + modelMatch[0].length)
      if (candidateOpen >= 0 && candidateOpen < modelsClose) {
        const candidateClose = findMatchingBrace(text, candidateOpen)
        if (candidateClose >= 0 && candidateClose < modelsClose) {
          modelOpen = candidateOpen
          modelClose = candidateClose
        }
      }
    }
    blocks.push({ modelsOpen, modelsClose, modelOpen, modelClose })
  }
  return blocks
}

function mutateDisabledBody(body) {
  if (/"disabled"\s*:\s*true\b/.test(body)) return body
  if (/"disabled"\s*:\s*false\b/.test(body)) {
    return body.replace(/"disabled"\s*:\s*false\b/, '"disabled": true')
  }
  if (/"disabled"\s*:/.test(body)) {
    return body.replace(/"disabled"\s*:\s*[^,\n}]*/, '"disabled": true')
  }
  if (body.trim() === '') return ' "disabled": true '
  if (body.includes('\n')) {
    const firstLine = body.split('\n').find((line) => line.trim() !== '')
    const indent = firstLine ? (firstLine.match(/^\s*/) || [''])[0] : '          '
    return `\n${indent}"disabled": true,${body}`
  }
  return ` "disabled": true,${body}`
}

function disabledEntryInsertion(text, block, modelId) {
  const inner = text.slice(block.modelsOpen + 1, block.modelsClose)
  const isEmpty = stripJsoncComments(inner).trim() === ''
  const entry = `${JSON.stringify(modelId)}: { "disabled": true }`
  if (!inner.includes('\n')) return ` ${entry}${isEmpty ? '' : ','}`
  let indent = null
  for (const line of inner.split('\n').slice(1)) {
    if (line.trim() !== '') { indent = (line.match(/^\s*/) || [''])[0]; break }
  }
  if (indent === null) {
    const modelsLineStart = text.lastIndexOf('\n', block.modelsOpen - 1)
    const modelsLine = text.slice(modelsLineStart + 1, block.modelsOpen)
    const modelsIndent = (modelsLine.match(/^\s*/) || [''])[0]
    indent = `${modelsIndent}  `
  }
  return `\n${indent}${entry}${isEmpty ? '' : ','}`
}

function parsedExistingLimit(body) {
  const limitMatch = /"limit"\s*:\s*\{([^}]*)\}/.exec(body)
  if (!limitMatch) return null
  const contextMatch = /"context"\s*:\s*(\d+)/.exec(limitMatch[1])
  const outputMatch = /"output"\s*:\s*(\d+)/.exec(limitMatch[1])
  if (!contextMatch || !outputMatch) return null
  return { context: Number(contextMatch[1]), output: Number(outputMatch[1]) }
}

function mutateJsoncBody(body, meta) {
  let next = body
  const limitValue = meta.limit ? `"limit": { "context": ${meta.limit.context}, "output": ${meta.limit.output} }` : null
  const namePattern = /"name"\s*:\s*"[^"]*"/
  let needsName = false
  let needsLimit = false

  if (meta.name) {
    if (namePattern.test(next)) {
      next = next.replace(namePattern, `"name": ${JSON.stringify(meta.name)}`)
    } else {
      needsName = true
    }
  }

  if (meta.limit) {
    const existingLimit = parsedExistingLimit(next)
    if (existingLimit) {
      noteReplaced(existingLimit, meta.limit)
      next = next.replace(/"limit"\s*:\s*\{[^}]*\}/, limitValue)
    } else if (/"limit"\s*:/.test(next)) {
      // A limit in a shape we cannot parse: replace the whole property.
      next = next.replace(/"limit"\s*:\s*\{[^}]*\}/, limitValue)
    } else {
      needsLimit = true
    }
  }

  if (needsLimit && !needsName && /"name"\s*:\s*"[^"]*"/.test(next)) {
    const insertion = next.includes('\n') ? `,\n          ${limitValue}` : `, ${limitValue}`
    next = next.replace(/"name"\s*:\s*"[^"]*"/, (nameText) => nameText + insertion)
  } else if (needsLimit || needsName) {
    const parts = []
    if (needsName) parts.push(`"name": ${JSON.stringify(meta.name)}`)
    if (needsLimit) parts.push(limitValue)
    next = next.trim() === '' ? ` ${parts.join(', ')} ` : ` ${parts.join(', ')},${next}`
  }
  return next
}

function applyJsonc(file) {
  const filePath = path.join(root, file)
  if (!fs.existsSync(filePath)) return { file, changed: false, skipped: true }
  let text = fs.readFileSync(filePath, 'utf8')
  let changed = false
  for (const [providerId, provider] of Object.entries(db.providers)) {
    for (const [modelId, meta] of Object.entries(provider.models)) {
      const blocks = findProviderModelsBlocks(text, providerId, modelId)
      let nextText = text
      // Reverse order keeps earlier block offsets valid while editing.
      for (let index = blocks.length - 1; index >= 0; index--) {
        const block = blocks[index]
        if (block.modelOpen !== null) {
          const body = text.slice(block.modelOpen + 1, block.modelClose)
          const nextBody = meta.deprecated ? mutateDisabledBody(body) : mutateJsoncBody(body, meta)
          if (nextBody === body) continue
          changed = true
          if (meta.deprecated) stats.deprecatedDisabled += 1
          nextText = nextText.slice(0, block.modelOpen + 1) + nextBody + nextText.slice(block.modelClose)
        } else if (meta.deprecated) {
          changed = true
          stats.deprecatedDisabled += 1
          const insertion = disabledEntryInsertion(text, block, modelId)
          nextText = nextText.slice(0, block.modelsOpen + 1) + insertion + nextText.slice(block.modelsOpen + 1)
        }
        // Active model absent from a provider block: never invent an entry.
      }
      text = nextText
    }
  }
  if (changed) fs.writeFileSync(filePath, text)
  return { file, changed, skipped: false }
}

// --- Declared-model discovery (for unresolved reporting and --fetch) --------

function stripJsoncComments(text) {
  let out = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index++) {
    const ch = text[index]
    const next = text[index + 1]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', index)
      if (end < 0) break
      out += '\n'
      index = end
      continue
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2)
      if (end < 0) break
      out += ' '
      index = end + 1
      continue
    }
    if (ch === '"') inString = true
    out += ch
  }
  return out
}

function stripTrailingCommas(text) {
  let out = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index++) {
    const ch = text[index]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; out += ch; continue }
    if (ch === ',') {
      let lookahead = index + 1
      while (lookahead < text.length && /\s/.test(text[lookahead])) lookahead++
      if (text[lookahead] === '}' || text[lookahead] === ']') continue
    }
    out += ch
  }
  return out
}

function readConfigObject(file) {
  const filePath = path.join(root, file)
  if (!fs.existsSync(filePath)) return null
  try {
    const text = fs.readFileSync(filePath, 'utf8')
    return JSON.parse(file === 'opencode.jsonc' ? stripTrailingCommas(stripJsoncComments(text)) : text)
  } catch {
    return null
  }
}

function baseUrlOf(providerEntry) {
  if (!providerEntry || typeof providerEntry !== 'object') return undefined
  const candidate = providerEntry.options?.baseURL ?? providerEntry.settings?.baseURL ?? providerEntry.baseURL
  return typeof candidate === 'string' && candidate ? candidate : undefined
}

function collectDeclared() {
  const declared = new Map()
  for (const file of ['opencode.json', 'opencode.jsonc']) {
    const config = readConfigObject(file)
    if (!config) continue
    for (const shape of ['provider', 'providers']) {
      const providers = config[shape]
      if (!providers || typeof providers !== 'object') continue
      for (const [providerId, providerEntry] of Object.entries(providers)) {
        if (!providerEntry?.models || typeof providerEntry.models !== 'object') continue
        const baseURL = baseUrlOf(providerEntry)
        for (const modelId of Object.keys(providerEntry.models)) {
          const key = `${providerId}/${modelId}`
          const existing = declared.get(key)
          if (!existing) declared.set(key, { providerId, modelId, baseURL })
          else if (!existing.baseURL && baseURL) existing.baseURL = baseURL
        }
      }
    }
  }
  return [...declared.values()]
}

// --- --fetch: models.dev, then provider /models -----------------------------

async function fetchJson(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

const positiveNumber = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined)

function pickNumber(entry, keys) {
  for (const key of keys) {
    const value = positiveNumber(entry?.[key])
    if (value !== undefined) return value
  }
  return undefined
}

function limitFromUpstreamEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  const context = pickNumber(entry, ['context_length', 'max_context_length', 'max_model_len', 'contextLength', 'context'])
    ?? positiveNumber(entry.limit?.context)
    ?? positiveNumber(entry.limit?.context_length)
  if (context === undefined) return null
  const output = pickNumber(entry, ['max_output_tokens', 'max_output_length', 'maxCompletionTokens', 'max_output_token', 'output_tokens', 'output'])
    ?? positiveNumber(entry.limit?.output)
  if (output !== undefined) return { limit: { context, output }, derivedOutput: false }
  // Only a context was reported: output mirrors it, and the source says so.
  return { limit: { context, output: context }, derivedOutput: true }
}

let modelsDevCache = { loaded: false, data: null, url: '' }
async function modelsDevEntry(providerId, modelId) {
  if (!modelsDevCache.loaded) {
    const url = process.env.GOAL_LOOP_MODELS_DEV_URL || 'https://models.dev/api.json'
    modelsDevCache = { loaded: true, data: await fetchJson(url), url }
  }
  const rootData = modelsDevCache.data
  if (!rootData || typeof rootData !== 'object') return null
  const direct = rootData[providerId]?.models?.[modelId]
  if (direct) return { entry: direct, url: modelsDevCache.url }
  for (const provider of Object.values(rootData)) {
    const entry = provider?.models?.[modelId]
    if (entry) return { entry, url: modelsDevCache.url }
  }
  return null
}

const providerModelsCache = new Map()
async function providerModelsEntry(providerId, modelId, baseURL) {
  if (!baseURL) return null
  if (!providerModelsCache.has(providerId)) {
    let url = baseURL.replace(/\/+$/, '')
    if (!url.endsWith('/models')) url += '/models'
    const data = await fetchJson(url)
    const list = Array.isArray(data) ? data : (data?.data ?? data?.models ?? [])
    const byId = new Map()
    if (Array.isArray(list)) {
      for (const entry of list) {
        const id = entry?.id ?? entry?.model ?? entry?.name
        if (typeof id === 'string') byId.set(id, entry)
      }
    }
    providerModelsCache.set(providerId, { byId, url })
  }
  const cached = providerModelsCache.get(providerId)
  const entry = cached.byId.get(modelId)
  return entry ? { entry, url: cached.url } : null
}

function recordFetched(providerId, modelId, limit, source) {
  if (!db.providers[providerId]) db.providers[providerId] = { models: {} }
  if (!db.providers[providerId].models) db.providers[providerId].models = {}
  db.providers[providerId].models[modelId] = { limit, source }
}

const upstreamDeprecated = (entry) => entry?.status === 'deprecated' || entry?.deprecated === true
const deprecatedWording = (entry) => (entry?.status === 'deprecated' ? 'status=deprecated' : 'deprecated=true')
const dataEntry = (providerId, modelId) => db.providers[providerId]?.models?.[modelId]

function recordFetchedDeprecated(providerId, modelId, source) {
  if (!db.providers[providerId]) db.providers[providerId] = { models: {} }
  if (!db.providers[providerId].models) db.providers[providerId].models = {}
  const previous = db.providers[providerId].models[modelId]
  const entry = { deprecated: true }
  if (previous?.shutdown) entry.shutdown = previous.shutdown
  if (previous?.replacement) entry.replacement = previous.replacement
  let provenance = source
  if (previous?.limit) {
    provenance += ` Converted from previous active limit entry (limit context=${previous.limit.context} output=${previous.limit.output}${previous.source ? `; previous source: ${previous.source}` : ''}).`
  }
  entry.source = provenance
  db.providers[providerId].models[modelId] = entry
}

const fetched = []
let unresolved = []

if (fetchMode) {
  const declared = collectDeclared()
  const fetchedDate = new Date().toISOString().slice(0, 10)
  const resolvedKeys = new Set()

  // models.dev first, for every declared model: a deprecation there
  // converts even a previously active entry (limit pruned, lifecycle wins).
  for (const entry of declared) {
    const key = `${entry.providerId}/${entry.modelId}`
    if (dataEntry(entry.providerId, entry.modelId)?.deprecated) { resolvedKeys.add(key); continue }
    const hit = await modelsDevEntry(entry.providerId, entry.modelId)
    if (!hit) continue
    if (upstreamDeprecated(hit.entry)) {
      recordFetchedDeprecated(entry.providerId, entry.modelId, `Fetched ${fetchedDate} from models.dev (${hit.url}): ${deprecatedWording(hit.entry)}.`)
      fetched.push(key)
      resolvedKeys.add(key)
      continue
    }
    if (dataEntry(entry.providerId, entry.modelId)?.limit) continue
    const extracted = limitFromUpstreamEntry(hit.entry)
    if (!extracted) continue
    const source = `Fetched ${fetchedDate} from models.dev (${hit.url}): limit context=${extracted.limit.context} output=${extracted.limit.output}${extracted.derivedOutput ? '; provider reported context only, output set equal to context' : ''}.`
    recordFetched(entry.providerId, entry.modelId, extracted.limit, source)
    fetched.push(key)
    resolvedKeys.add(key)
  }

  for (const entry of declared) {
    const key = `${entry.providerId}/${entry.modelId}`
    if (resolvedKeys.has(key)) continue
    const existing = dataEntry(entry.providerId, entry.modelId)
    if (existing?.deprecated) { resolvedKeys.add(key); continue }
    if (existing?.limit) continue
    const hit = await providerModelsEntry(entry.providerId, entry.modelId, entry.baseURL)
    if (!hit) continue
    if (upstreamDeprecated(hit.entry)) {
      recordFetchedDeprecated(entry.providerId, entry.modelId, `Fetched ${fetchedDate} from provider ${entry.providerId} /models (${hit.url}): ${deprecatedWording(hit.entry)}.`)
      fetched.push(key)
      resolvedKeys.add(key)
      continue
    }
    const extracted = limitFromUpstreamEntry(hit.entry)
    if (!extracted) continue
    const source = `Fetched ${fetchedDate} from provider ${entry.providerId} /models (${hit.url}): limit context=${extracted.limit.context} output=${extracted.limit.output}${extracted.derivedOutput ? '; provider reported context only, output set equal to context' : ''}.`
    recordFetched(entry.providerId, entry.modelId, extracted.limit, source)
    fetched.push(key)
    resolvedKeys.add(key)
  }

  if (fetched.length > 0) {
    fs.writeFileSync(limitsPath, JSON.stringify(db, null, 2) + '\n')
  }
  unresolved = declared
    .filter((entry) => {
      if (resolvedKeys.has(`${entry.providerId}/${entry.modelId}`)) return false
      const meta = dataEntry(entry.providerId, entry.modelId)
      return !meta?.deprecated && !meta?.limit
    })
    .map((entry) => `${entry.providerId}/${entry.modelId}`)
} else {
  unresolved = collectDeclared()
    .filter((entry) => {
      // Deprecated entries are handled lifecycle records, not unresolved limits.
      if (dataEntry(entry.providerId, entry.modelId)?.deprecated) return false
      return db.providers[entry.providerId] && !db.providers[entry.providerId].models?.[entry.modelId]?.limit
    })
    .map((entry) => `${entry.providerId}/${entry.modelId}`)
}

const results = [applyJson('opencode.json'), applyJsonc('opencode.jsonc')]
process.stdout.write(JSON.stringify({
  root,
  source: path.basename(new URL(import.meta.url).pathname),
  fetch: fetchMode,
  fetched,
  unresolved,
  unknown: unresolved,
  replaced: stats.replaced,
  replacedDefault: stats.replacedDefault,
  deprecatedDisabled: stats.deprecatedDisabled,
  results,
}) + '\n')
