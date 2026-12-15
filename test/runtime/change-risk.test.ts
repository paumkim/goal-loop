import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"
import {
  classifyChangeRisk,
  collectChangeSetPaths,
  formatStrictGateNotice,
  type ChangeRiskAssessment,
} from "../../src/core/coordinator/change-risk.ts"

function highRiskOnly(a: ChangeRiskAssessment) {
  return a.findings.filter((f) => f.tier === "high").map((f) => f.surface)
}

describe("change-risk classifier", () => {
  test("empty change set is low risk with no findings", () => {
    const a = classifyChangeRisk([])
    expect(a.tier).toBe("low")
    expect(a.highRisk).toBe(false)
    expect(a.findings).toHaveLength(0)
    expect(a.surfaces).toEqual([])
  })

  test("labels deps changes as a high-risk sensitive surface", () => {
    const a = classifyChangeRisk(["package.json", "bun.lock", "go.mod", "requirements.txt", "sub/pyproject.toml"])
    expect(a.highRisk).toBe(true)
    expect(highRiskOnly(a)).toContain("deps")
    const deps = a.findings.find((f) => f.surface === "deps")
    expect(deps?.tier).toBe("high")
    expect(deps?.paths).toContain("package.json")
    expect(deps?.paths).toContain("bun.lock")
  })

  test("labels auth changes as a high-risk sensitive surface", () => {
    const a = classifyChangeRisk(["src/auth/login.ts", "config/credentials.json", "middleware/jwt.ts", "api/session.ts"])
    expect(a.highRisk).toBe(true)
    expect(highRiskOnly(a)).toContain("auth")
    expect(a.findings.find((f) => f.surface === "auth")?.tier).toBe("high")
  })

  test("labels migrations as a high-risk sensitive surface", () => {
    const a = classifyChangeRisk([
      "db/migrations/001_init.sql",
      "prisma/migrations/20261120_add_users/migration.sql",
      "alembic/versions/abc123.py",
    ])
    expect(a.highRisk).toBe(true)
    expect(highRiskOnly(a)).toContain("migrations")
    expect(a.findings.find((f) => f.surface === "migrations")?.tier).toBe("high")
  })

  test("labels CI/release changes as a high-risk sensitive surface", () => {
    const a = classifyChangeRisk([
      ".github/workflows/ci.yml",
      ".gitlab-ci.yml",
      "Jenkinsfile",
      ".circleci/config.yml",
      "scripts/release.sh",
      ".changeset/config.json",
    ])
    expect(a.highRisk).toBe(true)
    expect(highRiskOnly(a)).toContain("ci-release")
    expect(a.findings.find((f) => f.surface === "ci-release")?.tier).toBe("high")
  })

  test("a root-level changeset config alone is a CI/release surface", () => {
    // No sibling .github path: the classifier itself must recognize the canonical root location.
    const a = classifyChangeRisk([".changeset/config.json"])
    expect(highRiskOnly(a)).toContain("ci-release")
    expect(classifyChangeRisk([".changesets/config.json"]).findings.find((f) => f.surface === "ci-release")?.tier).toBe("high")
  })

  test("labels data paths as a high-risk sensitive surface", () => {
    const a = classifyChangeRisk(["data/seeds/users.json", "fixtures/orders.json", "backups/prod.dump", "storage/app.sqlite"])
    expect(a.highRisk).toBe(true)
    expect(highRiskOnly(a)).toContain("data")
    expect(a.findings.find((f) => f.surface === "data")?.tier).toBe("high")
  })

  test("labels multiple sensitive surfaces in one change set", () => {
    const a = classifyChangeRisk(["package.json", "src/auth/session.ts", "db/migrations/002.sql", ".github/workflows/release.yml", "data/seed.sql"])
    expect(a.highRisk).toBe(true)
    expect(a.tier).toBe("high")
    expect(a.surfaces).toEqual(["deps", "auth", "migrations", "ci-release", "data"])
  })

  test("non-sensitive paths do not trigger strict-gate tiers", () => {
    const a = classifyChangeRisk(["src/runtime/controller.ts", "README.md", "docs/guide.md", "test/foo.test.ts"])
    expect(a.highRisk).toBe(false)
    expect(a.tier).toBe("low")
    expect(a.findings).toHaveLength(0)
  })

  test("formatStrictGateNotice reports high-risk surfaces and stricter gates", () => {
    const a = classifyChangeRisk(["package.json", "src/auth/login.ts"])
    const body = formatStrictGateNotice(a)
    expect(body).toContain("High-risk sensitive surfaces detected")
    expect(body).toContain("stricter gates apply")
    expect(body).toContain("deps")
    expect(body).toContain("auth")
    expect(body).toContain("[high]")
  })

  test("collectChangeSetPaths is best-effort and returns an array", () => {
    const paths = collectChangeSetPaths(process.cwd())
    expect(Array.isArray(paths)).toBe(true)
  })

  test("collectChangeSetPaths never mutates the repository (SPEC criterion 4)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-risk-readonly-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir })
      execFileSync("git", ["config", "user.email", "test@test"], { cwd: dir })
      execFileSync("git", ["config", "user.name", "test"], { cwd: dir })
      await writeFile(join(dir, "README.md"), "init\n")
      execFileSync("git", ["add", "README.md"], { cwd: dir })
      execFileSync("git", ["commit", "-qm", "init"], { cwd: dir })
      // A dirty tracked file and an untracked one give the collector real work to do.
      await writeFile(join(dir, "README.md"), "changed\n")
      await writeFile(join(dir, "new.txt"), "new\n")
      const snapshot = () => ({
        head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim(),
        refs: execFileSync("git", ["for-each-ref"], { cwd: dir, encoding: "utf8" }),
        status: execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }),
      })
      const before = snapshot()
      const paths = collectChangeSetPaths(dir)
      expect(paths).toContain("README.md")
      expect(paths).toContain("new.txt")
      expect(snapshot()).toEqual(before)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
