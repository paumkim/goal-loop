/**
 * Regression tests for listBackups path handling in bin/goal-loop.mjs.
 *
 * listBackups must derive the lookup directory with dirname(resolve(file)) and
 * the base name with basename(file). Deriving the name by slicing the resolved
 * directory length broke relative paths and paths containing dot segments:
 * the resolved directory is longer than the original string, so the slice
 * yielded an empty or truncated name and no backup matched.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import * as cli from "../../bin/goal-loop.mjs";

// listBackups is exported from the .mjs but not yet present in goal-loop.d.mts;
// cast at the boundary so this test does not have to edit that declaration file.
const { listBackups } = cli as unknown as { listBackups: (file: string) => string[] };

const STAMP = "2026-01-02-03-04-05Z";
const NAME = "opencode.jsonc";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "goal-loop-list-backups-"));
  const file = join(dir, NAME);
  const bak = join(dir, `${NAME}.${STAMP}.bak`);
  writeFileSync(file, "{}\n");
  writeFileSync(bak, "{}\n"); // plugin-free pre-install original
  return { dir, file, bak };
}

describe("listBackups path forms", () => {
  test("relative path resolves to the right directory and base name", () => {
    const { dir, file, bak } = fixture();
    try {
      const rel = relative(process.cwd(), file);
      expect(rel).not.toBe(file); // sanity: the input really is relative
      expect(listBackups(rel)).toEqual([bak]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("path containing '..' still finds the backup", () => {
    const { dir, bak } = fixture();
    try {
      const withDots = `${dir}/sub/../${NAME}`; // literal '..' segment (join() would normalize it away)
      expect(withDots).toContain("..");
      expect(listBackups(withDots)).toEqual([bak]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("absolute path finds the backup", () => {
    const { dir, file, bak } = fixture();
    try {
      expect(listBackups(file)).toEqual([bak]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("relative path with no matching backup returns empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-list-backups-empty-"));
    try {
      const file = join(dir, NAME);
      writeFileSync(file, "{}\n");
      expect(listBackups(relative(process.cwd(), file))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
