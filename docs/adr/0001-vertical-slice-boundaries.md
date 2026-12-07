# 0001 — Vertical slice boundaries

- Status: Accepted

## Context
The codebase is organised as vertical slices: each feature owns its own code and exposes a small
public surface. Without an import rule, slices grow hidden dependencies on each other's internals and
turn back into a layered tangle.

## Decision
Use vertical slices with a single-direction import rule:

`app -> features -> shared`

- `app` wires features together and may import feature `index.ts` files.
- `features/<name>` owns its slice and exposes its public surface in `index.ts`. A feature never
  imports another feature's internals; a cross-feature call goes through that feature's `index.ts`.
- `shared` holds cross-cutting utilities and imports no `app` or `features` code.

For this tree the layers are `src/core` (shared) < `src/runtime` + `src/agents` < `src/plugin` + `src/tui`; the two sibling pairs never import each other, and upward type-only imports may target only the contract modules `src/runtime/ports` and `src/runtime/messaging`.

The rule is enforced by `script/check-boundaries.mjs`, which builds the src/ import graph and exits non-zero on any forbidden edge (`bun run check:boundaries`); `test/script/check-boundaries.test.ts` pins it with mutation fixtures. The four documented core facades that re-export the agents implementation are inventoried exceptions in the checker, and a stale exception fails the check.

## Consequences
- Slices stay independently changeable and testable.
- A new cross-boundary dependency requires an explicit, reviewable public export.
- New behavior gets a new file and export rather than growing an existing module.
