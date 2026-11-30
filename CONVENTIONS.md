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
   `scripts/check-boundaries.mjs` and any `check` script) and paste fresh output in the handoff.

## Boundary enforcement per stack
Wire the real tool for the detected stack; `scripts/check-boundaries.mjs` prints the exact next step.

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
  and `packages/loop` and `packages/coordinator` are separate packages behind their own entry points.