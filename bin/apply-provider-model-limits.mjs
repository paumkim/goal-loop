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
  const p = path.join(root, file)
  if (!fs.existsSync(p)) return { file, changed: false, skipped: true }
  const json = JSON.parse(fs.readFileSync(p, 'utf8'))
  let changed = false
  for (const [providerId, provider] of Object.entries(db.providers)) {
    const pEntry = json.provider?.[providerId]
    if (!pEntry?.models) continue
    for (const [modelId, meta] of Object.entries(provider.models)) {
      const m = pEntry.models[modelId]
      if (!m) continue
      if (meta.name && m.name !== meta.name) { m.name = meta.name; changed = true }
      if (meta.limit) {
        const want = JSON.stringify(meta.limit)
        if (JSON.stringify(m.limit) !== want) { m.limit = meta.limit; changed = true }
      }
    }
  }
  if (changed) fs.writeFileSync(p, JSON.stringify(json, null, 2) + '\n')
  return { file, changed, skipped: false }
}

function replaceModelBlock(text, modelId, mutate) {
  const key = JSON.stringify(modelId)
  const idx = text.indexOf(key)
  if (idx < 0) return { text, changed: false }
  const open = text.indexOf('{', idx + key.length)
  if (open < 0) return { text, changed: false }
  let depth = 0, end = -1, inStr = false, esc = false
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (esc) { esc = false; continue }
    if (ch === '\\' && inStr) { esc = true; continue }
    if (ch === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (ch === '{') depth++
    if (ch === '}') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return { text, changed: false }
  const body = text.slice(open + 1, end)
  const next = mutate(body)
  if (next === body) return { text, changed: false }
  return { text: text.slice(0, open + 1) + next + text.slice(end), changed: true }
}

function applyJsonc(file) {
  const p = path.join(root, file)
  if (!fs.existsSync(p)) return { file, changed: false, skipped: true }
  let text = fs.readFileSync(p, 'utf8')
  let changed = false
  for (const [, provider] of Object.entries(db.providers)) {
    for (const [modelId, meta] of Object.entries(provider.models)) {
      const r = replaceModelBlock(text, modelId, (body) => {
        let next = body
        if (meta.name) {
          const nameRe = /"name"\s*:\s*"[^"]*"/
          if (nameRe.test(next)) next = next.replace(nameRe, `"name": ${JSON.stringify(meta.name)}`)
        }
        if (meta.limit) {
          const limitStr = `"limit": { "context": ${meta.limit.context}, "output": ${meta.limit.output} }`
          const limitRe = /"limit"\s*:\s*\{[^}]*\}/
          if (limitRe.test(next)) {
            next = next.replace(limitRe, limitStr)
          } else {
            const nameLineRe = /("name"\s*:\s*"[^"]*")(,?)/
            if (nameLineRe.test(next)) next = next.replace(nameLineRe, `$1,\n          ${limitStr}`)
            else next = `\n          ${limitStr},` + next
          }
        }
        return next
      })
      text = r.text
      if (r.changed) changed = true
    }
  }
  if (changed) fs.writeFileSync(p, text)
  return { file, changed, skipped: false }
}

const results = [applyJson('opencode.json'), applyJsonc('opencode.jsonc')]
console.log(JSON.stringify({ root, source: path.basename(new URL(import.meta.url).pathname), results }))
