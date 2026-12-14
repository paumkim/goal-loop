---
name: workspace-evolution
description: "Grows a project's workspace blueprint (`.goal-loop/workspace-template/`) from the project itself: records the areas a game, app, website or library actually needs so every startup and fresh clone gets them back. Use when a project starts, when its kind becomes clear, when a new area appears, or at a goal boundary."
license: MIT
metadata:
  version: "1.0.0"
  category: "workflow"
  tags: "workspace,scaffold,bootstrap,layout,project-shape"
---

# Workspace Evolution

Bootstrap is universal on purpose: git, runtime dirs, workflow docs, the maintenance scaffold. The project's own shape is the half that differs, and it lives in `.goal-loop/workspace-template/` (applied create-if-missing at every startup). This skill is how that blueprint grows with the project instead of being decided once, wrongly, at minute zero.

## When to Use

- A new project starts and its kind (game, app, website, library, service) is becoming clear.
- A new area appears: `assets/sprites`, `scenes`, `src/components`, `content`, `public`, `migrations`.
- A goal boundary or a review shows the layout drifting from the blueprint.
- The user asks why a directory exists, or wants a fresh clone to have it.

## The Contract

1. The blueprint is data, not code: a directory tree under `.goal-loop/workspace-template/`.
2. An empty directory is not tracked by git, so each recorded area carries a `.gitkeep` marker. The marker materializes its directory and is never copied into the project.
3. Recording is additive. Never overwrite, move or delete project content, and never record a path outside the project root.
4. The project wins: if a path already exists, the blueprint only agrees with it.

## Workflow

1. Look first, read-only: call the `workspace` tool with no action (`status`). It reports project areas, advisory project-kind signals and what the blueprint misses.
2. Decide what is shape, not noise. Record a directory when a fresh clone should have it; skip generated output and dependency trees.
3. Record: `workspace` with `action: "capture"` for every missing top-level area, or `action: "add"` with `paths` for precise nested ones (`assets/sprites`, `src/components`). The tool creates the directory now and the marker in the blueprint.
4. Say why: one line in `SPEC.md` or the current goal's notes naming the areas and the project kind they serve. The next session reads the reason, not just the tree.

## What Not to Record

- Build output and caches (`dist`, `build`, `.next`, `coverage`, `target`), dependency trees (`node_modules`, `vendor`), runtime state (`worktree`, `.goal-loop`, `.git`).
- Dot directories, secrets, local env files, or anything a `.gitignore` already explains.
- A directory that is only a temporary experiment. The blueprint is a promise a fresh clone keeps.

## Guardrails

- One capture is capped (32 areas), top-level only. A deeper area is an explicit `add`.
- Symlinks are skipped: the blueprint records real directories.
- If the `workspace` tool is unavailable in this host, do the same edit by hand: create the directory and `.goal-loop/workspace-template/<area>/.gitkeep`, never touching existing files.
