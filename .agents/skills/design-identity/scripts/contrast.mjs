#!/usr/bin/env node
/**
 * Contrast audit for a design token sheet.
 *
 * Reads the semantic color roles from a CSS token file (`:root` is the light theme,
 * `[data-theme="dark"]` the dark one) and checks the role pairs that usually fail
 * against the WCAG floor: 4.5:1 for text, 3:1 for large text and UI boundaries.
 * A pair of colors can also be checked directly.
 *
 * Usage:
 *   node contrast.mjs design/tokens.css
 *   node contrast.mjs "#c2410c" "#ffffff" [minRatio]
 *
 * Exit 0 when every checked pair passes, 1 when one fails, 2 on bad usage.
 * Zero dependencies; runs on any Node >= 18.
 */
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

const TEXT_FLOOR = 4.5
const UI_FLOOR = 3

/** Role pairs worth checking, with the floor each one needs. */
const ROLE_PAIRS = [
  { fg: "ink", bg: "bg", min: TEXT_FLOOR },
  { fg: "ink", bg: "surface", min: TEXT_FLOOR },
  { fg: "muted", bg: "bg", min: TEXT_FLOOR },
  { fg: "muted", bg: "surface", min: TEXT_FLOOR },
  { fg: "accent", bg: "bg", min: TEXT_FLOOR },
  { fg: "accent-ink", bg: "accent", min: TEXT_FLOOR },
  { fg: "ok", bg: "bg", min: TEXT_FLOOR },
  { fg: "warn", bg: "bg", min: TEXT_FLOOR },
  { fg: "danger", bg: "bg", min: TEXT_FLOOR },
  { fg: "focus", bg: "bg", min: UI_FLOOR },
]

const USAGE = `usage: node contrast.mjs <tokens.css>
       node contrast.mjs <foreground> <background> [minRatio]

  <tokens.css>       a CSS file with --color-<role> values in :root and [data-theme="dark"]
  <foreground>       a hex color, e.g. #c2410c
  <background>       a hex color, e.g. #ffffff
  [minRatio]         the required contrast ratio (default ${TEXT_FLOOR})`

/** Parse #rgb or #rrggbb into three 0-255 channels; undefined for anything else. */
export function parseHex(value) {
  const text = value.trim().replace(/^#/, "")
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) return undefined
  const full = text.length === 3 ? [...text].map((digit) => digit + digit).join("") : text
  return [0, 2, 4].map((offset) => Number.parseInt(full.slice(offset, offset + 2), 16))
}

/** WCAG relative luminance of an sRGB color. */
export function relativeLuminance([red, green, blue]) {
  const linear = (channel) => {
    const srgb = channel / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

/** WCAG contrast ratio between two channel triples. */
export function contrastRatio(foreground, background) {
  const foregroundLuminance = relativeLuminance(foreground)
  const backgroundLuminance = relativeLuminance(background)
  const [high, low] = foregroundLuminance >= backgroundLuminance ? [foregroundLuminance, backgroundLuminance] : [backgroundLuminance, foregroundLuminance]
  return (high + 0.05) / (low + 0.05)
}

/**
 * Read the color roles of each theme from a token sheet. Comments are stripped first;
 * a selector containing `data-theme="dark"` (or `data-theme=dark`) is the dark theme,
 * `:root` is light. Nested at-rules are not supported: keep theme blocks flat.
 */
export function readTokenThemes(css) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "")
  const themes = { light: {}, dark: {} }
  for (const [, selector = "", body = ""] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const name = selector.includes("data-theme")
      ? /data-theme\s*=\s*["']?dark/.test(selector) ? "dark" : undefined
      : selector.trim() === ":root" ? "light" : undefined
    if (!name) continue
    for (const [, role, value] of body.matchAll(/--color-([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,6})\b/g)) {
      themes[name][role] = value
    }
  }
  return themes
}

/** One checked pair: its label, measured ratio and whether it clears the floor. */
function checkPair(theme, pair, colors) {
  const fg = colors[pair.fg]
  const bg = colors[pair.bg]
  if (!fg || !bg) {
    const missing = [!fg && `--color-${pair.fg}`, !bg && `--color-${pair.bg}`].filter(Boolean).join(", ")
    return { label: `${theme}  ${pair.fg} on ${pair.bg}`, ratio: undefined, min: pair.min, ok: false, note: `missing ${missing}` }
  }
  const ratio = contrastRatio(parseHex(fg), parseHex(bg))
  return { label: `${theme}  ${pair.fg} on ${pair.bg}`, ratio, min: pair.min, ok: ratio >= pair.min, note: `${fg} on ${bg}` }
}

function formatResult(result) {
  const state = result.ok ? "ok  " : "FAIL"
  const ratio = result.ratio === undefined ? "  n/a" : result.ratio.toFixed(2).padStart(5)
  return `  ${state} ${result.label.padEnd(28)} ${ratio} / ${String(result.min).padEnd(4)} ${result.note}`
}

function runTokenSheet(path) {
  let css
  try {
    css = readFileSync(path, "utf8")
  } catch (error) {
    console.error(`contrast: cannot read ${path} (${error.code ?? error.message})`)
    return 2
  }
  const themes = readTokenThemes(css)
  if (Object.keys(themes.light).length === 0) {
    console.error(`contrast: no --color-<role> values found in :root of ${path}`)
    return 2
  }
  const results = []
  for (const [theme, colors] of Object.entries(themes)) {
    for (const pair of ROLE_PAIRS) results.push(checkPair(theme, pair, colors))
  }
  console.log(`contrast: ${path}`)
  for (const checked of results) console.log(formatResult(checked))
  const failed = results.filter((result) => !result.ok)
  if (failed.length > 0) {
    console.error(`contrast: ${failed.length} pair(s) below the floor`)
    return 1
  }
  console.log("contrast: ok (every checked pair clears its floor)")
  return 0
}

function runPair(foreground, background, minText) {
  const fg = parseHex(foreground)
  const bg = parseHex(background)
  if (!fg || !bg) {
    console.error(`contrast: not a hex color: ${!fg ? foreground : background}`)
    return 2
  }
  const min = minText === undefined ? TEXT_FLOOR : Number(minText)
  if (!Number.isFinite(min) || min <= 0) {
    console.error(`contrast: minRatio must be a positive number, got ${minText}`)
    return 2
  }
  const ratio = contrastRatio(fg, bg)
  console.log(formatResult({ label: "pair", ratio, min, ok: ratio >= min, note: `${foreground} on ${background}` }))
  return ratio >= min ? 0 : 1
}

function main(argv) {
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(USAGE)
    return 0
  }
  if (argv.length === 1 && !argv[0].startsWith("-")) return runTokenSheet(argv[0])
  if (argv.length === 2 || argv.length === 3) return runPair(argv[0], argv[1], argv[2])
  console.error(USAGE)
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
