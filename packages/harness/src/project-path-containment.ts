/**
 * Fail-closed containment for project-scoped filesystem mutations. Missing path
 * segments are resolved from the nearest existing ancestor so a symlinked
 * parent cannot redirect a write outside the project. Dangling links and
 * presence-unknown paths are rejected rather than treated as absent.
 */
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

function provesAbsence(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const code = (error as { readonly code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function isOutside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
}

function canonicalPath(path: string): string | undefined {
  const absolute = resolve(path);
  const missingSegments: string[] = [];
  let current = absolute;

  for (;;) {
    try {
      const resolved = realpathSync(current);
      // A missing child cannot be created beneath a regular file. The final
      // existing path may be a file because install and unlink both target files.
      if (missingSegments.length > 0 && !statSync(resolved).isDirectory()) return undefined;
      return join(resolved, ...missingSegments);
    } catch (error) {
      if (!provesAbsence(error)) return undefined;
    }

    try {
      // realpath cannot resolve a dangling link, but mkdir/write would follow it.
      if (lstatSync(current).isSymbolicLink()) return undefined;
    } catch (error) {
      if (!provesAbsence(error)) return undefined;
      const parent = dirname(current);
      if (parent === current) return undefined;
      missingSegments.unshift(basename(current));
      current = parent;
      continue;
    }
    return undefined;
  }
}

/** Throw unless `candidate` is lexically and canonically inside `root`. */
export function assertProjectPathContained(root: string, candidate: string): void {
  const lexicalRoot = resolve(root);
  const lexicalCandidate = resolve(candidate);
  if (isOutside(lexicalRoot, lexicalCandidate)) {
    throw new Error(`project path is outside the project root: ${candidate}`);
  }

  const canonicalRoot = canonicalPath(lexicalRoot);
  const canonicalCandidate = canonicalPath(lexicalCandidate);
  if (canonicalRoot === undefined || canonicalCandidate === undefined) {
    throw new Error(`project path could not be resolved canonically: ${candidate}`);
  }
  if (isOutside(canonicalRoot, canonicalCandidate)) {
    throw new Error(`project path resolves outside the project root: ${candidate}`);
  }
}
