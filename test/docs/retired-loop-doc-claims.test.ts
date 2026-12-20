/**
 * The published current docs must not present retired goal or judge-driven-loop names as live
 * config or behavior. Historical mentions are allowed only in docs/changelog.html, docs/judge-flow.md
 * (a marked retirement record), specs/archive/workstreams.md and SPEC.md's later workstream log,
 * which are deliberately outside this scan. SPEC.md is read only through its live region
 * (intro and acceptance criteria, before the first workstream section); its workstream log is
 * historical by design.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

const spec = read("SPEC.md")
// The live region is the intro plus the acceptance criteria; Workstream A onwards is history.
const specCurrent = spec.split("## Workstream A")[0] ?? ""

const CURRENT_DOCS: Readonly<Record<string, string>> = {
  "README.md": read("README.md"),
  "docs/config.html": read("docs/config.html"),
  "docs/install.html": read("docs/install.html"),
  "docs/runtime.html": read("docs/runtime.html"),
  "SPEC.md (current region)": specCurrent,
}

const RETIRED_CLAIMS = [
  "maxLoops",
  "packages/loop",
  "(term)",
  "compactOnLoopIteration",
  "maxLoopSummaryTokens",
  "LOOP_COMPLETE",
  "loop-planner",
  "OPENCODE_GOAL_COMPACT_ON_LOOP_ITERATION",
  // The goal runtime and its options are retired too: a current page must not offer them as config.
  "evaluator.consensus",
  "evaluator.verifyCommand",
  "checkinMinutes",
  "maxTurns",
  "pauseCause",
  "stallTurns",
  "systemReminder",
] as const

describe("retired loop claims absent from current docs", () => {
  test("the scan is non-vacuous: every current doc has body text and SPEC is cut before its history", () => {
    for (const [name, text] of Object.entries(CURRENT_DOCS)) {
      expect(text.length, `${name} must be readable`).toBeGreaterThan(200)
    }
    expect(specCurrent.length).toBeLessThan(spec.length)
    expect(spec).toContain("## Acceptance criteria")
  })

  test("no current doc presents a retired config key, sentinel or planner as live behavior", () => {
    for (const [name, text] of Object.entries(CURRENT_DOCS)) {
      for (const claim of RETIRED_CLAIMS) {
        expect(text.includes(claim), `${name} still presents ${claim}`).toBe(false)
      }
    }
  })

  test("the retired loop surface is no longer documented as live, while the host's /goal is named", () => {
    expect(CURRENT_DOCS["README.md"]).not.toContain("queue-driven loop")
    expect(CURRENT_DOCS["README.md"]).not.toContain("maxLoops")
    expect(CURRENT_DOCS["docs/config.html"]).not.toContain("<code>maxLoops</code>")
    expect(CURRENT_DOCS["docs/install.html"]).not.toContain("maxLoops")
    expect(CURRENT_DOCS["SPEC.md (current region)"]).toContain("native `/goal`")
  })

  test("the live spec describes scaffold git initialization and its opt-out", () => {
    expect(specCurrent).toContain("GOAL_LOOP_NO_GIT_INIT=1")
    expect(specCurrent).toContain("initial commit")
    expect(specCurrent).toContain("`dev` branch")
    expect(specCurrent).not.toContain("never mutates a repository with git")
  })
})

// The same rule for the startup scaffold: the published pages must not present the retired
// marker-gated coordinator seeding or an opt-out-only runtime-only non-git setup as live. The shipped
// behavior is pinned by test/coordinator/bootstrap.test.ts (a fresh folder gets a repository, first
// commit and dev branch; GOAL_LOOP_NO_GIT_INIT preserves the runtime-only startup).
const SCAFFOLD_DOCS: Readonly<Record<string, string>> = {
  "docs/core.html": read("docs/core.html"),
  "docs/index.html": read("docs/index.html"),
  "docs/install.html": read("docs/install.html"),
}

const RETIRED_SCAFFOLD_CLAIMS = [
  "already carry a coordinator marker",
  "never converts it into a coordinator repo",
  "degrades to runtime-only setup",
] as const

describe("retired startup-scaffold claims absent from current docs", () => {
  test("the scaffold scan is non-vacuous: every current doc is readable", () => {
    for (const [name, text] of Object.entries(SCAFFOLD_DOCS)) {
      expect(text.length, `${name} must be readable`).toBeGreaterThan(200)
    }
  })

  test("no current doc presents the retired marker-gated or runtime-only scaffold", () => {
    for (const [name, text] of Object.entries(SCAFFOLD_DOCS)) {
      for (const claim of RETIRED_SCAFFOLD_CLAIMS) {
        expect(text.includes(claim), `${name} still presents "${claim}"`).toBe(false)
      }
    }
  })

  test("the shipped scaffold is still described", () => {
    expect(SCAFFOLD_DOCS["docs/core.html"]).toContain("in every repo")
    expect(SCAFFOLD_DOCS["docs/index.html"]).toContain("in every repo")
    expect(SCAFFOLD_DOCS["docs/install.html"]).toContain("same docs blueprint")
  })
})

// SPEC's historical workstream follow-up list presented env `GOAL_LOOP_VERIFY_COMMAND` and
// goal-declared `verify:` commands as bash-c-only strings after the JSON argv form shipped for
// both (`parseVerifyCommand` in src/core/foundation/config.ts; pinned in test/core/config.test.ts
// and test/core/verify-matrix-goal-declared.test.ts). The whole-SPEC scan stays deliberately
// narrow — one exact retired clause — unlike the current-region cut above.
const RETIRED_VERIFY_ARGV_CLAIM = "remain `bash -c` strings"

describe("retired verify-argv claim absent from SPEC.md", () => {
  test("SPEC does not present env/goal-declared verify commands as bash-c-only", () => {
    expect(spec.length).toBeGreaterThan(200)
    expect(spec.includes(RETIRED_VERIFY_ARGV_CLAIM), "SPEC still presents shipped verify argv as future work").toBe(false)
  })

  test("the shipped JSON argv form is still described", () => {
    expect(spec).toContain("JSON string-array argv")
  })
})

// The spawn-based e2e runner was retired: `script/release/e2e.ts` is gone and package.json
// carries no `e2e` script (test/release/e2e.test.ts guards both). Its pure helpers stay in
// `e2e-lib.ts`, so current docs must not advertise the deleted executable as runnable.
const E2E_DOCS: Readonly<Record<string, string>> = {
  "README.md": read("README.md"),
  "CONTRIBUTING.md": read("CONTRIBUTING.md"),
  "script/README.md": read("script/README.md"),
  "AGENTS.md": read("AGENTS.md"),
}

const RETIRED_E2E_CLAIMS = ["bun run e2e", "`e2e.ts`"] as const

describe("retired e2e runner absent from current docs", () => {
  test("the tree carries the helpers but neither the runner nor its package script", () => {
    expect(existsSync(join(ROOT, "script/release/e2e.ts"))).toBe(false)
    expect(existsSync(join(ROOT, "script/release/e2e-lib.ts"))).toBe(true)
    const pkg = JSON.parse(read("package.json")) as { scripts?: Record<string, string> }
    expect(pkg.scripts?.e2e).toBeUndefined()
  })

  test("no current doc advertises the retired e2e runner", () => {
    for (const [name, text] of Object.entries(E2E_DOCS)) {
      for (const claim of RETIRED_E2E_CLAIMS) {
        expect(text.includes(claim), `${name} still advertises ${claim}`).toBe(false)
      }
    }
  })
})

// The host-level foreground config reader is retired too (test/agents/config.test.ts):
// `opencode.json.example` must not keep offering `subagent.background` / `shell.background`.
describe("retired host background keys absent from the example config", () => {
  test("opencode.json.example documents no background key", () => {
    const example = read("opencode.json.example")
    expect(example.includes('"background"'), "opencode.json.example still documents a background key").toBe(false)
  })
})

// The belt's tree read is the fallback for a project with no checks at all: `beltStepsFor`
// (src/plugin/goal-loop/work-belt.ts) pushes tree/history only when the candidate list is
// empty, pinned by test/plugin/work-loop.test.ts. The docs used to list it after the checks.
describe("belt tree-read docs describe the fallback", () => {
  test("no doc presents the tree read as the step after the checks", () => {
    for (const path of ["README.md", "GLOSSARY.md", "docs/runtime.html"]) {
      expect(read(path).includes("then a tree read"), `${path} still promises a tree read after the checks`).toBe(false)
    }
  })
})

// SPEC's "Verification notes" section is current truth (the gates as they exist now), not the
// historical workstream log: every module path it cites must exist on disk. A retired module
// cited as live (src/core/evidence/verify-matrix.ts was one) sends a reader to code that is gone.
const specVerificationNotes = spec.split("## Verification notes")[1]?.split("## Recent workstreams")[0] ?? ""
// A bare `file.ts` is a placeholder for a line citation, not a module: real citations carry a directory.
const modulePathsIn = (text: string): string[] =>
  [...text.matchAll(/[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|sh)\b/g)].map((match) => match[0]).filter((path) => path.includes("/"))
const citedModulePaths = modulePathsIn(specVerificationNotes)

describe("SPEC verification notes cite only existing modules", () => {
  test("the region is readable and carries citations", () => {
    expect(specVerificationNotes.length).toBeGreaterThan(200)
    expect(citedModulePaths.length).toBeGreaterThan(3)
  })

  test("every cited module exists", () => {
    for (const path of citedModulePaths) expect(existsSync(join(ROOT, path)), `SPEC cites missing ${path}`).toBe(true)
  })
})

// The acceptance criteria are the live contract too, not the historical workstream log: a module
// path cited there must exist on disk, or the spec promises code that is gone.
const specAcceptanceCriteria = spec.split("## Acceptance criteria")[1]?.split("## Workstream A")[0] ?? ""
const acceptanceModulePaths = modulePathsIn(specAcceptanceCriteria)

describe("SPEC acceptance criteria cite only existing modules", () => {
  test("the region is readable and carries citations", () => {
    expect(specAcceptanceCriteria.length).toBeGreaterThan(200)
    expect(acceptanceModulePaths.length).toBeGreaterThan(3)
  })

  test("every cited module exists", () => {
    for (const path of acceptanceModulePaths) expect(existsSync(join(ROOT, path)), `SPEC cites missing ${path}`).toBe(true)
  })
})

// Submitting no longer parks the worker on a standby record: test/plugin/setup.test.ts pins
// that a completed submit creates none and schedules no merge wake. The watcher honours and
// retires legacy standby records, and a delivered wake is kept as a durable merge obligation
// (src/plugin/hooks/standby.ts · collectObligationWakes). docs/runtime.html used to say the
// watcher registers a standby record for each of the session's leases.
describe("standby docs describe the merge obligation", () => {
  test("no current doc claims standby records are registered per lease", () => {
    const runtime = read("docs/runtime.html")
    expect(runtime.includes("registers a standby record for each of this session's leases"), "docs/runtime.html still claims standby registration").toBe(false)
    expect(runtime).toContain("durable merge obligation")
  })
})

// The docs site's assistant is a published front door too: its static prompts invite the
// questions a reader will ask, so they must name only surfaces that still exist. `/loop` was
// goal-loop's queue-driven loop command (packages/loop is deleted; test/plugin/loop-retired-*
// guards its absence), while the host's native `/goal` stays a valid topic.
describe("the docs assistant advertises only live surfaces", () => {
  const assistant = read("docs/assistant.js")

  test("the scan is non-vacuous: the assistant script is readable", () => {
    expect(assistant.length).toBeGreaterThan(200)
  })

  test("its prompts do not invite the retired /loop", () => {
    expect(assistant.includes("/loop"), "docs/assistant.js still advertises the retired /loop").toBe(false)
  })

  test("they still name the host's native /goal", () => {
    expect(assistant.includes("/goal")).toBe(true)
  })
})
