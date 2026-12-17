#!/usr/bin/env node
/**
 * Apply known provider model metadata from provider-model-limits.json.
 * Source of truth: bin/provider-model-limits.json (provenance per entry).
 * Updates opencode.json / opencode.jsonc in the target config dir.
 *
 * Usage:
 *   node bin/apply-provider-model-limits.mjs [config-dir]
 *   # default config-dir: $XDG_CONFIG_HOME/opencode or ~/.config/opencode
 *
 * Idempotent. Extend by adding entries to provider-model-limits.json.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const root = path.resolve(process.argv[2] || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode'))
const limitsPath = new URL('./provider-model-limits.json', import.meta.url)
const db = JSON.parse(fs.readFileSync(limitsPath, 'utf8'))

function applyJson(file) {
  const filePath = path.join(root, file)
  if (!fs.existsSync(filePath)) return { file, changed: false, skipped: true }
  const json = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  let changed = false
  for (const [providerId, provider] of Object.entries(db.providers)) {
    const providerEntry = json.provider?.[providerId]
    if (!providerEntry?.models) continue
    for (const [modelId, meta] of Object.entries(provider.models)) {
      const model = providerEntry.models[modelId]
      if (!model) continue
      if (meta.name && model.name !== meta.name) { model.name = meta.name; changed = true }
      if (meta.limit) {
        const want = JSON.stringify(meta.limit)
        if (JSON.stringify(model.limit) !== want) { model.limit = meta.limit; changed = true }
      }
    }
  }
  if (changed) fs.writeFileSync(filePath, JSON.stringify(json, null, 2) + '\n')
  return { file, changed, skipped: false }
}

function replaceModelBlock(text, modelId, mutate) {
  const key = JSON.stringify(modelId)
  const keyIndex = text.indexOf(key)
  if (keyIndex < 0) return { text, changed: false }
  const open = text.indexOf('{', keyIndex + key.length)
  if (open < 0) return { text, changed: false }
  let depth = 0
  let end = -1
  let inString = false
  let escaped = false
  for (let index = open; index < text.length; index++) {
    const ch = text[index]
    if (escaped) { escaped = false; continue }
    if (ch === '\\' && inString) { escaped = true; continue }
    if (ch === '"') { inString = !inString; continue }
    if (inString) continue
    if (ch === '{') depth++
    if (ch === '}') { depth--; if (depth === 0) { end = index; break } }
  }
  if (end < 0) return { text, changed: false }
  const body = text.slice(open + 1, end)
  const next = mutate(body)
  if (next === body) return { text, changed: false }
  return { text: text.slice(0, open + 1) + next + text.slice(end), changed: true }
}

function applyJsonc(file) {
  const filePath = path.join(root, file)
  if (!fs.existsSync(filePath)) return { file, changed: false, skipped: true }
  let text = fs.readFileSync(filePath, 'utf8')
  let changed = false
  for (const [, provider] of Object.entries(db.providers)) {
    for (const [modelId, meta] of Object.entries(provider.models)) {
      const replacement = replaceModelBlock(text, modelId, (body) => {
        let next = body
        if (meta.name) {
          const namePattern = /"name"\s*:\s*"[^"]*"/
          if (namePattern.test(next)) next = next.replace(namePattern, `"name": ${JSON.stringify(meta.name)}`)
        }
        if (meta.limit) {
          const limitValue = `"limit": { "context": ${meta.limit.context}, "output": ${meta.limit.output} }`
          const limitPattern = /"limit"\s*:\s*\{[^}]*\}/
          if (limitPattern.test(next)) {
            next = next.replace(limitPattern, limitValue)
          } else {
            const nameLinePattern = /("name"\s*:\s*"[^"]*")(,?)/
            if (nameLinePattern.test(next)) next = next.replace(nameLinePattern, `$1,\n          ${limitValue}`)
            else next = `\n          ${limitValue},` + next
          }
        }
        return next
      })
      text = replacement.text
      if (replacement.changed) changed = true
    }
  }
  if (changed) fs.writeFileSync(filePath, text)
  return { file, changed, skipped: false }
}

const results = [applyJson('opencode.json'), applyJsonc('opencode.jsonc')]
process.stdout.write(JSON.stringify({ root, source: path.basename(new URL(import.meta.url).pathname), results }) + '\n')
