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

The rule is enforced by the stack's boundary tool (see `CONVENTIONS.md`);
`scripts/check-boundaries.mjs` prints the wiring for the detected stack.

## Consequences
- Slices stay independently changeable and testable.
- A new cross-boundary dependency requires an explicit, reviewable public export.
- New behavior gets a new file and export rather than growing an existing module.
