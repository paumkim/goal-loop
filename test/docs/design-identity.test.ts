/**
 * The shipped design identity: the skill's method files, the starter token sheet it
 * audits, and the workspace template that preps a new project with both.
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const SKILL = join(ROOT, ".agents", "skills", "design-identity")
const TEMPLATE = join(ROOT, ".agents", "workspace-template")
const read = (path: string): string => readFileSync(path, "utf8")

/** Run the contrast audit and return its exit status plus merged output. */
function contrast(args: readonly string[]): { status: number | null; output: string } {
  const run = spawnSync("node", [join(SKILL, "scripts", "contrast.mjs"), ...args], { cwd: ROOT, encoding: "utf8" })
  return { status: run.status, output: `${run.stdout}${run.stderr}` }
}

describe("design-identity skill", () => {
  test("ships the method, its references and the contrast tool", () => {
    const skill = read(join(SKILL, "SKILL.md"))
    expect(skill).toContain("name: design-identity")
    expect(skill).toContain("DESIGN.md")
    expect(skill).toContain("design/tokens.css")
    for (const reference of ["palette", "typography", "mark", "tokens"]) {
      expect(skill).toContain(`references/${reference}.md`)
      expect(read(join(SKILL, "references", `${reference}.md`)).length).toBeGreaterThan(0)
    }
    expect(read(join(SKILL, "scripts", "contrast.mjs"))).toContain("contrastRatio")
  })

  test("the starter token sheet defines every audited role in both themes", () => {
    const tokens = read(join(TEMPLATE, "design", "tokens.css"))
    for (const role of ["bg", "surface", "ink", "muted", "line", "accent", "accent-ink", "ok", "warn", "danger", "focus"]) {
      expect(tokens.split(`--color-${role}:`).length - 1, `--color-${role} must be defined in light and dark`).toBe(2)
    }
    expect(tokens).toContain('[data-theme="dark"]')
  })

  test("the starter palette clears the contrast floor in both modes", () => {
    const audit = contrast([join(TEMPLATE, "design", "tokens.css")])
    expect(audit.status).toBe(0)
    expect(audit.output).toContain("contrast: ok")
  })

  test("a direct pair is checked, and a failing pair exits non-zero", () => {
    expect(contrast(["#c2410c", "#ffffff"]).status).toBe(0)
    const failing = contrast(["#ffffff", "#ffffff"])
    expect(failing.status).toBe(1)
    expect(failing.output).toContain("FAIL")
  })

  test("the workspace template preps DESIGN.md, the token sheet and the design index", () => {
    const design = read(join(TEMPLATE, "DESIGN.md"))
    expect(design).toContain(".agents/skills/design-identity/SKILL.md")
    expect(design).toContain("## Identity card")
    expect(read(join(TEMPLATE, "design", "README.md"))).toContain("contrast.mjs")
  })

  test("this repository's own design files are the materialized template, not a drifting copy", () => {
    for (const rel of ["DESIGN.md", "design/tokens.css", "design/README.md"]) {
      expect(existsSync(join(ROOT, rel)), `${rel} is prepped in the project root`).toBe(true)
      expect(read(join(ROOT, rel))).toBe(read(join(TEMPLATE, rel)))
    }
  })
})
