# CONVENTIONS

Hard rules. Follow these unless the current task explicitly overrides a rule.

## Rules
1. **Never rename a public symbol unless the task says "rename".** A rename is not a side effect of
   another change; keep existing names and signatures stable by default.
2. **Map unknown words to GLOSSARY canonical terms; never invent a name.** If a concept is missing
   from `GLOSSARY.md`, add an entry there first.
3. **New behavior = new file + new export.** Do not rewrite an existing signature to make room for
   new behavior; add a new module and a new export instead.
4. **One-direction imports: `app -> features -> shared`.** Layers import downward only. A
   cross-feature import goes through the target feature's public `index.ts`, never deep into its
   files.
5. **Renames are their own atomic codemod task.** Do a rename as a separate change with the check
   passing; never bundle a rename with a feature or fix.
6. **Every change ends with the check command passing.** Run the project check (see
   `script/check-boundaries.mjs` and any `check` script) and paste fresh output in the handoff.
7. **Performance flow: favor the fastest, lightest shape that still meets the requirement.** New
   code, projects and apps default to fast loading, fast rendering and fast running. No synchronous
   spawn, full-file scan or full-history walk on a per-request, per-tick or startup path unless it is
   bounded and measured; defer or cache work most calls never need; measure before and after an
   optimization and keep behavior and output identical. Speed is lost in a messy workspace, so keep
   one concern per folder, leave no stray files, and let a step done twice become a script.

## Style guide (habits adopted from anomalyco/opencode)

Concrete habits for this Bun + TypeScript strict tree. They describe the target; where the existing
tree disagrees, the tree wins. Keep a style cleanup and a behavior change in separate commits.

### Keep one job per function
Add a helper only when it names a real concept or is reused. Do not extract a single-use helper
just to shrink a body; inline the logic at its call site.

### Read as the happy path
Make each function read top to bottom as the success case, and move validation and supporting
detail into small helpers below the main export.

```ts
// Good: the export reads like the happy path.
export function loadThing(input: unknown) {
  const config = requireConfig(input)
  return createThing(config)
}

function requireConfig(input: unknown) {
  // ...
}
```

### Prefer plain control flow
Prefer early returns over `else`, and `const` over `let` (a ternary or an early return instead of
reassignment). Guard clauses are fine; deep nesting is not.

```ts
// Good
function label(kind: string) {
  if (kind === "work") return "work"
  return "idle"
}
```

### Validate at the boundary, once
Validate unknown input where it enters the program, then pass typed values inward. Do not re-check
a value a schema, parser or type already guarantees. Avoid `any`; rely on inference and skip
annotations that add nothing.

### Imports
Use `.ts` extensions and `import type` for types. No aliased imports (`foo as bar`), no star
imports (`import * as ns`), and no type-position `import("...")` references. Import direction is
enforced separately (see the boundary section below).

### Comments explain why
Comment a constraint, a decision, a workaround or a hazard. Delete any comment that restates the
code below it.

### Name things for what they are
A reader should get the meaning from the name alone. Rename when a name needs a comment to explain
it; that need is the signal the name is wrong.

## Change hygiene
The reviewer judges the diff, so leave it clean:
- One change per commit; no drive-by edits or unrelated reformatting.
- No debug leftovers (`console.log`, `debugger`, commented-out code) in committed source.
- No defensive `try`/`catch` around input a caller has already validated.
- No `any` casts to silence a type error; fix the type.
- No filler comments the surrounding file would not carry.

## Contract-surface preflight
A shared contract (an RPC definition, a public export list, a gate cap) is pinned in more places
than its definition. Before you edit one, spend one search so the blast radius is visible before
the first failing run instead of after a full-suite cycle:
- **Grep the exact-set pins first.** Contract surfaces are pinned by literal equality across many
  tests (`expect(Object.keys(GoalRpc.methods)).toEqual(["work", "stop"])`). List every site before
  editing (`grep -rn 'toEqual(\["work", "stop"\])' test`), and prefer one shared expected-set
  constant over N copies so the next change is one line.
- **Check the doc parity parser.** Runtime docs name methods in prose, and a parity test only sees
  the names its regex accepts; a camelCase name (`newTab`) silently fails a `[a-z]+` pattern. Add
  the name to every page that lists it and confirm the parser's character class accepts its shape.
- **Read the budgets before writing.** `bun script/gate/codequality.ts report`,
  `bun script/gate/bloat-budget.ts` and `bun script/gate/prompt-budget.ts` print value / cap. A
  metric sitting at its cap (headroom 0) fails on the first added line: design to shrink or split,
  not to raise the cap.
- **Claim the whole surface up front.** When a task touches a contract, include the pages, gate
  caps/budgets and `.goal-loop/*-pending/**` in the initial claim paths; a widen round-trip costs a
  turn.
- **Order feedback cheapest-first.** Run the targeted suites (`test/docs`, `test/runtime`, the
  touched `tui`/`plugin` subset) as you go, and the full check once at the end, so a predictable
  failure surfaces in seconds.

## Boundary enforcement per stack
In this repo the check is real, not a starter: `script/check-boundaries.mjs` (node, no dependencies) builds the src/ import graph and exits non-zero on a forbidden edge; `test/script/check-boundaries.test.ts` pins it with mutation fixtures, and `bun run check:boundaries` runs it standalone. The table below is the generic menu the old starter used to print for other stacks.

| Stack | Tool | Where to configure |
| --- | --- | --- |
| TypeScript / JavaScript | `eslint-plugin-boundaries` or `dependency-cruiser` | ESLint config / `.dependency-cruiser.js` |
| Python | `import-linter` | `.importlinter` contracts |
| Java / Kotlin | ArchUnit | an `ArchitectureTest` |
| Any language | a boundaries test | assert import direction in a test that fails on a forbidden edge |

A language-agnostic boundaries test: build the import graph, then fail when any edge points against
the one-way rule (`app -> features -> shared`, cross-feature only via `index.ts`). This works
without a linter and encodes the same rule as the table above.

## This project
- Canonical names: `GLOSSARY.md`; pre-rename terms map through `SPEC.md`'s naming block.
- Check command: `bun run check`.
- Layout: `src/core` is pure (fs reads only), `src/runtime` is stateful, `src/plugin` wires the host,
  and `packages/coordinator` is a separate package behind its own entry point.
- Boundaries enforced on the graph: `core < runtime < plugin/tui`; plugin<->tui never import each
  other; type-only imports may cross upward only to `src/runtime/ports` and `src/runtime/messaging`;
  no facade value exceptions are inventoried today (a stale one would fail the check). See
  `script/check-boundaries.mjs`.