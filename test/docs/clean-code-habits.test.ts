import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const SKILL = join(ROOT, ".agents", "skills", "clean-code-habits")

const read = (path: string): string => readFileSync(path, "utf8")

describe("clean-code-habits skill", () => {
  test("vendored copy and coordinator instructions are present", () => {
    const skill = read(join(SKILL, "SKILL.md"))
    expect(skill).toContain("name: clean-code-habits")
    expect(skill).toContain("scripts/code-hygiene.sh")
    expect(skill).toContain("references/naming.md")
    expect(read(join(SKILL, "references", "naming.md"))).toContain("#")
    expect(read(join(SKILL, "scripts", "code-hygiene.sh"))).toContain("code-hygiene.sh")

    const agents = read(join(ROOT, "AGENTS.md"))
    expect(agents).toContain(".agents/skills/clean-code-habits/SKILL.md")
    expect(agents).toContain("before creating or changing code")
    expect(agents).toContain(".agents/skills/clean-code-habits/scripts/code-hygiene.sh")

    const coordinatorReadme = read(join(ROOT, "packages", "coordinator", "README.md"))
    expect(coordinatorReadme).toContain("clean-code-habits")
    expect(coordinatorReadme).toContain("Coordinator does not inject the skill automatically")
    // Rotation is the point: the skill identity is config, not a hard-coded path.
    expect(coordinatorReadme).toContain("cleancode.skill")
    expect(coordinatorReadme).toContain("cleancode.hygieneScript")
    expect(coordinatorReadme).toContain("GOAL_LOOP_HYGIENE_SCRIPT")
  })
})
