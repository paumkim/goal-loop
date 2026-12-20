import { describe, expect, test } from "bun:test"
import {
  classifyTodoCandidates,
  type ScannedTextFile,
} from "../../src/core/telemetry/todo-candidates.ts"
import { literalLineReasons } from "../../src/core/telemetry/todo-literal-scanner.ts"

const file = (path: string, text: string): ScannedTextFile => ({ path, text })

describe("classifyTodoCandidates", () => {
  test("counts raw marker matches before filtering but only emits actionable candidates", () => {
    const files = [
      file("src/runtime/worker.ts", [
        "export const start = () => {",
        "  // TODO: add retry logging for transient failures",
        "  // FIXME: narrow the timeout before release",
        "  const ticket = \".XXXXXX\"",
        "  // HACK: later",
        "}",
      ].join("\n")),
      file("SPEC.md", "// TODO: this is an append-only workstream label, not debt (XXXV, XXX)"),
      file("docs/changelog.html", "<!-- TODO: historical entry XXXVIII -->"),
      file("bun.lock", '"pkg": "sha512-XXXabcDEF+/=abcdefghijklmnopqrstuvwxyz"'),
      file("docs/audits/todo-audit.md", "TODO/FIXME/HACK/XXX are the four markers this task triages."),
    ]
    const result = classifyTodoCandidates(files)

    // Ten raw word-boundary markers across every supplied file: the "before" count precedes the
    // path exclusion (3 in src, 2 in SPEC, 1 in the changelog, 4 in the excluded audit definition).
    expect(result.beforeCount).toBe(10)
    expect(result.afterCount).toBe(2)
    expect(result.candidates.map((candidate) => candidate.marker)).toEqual(["TODO", "FIXME"])
    expect(result.candidates[0]).toMatchObject({
      id: "todo-src-runtime-worker-ts-2",
      path: "src/runtime/worker.ts",
      line: 2,
      payload: "add retry logging for transient failures",
    })
    expect(result.rejected.some((entry) => entry.reason === "no-payload")).toBe(true)
  })

  test("rejects workstream-label lines, hashes and one-word labels", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "// XXX: historical workstream label",
        "// TODO: XXXVII",
        "// HACK: ABCDEFabcdef0123456789+/=ABCDEFabcdef0123456789+/=",
        "// FIXME: later",
      ].join("\n")),
    ])
    expect(result.candidates).toEqual([])
    expect(result.rejected.map((entry) => entry.reason).sort()).toEqual([
      "no-payload",
      "no-payload",
      "workstream-label",
      "workstream-label",
    ])
  })

  test("accepts dash-delimited payloads and stable ids across CRLF files", () => {
    const result = classifyTodoCandidates([
      file("scripts/audit.ts", "// TODO - report before and after counts\r\n"),
    ])
    expect(result.candidates).toEqual([
      {
        id: "todo-scripts-audit-ts-1",
        marker: "TODO",
        path: "scripts/audit.ts",
        line: 1,
        payload: "report before and after counts",
      },
    ])
  })

  test("ignores lowercase status literals and marker-shaped template tokens", () => {
    const result = classifyTodoCandidates([
      file("src/plugin/commands/shared.ts", 'const status = "todo"; const tmp = ".XXXXXX"'),
    ])
    expect(result.beforeCount).toBe(0)
    expect(result.candidates).toEqual([])
  })

  test("counts a marker mid-sentence as raw but never as an actionable comment", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", "// the XXX token in this prose is a definition, not debt"),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates).toEqual([])
  })

  test("rejects markers inside a multi-line template literal as template-literal", () => {
    const result = classifyTodoCandidates([
      file("src/core/scaffold.ts", [
        "export function glossaryTemplate(): string {",
        "  return `# GLOSSARY",
        "",
        "<!-- TODO (empty project): replace the examples above with real terms. -->",
        "<!-- TODO: append new concepts here as they appear in this project. -->",
        "`",
        "}",
        "export function boundaryCheckTemplate(): string {",
        "  return `",
        "// TODO: run the real boundary check and exit on violations.",
        "`",
        "}",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(3)
    expect(result.candidates).toEqual([])
    expect(result.rejected).toEqual([
      { path: "src/core/scaffold.ts", line: 4, reason: "template-literal" },
      { path: "src/core/scaffold.ts", line: 5, reason: "template-literal" },
      { path: "src/core/scaffold.ts", line: 10, reason: "template-literal" },
    ])
  })

  test("keeps genuine markers before and after a template literal as candidates", () => {
    const result = classifyTodoCandidates([
      file("src/core/scaffold.ts", [
        "// TODO: genuine task before the template block here",
        "export const seededText = `",
        "<!-- TODO: append new concepts here as they appear in this project. -->",
        "`",
        "// TODO: genuine task after the template block here",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(3)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([1, 5])
    expect(result.rejected).toEqual([{ path: "src/core/scaffold.ts", line: 3, reason: "template-literal" }])
  })

  test("keeps interpolation code markers genuine but rejects nested template markers", () => {
    const result = classifyTodoCandidates([
      file("src/core/scaffold.ts", [
        "export const seededText = `",
        "${{",
        "  detail: 1,",
        "  // TODO: genuine interpolation task inside the expression",
        "}.detail}",
        "${`",
        "<!-- TODO: nested template content is still string data here -->",
        "`}",
        "`",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(2)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([4])
    expect(result.rejected).toEqual([{ path: "src/core/scaffold.ts", line: 7, reason: "template-literal" }])
  })

  test("an escaped backtick does not close the template literal", () => {
    const result = classifyTodoCandidates([
      file("src/core/scaffold.ts", [
        "export const seededText = `",
        "escaped \\` still template content here",
        "// TODO: still inside the template after the escape",
        "`",
        "// TODO: genuine task after the escaped template ends",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(2)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([5])
    expect(result.rejected).toEqual([{ path: "src/core/scaffold.ts", line: 3, reason: "template-literal" }])
  })

  test("a backtick in a comment or a double-quoted string does not open a template literal", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "// a stray ` backtick in a line comment here",
        "export const label = \"a ` backtick in a double-quoted string\"",
        "// TODO: genuine task after comment and string backticks",
        "/* a stray ` backtick in a block comment here */",
        "// TODO: another genuine task after the block comment",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(2)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([3, 5])
    expect(result.rejected).toEqual([])
  })

  test("a regex containing a quote does not poison following lines", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "  const tab = text.match(/\\n(\\t+)\"/)",
        "  // TODO: genuine task after the regex with a quote",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("a regex containing a backtick after a control head does not poison following lines", () => {
    // `if (x) /`/.test(s)`: the `)` of a control head is followed by a statement, so `/` opens a
    // regex, not division. Read as division, the backtick inside the regex opened a template
    // frame and every following line was rejected as template content.
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "if (ok) /`/.test(source)",
        "// TODO: genuine task after the regex with a backtick",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("a nested control head still ends as a control head", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "if ((a || b)) /`/.test(source)",
        "// TODO: genuine task after the nested regex",
      ].join("\n")),
    ])
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("division after a non-control paren stays division", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "const half = (total + 1) / 2",
        "// TODO: genuine task after the division",
      ].join("\n")),
    ])
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("a postfix increment or decrement before a slash stays division", () => {
    // `n++ / 2` ends an operand, so `/` is division. Read as a regex, it closed at the slash
    // inside the template `a/b` and the closing backtick opened a template frame that
    // swallowed every following line.
    for (const code of ["const r = n++ / 2; const t = `a/b`", "const r = n-- / 2; const t = `a/b`"]) {
      const result = classifyTodoCandidates([
        file("src/core/notes.ts", [code, "// TODO: genuine task after the division"].join("\n")),
      ])
      expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
      expect(result.rejected).toEqual([])
    }
  })

  test("a non-null assertion before a slash stays division", () => {
    // `value! / 2` is TypeScript's postfix non-null assertion, which ends an operand: `/` is
    // division. Read as a regex, it closed at the slash inside the template `a/b` and the
    // closing backtick opened a template frame that swallowed every following line.
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "const half = value! / 2; const t = `a/b`",
        "// TODO: genuine task after the division",
      ].join("\n")),
    ])
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("a slash after an index close stays division", () => {
    // `xs[0] / 2` ends an operand at `]`, so `/` is division. Read as a regex, it closed at the
    // slash inside the template `a/b` and the closing backtick swallowed every following line.
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "const half = xs[0] / 2; const t = `a/b`",
        "// TODO: genuine task after the division",
      ].join("\n")),
    ])
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("a regex after a block close does not poison following lines", () => {
    // A block's `}` ends a statement, where `/` opens a regex; read as division, the backtick
    // inside the regex opened a template frame and every following line was rejected.
    for (const code of [
      "if (ok) {} /`/.test(source)",
      "function f() {} /`/.test(source)",
      "try {} catch {} /`/.test(source)",
      "{ run() } /`/.test(source)",
    ]) {
      const result = classifyTodoCandidates([
        file("src/core/notes.ts", [code, "// TODO: genuine task after the block"].join("\n")),
      ])
      expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
      expect(result.rejected).toEqual([])
    }
  })

  test("a regex after a class body does not poison following lines", () => {
    // A class body is a block: its `}` ends a declaration, where `/` opens a regex. The class
    // name before the `{` otherwise reads as an object key, so the regex was read as division
    // and the backtick inside it swallowed every following line.
    for (const code of [
      "class Foo {} /`/.test(source)",
      "class Foo extends Bar {} /`/.test(source)",
      "class Foo<T> {} /`/.test(source)",
      "const Ctor = class {} /`/.test(source)",
      "export default class Foo {} /`/.test(source)",
    ]) {
      const result = classifyTodoCandidates([
        file("src/core/notes.ts", [code, "// TODO: genuine task after the class"].join("\n")),
      ])
      expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
      expect(result.rejected).toEqual([])
    }
  })

  test("a multi-line class head still marks its body as a block", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "class Foo",
        "  extends Bar {",
        "} /`/.test(source)",
        "// TODO: genuine task after the class",
      ].join("\n")),
    ])
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([4])
    expect(result.rejected).toEqual([])
  })

  test("class-like text in comments, strings, keys or properties does not mark an object as a block", () => {
    // Only a real `class` keyword sets the class-head flag; a comment, a string, an object key
    // or a `.class` property must leave the following object's `}` as an operand end (division).
    for (const code of [
      "// class Foo\nconst ratio = { count: 1 } / 2 + `start",
      "const label = \"class Foo\"\nconst ratio = { count: 1 } / 2 + `start",
      "const ratio = { class: 1 } / 2 + `start",
      "obj.class = { count: 1 } / 2 + `start",
    ]) {
      const result = classifyTodoCandidates([
        file("src/core/notes.ts", [code, "// TODO: inside the template", "`"].join("\n")),
      ])
      expect(result.candidates).toEqual([])
      expect(result.rejected).toEqual([
        { path: "src/core/notes.ts", line: code.split("\n").length + 1, reason: "template-literal" },
      ])
    }
  })

  test("a division after an object literal still stays division", () => {
    // The object's `}` ends an operand, not a statement: reading it as a block would open a
    // regex at the `/` and miss the template it divides into, making its content look like code.
    for (const code of [
      "const ratio = { count: 1 } / 2 + `start",
      "const ratio = { total() {} } / 2 + `start",
    ]) {
      const result = classifyTodoCandidates([
        file("src/core/notes.ts", [code, "// TODO: inside the template", "`"].join("\n")),
      ])
      expect(result.candidates).toEqual([])
      expect(result.rejected).toEqual([
        { path: "src/core/notes.ts", line: code.split("\n").length + 1, reason: "template-literal" },
      ])
    }
  })

  test("a backslash-continued template line still begins inside the template", () => {
    const result = classifyTodoCandidates([
      file("src/core/scaffold.ts", [
        "export const seededText = `",
        "first \\",
        "// TODO: still template content after the escaped newline",
        "`",
        "// TODO: genuine task after the template ends",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(2)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([5])
    expect(result.rejected).toEqual([{ path: "src/core/scaffold.ts", line: 3, reason: "template-literal" }])
  })

  test("backslash-continued quoted lines still begin inside the string", () => {
    for (const [open, close] of [["'", "'"], ["\"", "\""]] as const) {
      for (const newline of ["\n", "\r\n"]) {
        const result = classifyTodoCandidates([
          file("src/core/notes.ts", [
            `const label = ${open}first \\`,
            `// TODO: string content, not debt${close}`,
            ";",
            "// TODO: genuine task after the string",
          ].join(newline)),
        ])
        expect(result.beforeCount).toBe(2)
        expect(result.candidates.map((candidate) => candidate.line)).toEqual([4])
        expect(result.rejected).toEqual([
          { path: "src/core/notes.ts", line: 2, reason: "quoted-string" },
        ])
      }
    }
  })

  test("division does not open a regex frame that swallows following lines", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "const ratio = total / count / 2",
        "// TODO: genuine task after division here",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("does not track template literals outside JS/TS files", () => {
    const result = classifyTodoCandidates([
      file("docs/notes.md", [
        "# Notes",
        "",
        "```",
        "<!-- TODO: genuine markdown task after a fence here -->",
        "still inside the fence per markdown rules",
        "```",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([4])
    expect(result.rejected).toEqual([])
  })

  test("counts a glossary marker before exclusion but emits no candidate or rejection for it", () => {
    // Counting precedes the path exclusion in the direct classifier, so an excluded file
    // contributes to the raw count only; the collect path never reads it at all.
    const result = classifyTodoCandidates([
      file("GLOSSARY.md", "<!-- TODO: append new concepts here as they appear in this project. -->"),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates).toEqual([])
    expect(result.rejected).toEqual([])
  })

  test("BUG and OPTIMIZE are debt markers alongside the classic four", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "// BUG: the retry counter overflows on a long outage",
        "// OPTIMIZE: batch the per-file reads into one pass",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(2)
    expect(result.candidates.map((candidate) => candidate.marker)).toEqual(["BUG", "OPTIMIZE"])
  })

  test("a single-quoted backtick stays string data and does not open a template", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "const tick = '`'",
        "// TODO: genuine task after a single-quoted backtick",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("an escaped quote does not close its string early", () => {
    // `"a \" quote and a ` backtick"`: reading the escaped `\"` as the closing quote left the
    // backtick in code, opened a template frame and swallowed the next line's marker.
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "const label = \"a \\\" quote and a ` backtick\"",
        "// TODO: genuine task after an escaped quote",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("a slash inside a regex character class does not close the regex", () => {
    // `/[/`]/`: the first `/` after `[` is class content, not the regex terminator; closing
    // there read the backtick as code and rejected every following line as template content.
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "const re = /[/`]/",
        "// TODO: genuine task after a regex character class",
      ].join("\n")),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates.map((candidate) => candidate.line)).toEqual([2])
    expect(result.rejected).toEqual([])
  })

  test("scripts are searched, except the two files that define the triage", () => {
    const result = classifyTodoCandidates([
      file("script/gate/check-thing.ts", "// TODO: cover the empty input in the gate"),
      file("script/diag/backlog-harvest.ts", "// TODO: this file defines the triage, not debt"),
      file("script/diag/todo-triage-audit.ts", "// FIXME: this file defines the triage, not debt"),
    ])
    expect(result.beforeCount).toBe(3)
    expect(result.candidates.map((candidate) => candidate.path)).toEqual(["script/gate/check-thing.ts"])
    expect(result.rejected).toEqual([])
  })
})

describe("literalLineReasons", () => {
  test("maps CRLF escaped-newline template and quoted-string lines to their reasons", () => {
    const reasons = literalLineReasons([
      'const template = `first \\',
      "// TODO: template`",
      'const quoted = "first \\',
      '// TODO: quoted"',
      "// TODO: genuine",
    ].join("\r\n"))

    expect([...reasons.entries()]).toEqual([
      [2, "template-literal"],
      [4, "quoted-string"],
    ])
  })
})
