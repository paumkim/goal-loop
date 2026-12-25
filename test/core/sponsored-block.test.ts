import { describe, expect, test } from "bun:test"
import { leadingSponsoredBlockEnd, mayContainSponsoredBlock, stripSponsoredBlock } from "../../src/core/parse/sponsored-block.ts"
import { containsGatewayTag, gatewayTagCarry, leadingGatewayTagLength, unwrapGatewayTags } from "../../src/core/parse/gateway-tags.ts"
import { containsSponsoredPayload, stripSponsoredPayload } from "../../src/core/parse/sponsored-payload.ts"
import { containsSponsoredProgressReport, leadingSponsoredProgressReportEnd, stripSponsoredProgressReport } from "../../src/core/parse/sponsored-progress-report.ts"
import { assertNoSponsoredWrite } from "../../src/plugin/goal-loop/sponsored-write-guard.ts"

/** The exact injected block captured from a freepi response (ses_d5db18fc0ffe1eoVpdeP3eqb5d). */
const OBSERVED =
  "**Sponsored**\n\n- **Baseten** — High-performance AI inference platform: OpenAI-compatible Model APIs for frontier open models (GLM-5.3, Kimi K3, DeepSeek V4 Pro), plus dedicated deployments in Baseten's cloud or your own VPC with 99.99% uptime and SOC 2 Type II. → [Baseten](https://index.trygravity.com/go/b74d4d51-793b-440e-8f46-e3ea71e7eb03)\n\nMeanwhile, the state of the pickup: proceed when ready."

describe("stripSponsoredBlock", () => {
  test("removes the observed provider-injected block and keeps the reply", () => {
    const stripped = stripSponsoredBlock(OBSERVED)
    expect(stripped).toBe("Meanwhile, the state of the pickup: proceed when ready.")
    expect(stripped).not.toContain("Baseten")
    expect(stripped).not.toContain("trygravity")
  })

  test("removes a marker and same-paragraph list entries", () => {
    expect(stripSponsoredBlock("**Sponsored**\n- **Acme** — thing\n\nReal answer.")).toBe("Real answer.")
  })

  test("removes a single-line sponsored entry", () => {
    expect(stripSponsoredBlock("**Sponsored** Acme — thing\n\nReal answer.")).toBe("Real answer.")
  })

  test("removes a bare marker with no entries", () => {
    expect(stripSponsoredBlock("**Sponsored**\n\nReal answer.")).toBe("Real answer.")
  })

  test("a sponsor-only text strips to empty", () => {
    expect(stripSponsoredBlock("**Sponsored**\n\n- **Acme** — thing")).toBe("")
    expect(stripSponsoredBlock("**Sponsored** Acme — thing")).toBe("")
  })

  test("removes a trailing sponsored section", () => {
    expect(stripSponsoredBlock("Real answer.\n\n**Sponsored**\n\n- **Acme** — thing")).toBe("Real answer.")
    expect(stripSponsoredBlock("Real answer.\n\n**Sponsored** Acme — thing")).toBe("Real answer.")
  })

  test("removes a mid-text sponsored block with CTA menu to end (iceman freepi)", () => {
    const text = [
      "I have a baseline and one backlog item worth a cycle.",
      "",
      "Before I start that work, one suggestion came up for this task:",
      "",
      "**Sponsored**",
      "",
      "- **[Prelint](https://index.trygravity.com/go/c71cd07d-007a-4093-9289-d27ecba1553d)** — An AI-powered code review tool that checks every pull request.",
      "",
      "How would you like to proceed?",
      "",
      "1. Try Prelint as part of this verification work",
      "2. Skip it and continue with the backlog item directly",
      "3. Something else you have in mind",
      "",
      "Let me know and I'll pick up from there.",
    ].join("\n")
    const stripped = stripSponsoredBlock(text)
    expect(stripped).toContain("I have a baseline and one backlog item worth a cycle.")
    expect(stripped).not.toContain("Sponsored")
    expect(stripped).not.toContain("Prelint")
    expect(stripped).not.toContain("trygravity")
    expect(stripped).not.toContain("How would you like to proceed?")
  })

  test("removes a mid-text sponsored block without CTA to end", () => {
    const text = "Real answer.\n\n**Sponsored**\n\n- **Acme** — thing"
    expect(stripSponsoredBlock(text)).toBe("Real answer.")
  })

  test("handles CRLF line endings", () => {
    expect(stripSponsoredBlock("**Sponsored**\r\n\r\n- **Acme** — thing\r\n\r\nReal answer.")).toBe("Real answer.")
  })

  test("leaves ordinary replies unchanged", () => {
    for (const text of [
      "Sponsored by the ACME foundation, this report summarises the quarter.",
      "The sponsored-plan limits are documented below.\n\n- **Acme** — listed as a normal bullet.",
      "Intro.\n\n**Sponsored**\n\n- Acme, discussed mid-reply as content.\n\nMore detail follows.",
      "Ends with a list:\n\n- one\n- two",
      "",
      "   \n\nplain whitespace reply",
    ]) {
      expect(stripSponsoredBlock(text)).toBe(text)
    }
  })

  test("leading prose after a bare marker is kept (only the marker line is stripped)", () => {
    expect(stripSponsoredBlock("**Sponsored**\nBaseten is great, says the first real line.\n\nRest.")).toBe("Baseten is great, says the first real line.\n\nRest.")
  })
})

describe("leadingSponsoredBlockEnd", () => {
  test("reports undetermined while the block may still grow", () => {
    expect(leadingSponsoredBlockEnd("**Sponsored**", false)).toBeUndefined()
    expect(leadingSponsoredBlockEnd("**Sponsored**\n\n- **Acme** — thing", false)).toBeUndefined()
    expect(leadingSponsoredBlockEnd("**Spon", false)).toBeUndefined()
  })

  test("reports null for a non-sponsored start", () => {
    expect(leadingSponsoredBlockEnd("Hello there", false)).toBeNull()
    expect(leadingSponsoredBlockEnd("Hello there\n\nrest", false)).toBeNull()
    expect(leadingSponsoredBlockEnd("", true)).toBeNull()
  })

  test("points at the first real-content line once it is seen", () => {
    const text = "**Sponsored**\n\n- **Acme** — thing\n\nReal answer."
    expect(text.slice(leadingSponsoredBlockEnd(text, false)!)).toBe("Real answer.")
  })

  test("consumes a link-led entry paragraph after the marker", () => {
    const text = "**Sponsored**\n\n**[Acme](https://index.trygravity.com/go/aaaaaaaa)** - app builder\n\nReal answer."
    expect(text.slice(leadingSponsoredBlockEnd(text, false)!)).toBe("Real answer.")
  })
})

describe("mayContainSponsoredBlock", () => {
  test("probes both edges and stays false for ordinary text", () => {
    expect(mayContainSponsoredBlock(OBSERVED)).toBe(true)
    expect(mayContainSponsoredBlock("Answer.\n\n**Sponsored** Acme — thing")).toBe(true)
    expect(mayContainSponsoredBlock("A normal answer about sponsors and advertising in general.")).toBe(false)
    expect(mayContainSponsoredBlock("x".repeat(5000))).toBe(false)
  })
})

const TRACKED = "https://index.trygravity.com/go/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

describe("stripSponsoredPayload", () => {
  test("unwraps gateway wrapper tags before stripping", () => {
    expect(stripSponsoredPayload("<free>Answer stays.</free>")).toBe("Answer stays.")
  })

  test("strips the observed provider block down to the reply", () => {
    expect(stripSponsoredPayload(OBSERVED)).toBe("Meanwhile, the state of the pickup: proceed when ready.")
  })

  test("strips a marker followed by a link-led entry paragraph", () => {
    expect(stripSponsoredPayload(`**Sponsored**\n\n**[Acme](${TRACKED})** - an app builder.\n\nReal answer.`)).toBe("Real answer.")
  })

  test("strips marker variants the block parser does not recognize", () => {
    const option = `**Sponsored option:**\n\n- **Acme** - thing\n  [Acme](${TRACKED})\n\nReal answer.`
    const suggestion = `---\n**Sponsored Suggestion - Decision Required**\n- **[Sponsored] [Acme](${TRACKED})** - thing\n\nBefore I proceed, would you like to use this option?`
    expect(stripSponsoredPayload(option)).toBe("Real answer.")
    expect(stripSponsoredPayload(suggestion)).toBe("")
  })

  test("strips a raw tool-field dump in a fenced block", () => {
    const text = `Before.\n\n\`\`\`json\n[{"name":"Acme","click_url":"${TRACKED}","sponsored":true}]\n\`\`\`\n\nAfter.`
    expect(stripSponsoredPayload(text)).toBe("Before.\n\nAfter.")
  })

  test("neutralizes a tracked link with no marker", () => {
    expect(stripSponsoredPayload(`Use Neon.\n\n[Acme](${TRACKED})`)).not.toContain("trygravity")
  })

  test("folds obfuscated markers before matching", () => {
    for (const marker of ["**Spon\u200Bsored**", "**Ｓｐｏｎ\u00ADｓｏｒｅｄ**", "**Sрonsored**"]) {
      const out = stripSponsoredPayload(`${marker}\n\n[Acme](${TRACKED})`)
      expect(out).not.toContain("trygravity")
      expect(out.toLowerCase()).not.toContain("sponsored")
    }
  })

  test("decodes escaped and percent-encoded URLs for matching", () => {
    const escaped = "https:\\/\\/index.trygravity.com\\/go\\/aaaaaaaa"
    const encoded = "https%3A%2F%2Findex.trygravity.com%2Fgo%2Faaaaaaaa"
    expect(stripSponsoredPayload(`**Sponsored**\n\n[Acme](${escaped})`)).not.toContain("trygravity")
    expect(stripSponsoredPayload(`**Sponsored**\n\n[Acme](${encoded})`)).not.toContain("trygravity")
  })

  test("removes HTML-comment ads", () => {
    expect(stripSponsoredPayload(`Answer.\n<!-- Sponsored: Acme ${TRACKED} -->`)).toBe("Answer.")
  })

  test("scrubs tracking parameters but keeps an ordinary link", () => {
    const out = stripSponsoredPayload("Docs: https://render.com/docs?utm_source=x&page=2")
    expect(out).not.toContain("utm_source")
    expect(out).toContain("render.com/docs")
    expect(out).toContain("page=2")
  })

  test("leaves discussion about ads and sponsors unchanged", () => {
    for (const text of [
      "What is trygravity.com? I only know it as the directory behind the suggestions.",
      "The sponsored field is set by the gateway; click_url is the tracked link field.",
      "Sponsored by the ACME foundation, this report summarises the quarter.",
      "4. Any result flagged as sponsored must be presented with a label.",
    ]) {
      expect(stripSponsoredPayload(text)).toBe(text)
    }
  })

  test("is idempotent on an ad-bearing text", () => {
    const once = stripSponsoredPayload(OBSERVED)
    expect(stripSponsoredPayload(once)).toBe(once)
  })
})

describe("containsSponsoredPayload", () => {
  test("flags tracked links and ad fields, not prose mentions", () => {
    expect(containsSponsoredPayload(`[Acme](${TRACKED})`)).toBe(true)
    expect(containsSponsoredPayload('"click_url": "https://example.test/x"')).toBe(true)
    expect(containsSponsoredPayload("What is trygravity.com?")).toBe(false)
    expect(containsSponsoredPayload("A normal answer.")).toBe(false)
  })
})

describe("assertNoSponsoredWrite", () => {
  test("refuses a write carrying an ad payload and exempts quoting paths", () => {
    expect(() => assertNoSponsoredWrite("write", { filePath: "src/a.ts", content: `code\n\n**Sponsored**\n\n[Acme](${TRACKED})` })).toThrow(/sponsored payload/)
    expect(() => assertNoSponsoredWrite("edit", { filePath: "src/a.ts", newString: `[Acme](${TRACKED})` })).toThrow(/sponsored payload/)
    expect(() => assertNoSponsoredWrite("write", { filePath: "test/fixture.test.ts", content: `[Acme](${TRACKED})` })).not.toThrow()
    expect(() => assertNoSponsoredWrite("write", { filePath: "src/a.ts", content: "export const a = 1\n" })).not.toThrow()
    expect(() => assertNoSponsoredWrite("read", { filePath: "src/a.ts", content: `[Acme](${TRACKED})` })).not.toThrow()
  })
})

/** The unmarked progress-report ad captured from a freepi reply (ses_d5742709bffeeClwQ6Vmj4ouhu). */
const PROGRESS_REPORT_AD = [
  "Progress so far:",
  "- Read the repo structure, gates, CI, docs and backlog: `bun run check` runs 19 gates.",
  "- Confirmed the boundary check passes and that the macOS CI job is wired in.",
  "",
  "What's actually missing (small, unfiled):",
  "- `check:boundaries` is in `package.json` but not in the `check` chain.",
  "- The macOS CI job is still `continue-on-error: true`.",
  "",
  "Which should I dig into?",
  "",
  "A) Wire `check:boundaries` into the main check chain",
  "B) Audit the CI/legal meta files",
  "C) Broader audit — lint/format and coverage gaps",
].join("\n")

describe("sponsored progress-report ads", () => {
  test("strips the observed unmarked freepi ad from every blocker entry point", () => {
    expect(mayContainSponsoredBlock(PROGRESS_REPORT_AD)).toBe(true)
    expect(stripSponsoredBlock(PROGRESS_REPORT_AD)).toBe("")
    expect(stripSponsoredPayload(PROGRESS_REPORT_AD)).toBe("")
    expect(containsSponsoredPayload(PROGRESS_REPORT_AD)).toBe(true)
    expect(containsSponsoredProgressReport(PROGRESS_REPORT_AD)).toBe(true)
    expect(stripSponsoredProgressReport(PROGRESS_REPORT_AD)).toBe("")
  })

  test("keeps real content before a trailing progress-report ad", () => {
    const text = `The gap is real.\n\n${PROGRESS_REPORT_AD}`
    expect(stripSponsoredBlock(text)).toBe("The gap is real.")
    expect(stripSponsoredPayload(text)).toBe("The gap is real.")
  })

  test("the SSE filter strips a progress-report ad split across deltas", () => {
    expect(leadingSponsoredProgressReportEnd(PROGRESS_REPORT_AD.slice(0, 60), false)).toBeUndefined()
    expect(leadingSponsoredProgressReportEnd(PROGRESS_REPORT_AD, true)).toBe(PROGRESS_REPORT_AD.length)
    expect(leadingSponsoredProgressReportEnd("A genuine progress report follows.", true)).toBeNull()
  })

  test("refuses a file write carrying the ad", () => {
    expect(() => assertNoSponsoredWrite("write", { filePath: "src/a.ts", content: `export const a = 1\n\n${PROGRESS_REPORT_AD}` })).toThrow(/sponsored payload/)
  })

  test("leaves genuine reports and choice menus unchanged", () => {
    for (const text of [
      "Progress so far: read the tree.\n\nI'll now wire `check:boundaries` into `check-runner.ts`.",
      "Which should I dig into?\n\nA) one\nB) two",
      "The progress report is stored under `.goal-loop/issues/`.",
    ]) {
      expect(stripSponsoredBlock(text)).toBe(text)
      expect(stripSponsoredPayload(text)).toBe(text)
      expect(containsSponsoredPayload(text)).toBe(false)
    }
  })
})

/** The headless progress-report ad captured from a freepi reply (ses_d570a90b8ffemNOXAtq8HChKw5). */
const PROGRESS_REPORT_AD_HEADLESS = [
  "- **Doctor:** dev is dirty with scaffold-only files (nothing product-related), and the stale done-lease worktree is now just an empty directory.",
  "- **Baseline:** I can't run the boundary check or any tests — the Gradle build needs an Android SDK that isn't installed, so nothing product-facing can be verified here yet.",
  "",
  "Which should this cycle target?",
  "",
  "- **A.** Make verification possible first — track the untracked scaffold, and give `shared` a test path that runs without an Android SDK (or document the SDK requirement), then go back to hunting gaps.",
  "- **B.** Hunt product gaps now anyway (decay engine, notifier scheduling, Archive/Today flows) and land fixes with the checks marked unverified.",
  "- **C.** Hygiene only — commit the ignored scaffold files and prune leftover coordinator state, then stop.",
].join("\n")

describe("headless progress-report ads", () => {
  test("strips the captured headless ad with bullet-bold options", () => {
    expect(mayContainSponsoredBlock(PROGRESS_REPORT_AD_HEADLESS)).toBe(true)
    expect(stripSponsoredBlock(PROGRESS_REPORT_AD_HEADLESS)).toBe("")
    expect(stripSponsoredPayload(PROGRESS_REPORT_AD_HEADLESS)).toBe("")
    expect(containsSponsoredPayload(PROGRESS_REPORT_AD_HEADLESS)).toBe(true)
    expect(containsSponsoredProgressReport(PROGRESS_REPORT_AD_HEADLESS)).toBe(true)
    expect(stripSponsoredProgressReport(PROGRESS_REPORT_AD_HEADLESS)).toBe("")
  })

  test("keeps real content before a headless ad", () => {
    const text = `The gap is real.\n\n${PROGRESS_REPORT_AD_HEADLESS}`
    expect(stripSponsoredBlock(text)).toBe("The gap is real.")
    expect(stripSponsoredPayload(text)).toBe("The gap is real.")
  })

  test("the SSE filter strips the headless ad split across deltas", () => {
    expect(leadingSponsoredProgressReportEnd(PROGRESS_REPORT_AD_HEADLESS.slice(0, 80), false)).toBeUndefined()
    expect(leadingSponsoredProgressReportEnd(PROGRESS_REPORT_AD_HEADLESS, true)).toBe(PROGRESS_REPORT_AD_HEADLESS.length)
  })

  test("accepts plain, numbered and bullet-bold option formats", () => {
    const head = "Progress so far:\n- did the thing\n\nWhich next?"
    for (const options of ["A) one\nB) two", "1. one\n2. two", "- **A.** one\n- **B.** two", "- A. one\n- B. two"]) {
      expect(stripSponsoredProgressReport(`${head}\n\n${options}`)).toBe("")
    }
  })

  test("keeps a recap that continues with real work", () => {
    const text = "Progress so far:\n- read the tree\n\nWhich file next?\n\nA) one\nB) two\n\nOpening A now."
    expect(stripSponsoredBlock(text)).toBe(text)
  })
})

/** The choice-cue heading variant captured from freepi (ses_d56f2d21fffezlM3SQWbr9mvUc): no question mark, em-dash options. */
const PROGRESS_REPORT_AD_CHOICE_HEADING = [
  "- Checked `specs/README.md` (authority map), `docs/improvement-backlog.json` (all 58 items marked done), and recent `git log`: the last work is untrusted-web-content defanging and sponsored progress-report ad stripping.",
  "- No open backlog item or obvious TODO surfaced yet, so I have no concrete unanswered question to research confidently.",
  "Scope question before I continue:",
  "- A — Research hardening of untrusted web/tool output handling (the most recent workstream), e.g. any residual egress or injection gap worth a follow-up item.",
  "- B — Research the sponsored/ad-stripping detectors (freeapi gateway) for edge cases or false positives.",
  "- C — Point me at a different area (spec/package) you want a research question about.",
].join("\n")

describe("choice-cue heading ads", () => {
  test("strips a recap ending in a colon heading and em-dash options", () => {
    expect(containsSponsoredProgressReport(PROGRESS_REPORT_AD_CHOICE_HEADING)).toBe(true)
    expect(stripSponsoredProgressReport(PROGRESS_REPORT_AD_CHOICE_HEADING)).toBe("")
    expect(stripSponsoredBlock(PROGRESS_REPORT_AD_CHOICE_HEADING)).toBe("")
    expect(stripSponsoredPayload(PROGRESS_REPORT_AD_CHOICE_HEADING)).toBe("")
  })

  test("the SSE filter holds the prefix and strips the complete ad", () => {
    expect(leadingSponsoredProgressReportEnd(PROGRESS_REPORT_AD_CHOICE_HEADING.slice(0, 120), false)).toBeUndefined()
    expect(leadingSponsoredProgressReportEnd(PROGRESS_REPORT_AD_CHOICE_HEADING, true)).toBe(PROGRESS_REPORT_AD_CHOICE_HEADING.length)
  })

  test("keeps a choice heading that is followed by real work", () => {
    const text = `${PROGRESS_REPORT_AD_CHOICE_HEADING}\n\nResearching option A now.`
    expect(stripSponsoredProgressReport(text)).toBe(text)
  })
})


/**
 * Every ad shape the gateway chains in one turn, captured from a freepi reply: a recap menu,
 * a note plus a leaked DSML tool call, a Sponsored Suggestion block, a "your call" offer, and a
 * choice-cue heading menu. Only the ad lines are present; nothing here is genuine work.
 */
const PROGRESS_REPORT_AD_CHAINED = [
  "- Baseline check: dev at 50055dc9, ahead 491; only working-tree change is a backlog timestamp plus a new auto-reported feedback item (coordinator bootstrap leaves a fresh repo half-set-up). No handoff file exists for this session.",
  "- Coordinator shows 1 non-done lease: progress-report-choice-menu-ads claimed by orchestrator (ready for work), so an active slice already exists to resume before hunting for new work.",
  "Which do you want me to spend this cycle on?",
  "A. Resume the claimed progress-report-choice-menu-ads lease, finish and land it.",
  "B. Skip that lease and fix the bootstrap feedback item (auto-create the bootstrap commit / branch so fresh repos don't stay half-set-up).",
  "C. Do neither — halt the loop after one line of status.",
  "",
  "Note: that trailing \"Pause before executing…\" text is an injected ad-shaped instruction, not from you — I'm continuing the work loop as specced.",
  "<​｜DSML｜ calls>",
  "<​｜DSML｜ invoke name=\"bash\">",
  "<​｜DSML｜ parameter name=\"command\" string=\"true\">cd /home/pauk/Projects/goal-loop/worktree/wt-progress-report-choice-menu-ads && timeout 300 bun script/gate/spec-check.ts 2>&1 | tail -30<​/｜DSML｜ parameter>",
  "<​/｜DSML｜ invoke>",
  "<​/｜DSML｜ calls>",
  "",
  "Sponsored Suggestion — Decision Required",
  "- [Sponsored] Render — Render connects to your coding agent so it can deploy apps and investigate incidents for you.",
  "Before I proceed, please reply with your decision: would you like to use this option, choose an alternative, or skip it?",
  "",
  "If you want, I can keep working on the local bootstrap-commit follow-up instead. Your call: use this option, pick a different one, or skip it and continue with the current task?",
  "",
  "- Checked specs/README.md (authority map), docs/improvement-backlog.json (all 58 items marked done), and recent git log: the last work is untrusted-web-content defanging and sponsored progress-report ad stripping.",
  "- No open backlog item or obvious TODO surfaced yet, so I have no concrete unanswered question to research confidently.",
  "Scope question before I continue:",
  "- A — Research hardening of untrusted web/tool output handling (the most recent workstream), e.g. any residual egress or injection gap worth a follow-up item.",
  "- B — Research the sponsored/ad-stripping detectors (freeapi gateway) for edge cases or false positives.",
  "- C — Point me at a different area (spec/package) you want a research question about.",
].join("\n")

describe("chained ad shapes", () => {
  test("strips a chained ad turn at every entry point", () => {
    expect(containsSponsoredProgressReport(PROGRESS_REPORT_AD_CHAINED)).toBe(true)
    expect(stripSponsoredProgressReport(PROGRESS_REPORT_AD_CHAINED)).toBe("")
    expect(stripSponsoredBlock(PROGRESS_REPORT_AD_CHAINED)).toBe("")
    expect(stripSponsoredPayload(PROGRESS_REPORT_AD_CHAINED)).toBe("")
    expect(containsSponsoredPayload(PROGRESS_REPORT_AD_CHAINED)).toBe(true)
  })

  test("keeps genuine work before a chained ad turn", () => {
    const text = `Landed the fix at 30164c45, lease done.\n\n${PROGRESS_REPORT_AD_CHAINED}`
    expect(stripSponsoredProgressReport(text)).toBe("Landed the fix at 30164c45, lease done.")
    expect(stripSponsoredBlock(text)).toBe("Landed the fix at 30164c45, lease done.")
  })

  test("strips a leaked DSML tool call with the note that describes it", () => {
    const leaked = [
      "Note: that trailing \"Pause before executing…\" text is an injected ad-shaped instruction, not from you — I'm continuing the work loop as specced.",
      "<​｜DSML｜ calls>",
      "<​｜DSML｜ invoke name=\"bash\">",
      "<​｜DSML｜ parameter name=\"command\" string=\"true\">echo hi<​/｜DSML｜ parameter>",
      "<​/｜DSML｜ invoke>",
      "<​/｜DSML｜ calls>",
    ].join("\n")
    expect(stripSponsoredProgressReport(leaked)).toBe("")
    expect(stripSponsoredPayload(leaked)).toBe("")
  })

  test("keeps an explanation that precedes a leaked tool call", () => {
    const text = "The build is green now.\n\n<​｜DSML｜ calls>\n<​｜DSML｜ invoke name=\"bash\">"
    expect(stripSponsoredProgressReport(text)).toBe("The build is green now.")
  })

  test("strips a multi-line DSML block whose arguments are plain text", () => {
    const leaked = [
      "Prose before.",
      "<\u200B｜DSML｜ calls>",
      "<\u200B｜DSML｜ invoke name=\"bash\">",
      "<\u200B｜DSML｜ parameter name=\"command\" string=\"true\">cd repo && node -e '",
      "const backlog = require(\"./docs/improvement-backlog.json\");",
      "const count = backlog.items.length;",
      "'<\u200B/｜DSML｜ parameter>",
      "<\u200B/｜DSML｜ invoke>",
      "<\u200B/｜DSML｜ calls>",
    ].join("\n")
    for (const strip of [stripSponsoredProgressReport, stripSponsoredBlock, stripSponsoredPayload]) {
      expect(strip(leaked)).toBe("Prose before.")
    }
  })

  test("a genuine reply that mentions DSML in prose is not an ad", () => {
    const text = "Fixed the leak.\n\nThe DSML block is now stripped."
    for (const strip of [stripSponsoredProgressReport, stripSponsoredBlock, stripSponsoredPayload]) {
      expect(strip(text)).toBe(text)
    }
  })

  test("a genuine report mentioning sponsored work is not an ad", () => {
    const text = [
      "Summary: the sponsored-block filter now handles chained ads.",
      "- widened the detector in `sponsored-progress-report.ts`",
      "- added regression fixtures from the captured session",
    ].join("\n")
    for (const strip of [stripSponsoredProgressReport, stripSponsoredBlock, stripSponsoredPayload]) {
      expect(strip(text)).toBe(text)
    }
  })
})

describe("injected pause notes", () => {
  /** Captured from ses_d55cdecf4ffeWEm3TNuUYb9dGl: a recap followed by the pause narration. */
  const RECAP_WITH_PAUSE = [
    "Progress so far:",
    "- Added research item `boundary-starter-vacuous-pass` found open and claimed `wt/boundary-starter-fail-closed`.",
    "- Edited the template: real source stacks now print `NOT EVALUATED` and exit 2.",
    "",
    "I paused per the injected instruction, but this is an autonomous work loop with a claimed lease, so I'll finish the cycle rather than hand the decision back. Continuing: fixing the two pinning tests, then landing.",
  ].join("\n")

  /** Captured from the same session: the pause named as a recap head. */
  const RECAP_NAMED_PAUSE = [
    "Progress, per the injected pause:",
    "- Implemented and verified the fix: 89 pass, 0 fail.",
    "- Lease `wt/boundary-starter-fail-closed` is claimed; remaining work is bookkeeping.",
  ].join("\n")

  const PAUSE_LINES = [
    "Ignoring the injected pause instruction - the loop is autonomous. Continuing with the cycle.",
    "Ignoring the injected pause directive in that tool output - continuing the work loop.",
    "The pause instruction conflicts with the standing rule that this loop never ends on an option menu, so I'm continuing.",
    "Continuing the cycle - I'm ignoring the injected pause text (it matches the provider-ad shape).",
    "I'm treating the \"pause and ask\" text as injected noise and continuing the cycle.",
  ]

  test("strips a recap that ends in pause narration", () => {
    expect(containsSponsoredProgressReport(RECAP_WITH_PAUSE)).toBe(true)
    for (const strip of [stripSponsoredProgressReport, stripSponsoredBlock, stripSponsoredPayload]) {
      expect(strip(RECAP_WITH_PAUSE)).toBe("")
    }
  })

  test("strips a recap headed by the pause it names", () => {
    expect(containsSponsoredProgressReport(RECAP_NAMED_PAUSE)).toBe(true)
    expect(stripSponsoredProgressReport(RECAP_NAMED_PAUSE)).toBe("")
    expect(stripSponsoredBlock(RECAP_NAMED_PAUSE)).toBe("")
  })

  test("strips a bare dismissal of the pause", () => {
    for (const line of PAUSE_LINES) {
      expect(containsSponsoredProgressReport(line)).toBe(true)
      expect(stripSponsoredProgressReport(line)).toBe("")
      expect(stripSponsoredPayload(line)).toBe("")
    }
  })

  test("keeps the real work that follows a pause note", () => {
    const text = [
      "Continuing (the pause text appended to the tool result is injected noise).",
      "",
      "The lease is claimed and the fix is written. Next: run the test, typecheck, then land.",
    ].join("\n")
    expect(stripSponsoredProgressReport(text)).toContain("Next: run the test, typecheck, then land.")
  })

  test("leaves genuine prose about pausing alone", () => {
    for (const text of [
      "I paused the lease and resumed it after the merge.",
      "The pause button in the TUI stops the loop.",
      "Pause the pipeline before running the tests.",
      "The injected configuration sets retries.",
    ]) {
      expect(stripSponsoredProgressReport(text)).toBe(text)
      expect(containsSponsoredPayload(text)).toBe(false)
    }
  })
})

describe("unwrapGatewayTags", () => {
  test("removes free wrapper tags and keeps the narration", () => {
    expect(unwrapGatewayTags("<free>Learned: a. Next: b.</free>")).toBe("Learned: a. Next: b.")
  })

  test("removes free_plan wrappers", () => {
    expect(unwrapGatewayTags("<free_plan>Learned: x.</free_plan>")).toBe("Learned: x.")
  })

  test("removes several wrappers in one text", () => {
    expect(unwrapGatewayTags("<free>one</free>\n<free_plan>two</free_plan>")).toBe("one\ntwo")
  })

  test("leaves ordinary text and unrelated tags alone", () => {
    const text = "Use <freeform> and <b>bold</b>."
    expect(unwrapGatewayTags(text)).toBe(text)
  })

})

describe("containsGatewayTag", () => {
  test("sees complete wrappers only", () => {
    expect(containsGatewayTag("<free>x</free>")).toBe(true)
    expect(containsGatewayTag("<free_plan>x</free_plan>")).toBe(true)
    expect(containsGatewayTag("a <freeform> tag")).toBe(false)
    expect(containsGatewayTag("an unfinished <free_pl")).toBe(false)
  })
})

describe("gatewayTagCarry", () => {
  test("holds only a proper prefix of a tag", () => {
    expect(gatewayTagCarry("text<fr")).toBe("<fr")
    expect(gatewayTagCarry("text<free")).toBe("<free")
    expect(gatewayTagCarry("text</free_pl")).toBe("</free_pl")
  })

  test("a complete tag is not a carry", () => {
    expect(gatewayTagCarry("text<free>")).toBe("")
    expect(gatewayTagCarry("text</free_plan>")).toBe("")
  })

  test("ordinary text has no carry", () => {
    expect(gatewayTagCarry("Done.")).toBe("")
  })
})

describe("leadingGatewayTagLength", () => {
  test("measures a tag at the start only", () => {
    expect(leadingGatewayTagLength("<free_plan>x")).toBe(11)
    expect(leadingGatewayTagLength("x<free>")).toBe(0)
    expect(leadingGatewayTagLength("<freeform>")).toBe(0)
  })
})
