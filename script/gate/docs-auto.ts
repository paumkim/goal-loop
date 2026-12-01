#!/usr/bin/env bun
/**
 * docs-auto: pipeline-owned docs for coordinator merges.
 *
 * `coordinator merge-next` calls this on the merged scratch tree before docs-watch. It performs
 * mechanical, factual doc work so agents do not hand-edit generated docs:
 *   - insert `<!-- behavior-change: <slug> — <note> -->` into docs/changelog.html when no
 *     `behavior-change: <slug>` declaration exists (agent-authored notes and folded
 *     .term/changelog-pending notes are preserved, never duplicated);
 *   - ensure SPEC.md has a balanced per-slug workstream anchor `<!-- workstream:<slug>:start/end -->`
 *     inside `<!-- per-slug-workstreams:start/end -->`, without rewriting existing prose.
 *
 * The generated note is derived only from git: non-docs commit subjects and changed tracked paths.
 * It never invents semantic claims. If a caller already wrote a behavior-change/SPEC note, that
 * caller text wins. docs-watch runs afterwards to regenerate stamps + the changelog table;
 * coordinator commits the result on the scratch branch. This script itself never commits.
 *
 * Usage: bun script/gate/docs-auto.ts <slug> [base-ref]
 *   base-ref defaults to `dev`; pass the pre-merge dev tip in merge-next.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REGION_END, REGION_START } from "../diag/spec-anchors.ts";
import { esc } from "./docs-watch.ts";

export const CHANGELOG_PATH = "docs/changelog.html";
export const SPEC_PATH = "SPEC.md";
export const CHANGELOG_MARKER = "<!-- changes:start -->";
export const BODY_CLOSE = "</body>";

const git = (root: string, args: string[]): string =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, TZ: "UTC" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

export const repoRoot = (cwd = process.cwd()): string => git(cwd, ["rev-parse", "--show-toplevel"]);

/** `behavior-change: <slug> ` declaration, matching advancement-checklist's `marker`. */
export const hasBehaviorChange = (html: string, slug: string): boolean =>
  html.includes(`behavior-change: ${slug} `);

/** Insert a comment before the changes table / closing body so it stays inside the page. */
export function insertBehaviorChange(html: string, slug: string, note: string): string {
  const comment = `<!-- behavior-change: ${slug} — ${note} -->`;
  const changesStart = html.indexOf(CHANGELOG_MARKER);
  if (changesStart !== -1) return `${html.slice(0, changesStart)}${comment}\n${html.slice(changesStart)}`;
  const bodyClose = html.lastIndexOf(BODY_CLOSE);
  if (bodyClose !== -1) return `${html.slice(0, bodyClose)}${comment}\n${html.slice(bodyClose)}`;
  return `${html.replace(/\n*$/, "")}\n${comment}\n`;
}

/** Commit subjects that are mechanical docs/coordinator noise, not a behavior description. */
export const isRelevantSubject = (subject: string): boolean => {
  const s = subject.trim();
  if (!s) return false;
  if (/^(merge |Merge )/.test(s)) return false;
  if (/^docs:/.test(s)) return false;
  if (/^docs\([^)]*\):/.test(s)) return false;
  if (/^chore\(coordinator\):/.test(s)) return false;
  return true;
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Factual note derived from git only. `subjects` are non-docs commit subjects in base..HEAD;
 * `changedPaths` are tracked paths in base..HEAD. No semantic claims are invented.
 */
export function deriveNote(slug: string, subjects: readonly string[], changedPaths: readonly string[]): string {
  const relevant = subjects.filter(isRelevantSubject);
  const fileSummary = changedPaths.length
    ? `${plural(changedPaths.length, "tracked file", "tracked files")} changed`
    : "no tracked file change";
  const subjectSummary = relevant.length
    ? `commits: ${relevant.slice(0, 3).join("; ")}${relevant.length > 3 ? "; ..." : ""}`
    : "no non-docs commit subject available";
  const shownPaths = changedPaths.slice(0, 5);
  const pathSummary = shownPaths.length
    ? `changed paths: ${shownPaths.join(", ")}${changedPaths.length > shownPaths.length ? `, +${changedPaths.length - shownPaths.length} more` : ""}`
    : "changed paths: none";
  return `automated merge-next note for ${slug}: ${fileSummary}; ${subjectSummary}; ${pathSummary}; no manual docs editing required`;
}

/**
 * Insert a balanced per-slug anchor inside the writable region WITHOUT adding lines.
 * `spec-role-split` caps SPEC.md length; `spec-anchors` `validateAnchors`/`appendAnchor`
 * accept `<!-- workstream:<slug>:start --><!-- workstream:<slug>:end -->` on one line,
 * and `REGION_END` may follow `end` on the same line. Idempotent; never rewrites prose.
 */
export function ensureSpecAnchor(spec: string, slug: string): string {
  if (!slug || /[^A-Za-z0-9._-]/.test(slug)) throw new Error(`invalid slug: ${slug}`);
  const startMarker = `<!-- workstream:${slug}:start -->`;
  const endMarker = `<!-- workstream:${slug}:end -->`;
  const regionStart = spec.indexOf(REGION_START);
  const regionEnd = spec.indexOf(REGION_END);
  if (regionStart === -1 || regionEnd === -1 || regionEnd < regionStart) {
    throw new Error("SPEC.md is missing the per-slug-workstreams region");
  }
  const region = spec.slice(regionStart, regionEnd);
  if (region.includes(startMarker)) {
    // already present; do not rewrite prose or add lines
    return spec;
  }
  return `${spec.slice(0, regionEnd)}${startMarker}${endMarker}${spec.slice(regionEnd)}`;
}

/** Pure core: add a behavior-change comment when absent; ensure SPEC anchor without rewriting prose. */
export function applyAutoDocs(
  changelogHtml: string,
  spec: string,
  slug: string,
  note: string,
): { readonly changelog: string; readonly spec: string } {
  const changelog = hasBehaviorChange(changelogHtml, slug)
    ? changelogHtml
    : insertBehaviorChange(changelogHtml, slug, esc(note));
  const nextSpec = ensureSpecAnchor(spec, slug);
  return { changelog, spec: nextSpec };
}

const main = (): void => {
  const slug = process.argv[2];
  const base = process.argv[3] ?? "dev";
  if (!slug) {
    console.error("usage: bun script/gate/docs-auto.ts <slug> [base-ref]");
    process.exit(2);
  }
  const root = repoRoot();
  const changelogPath = join(root, CHANGELOG_PATH);
  const specPath = join(root, SPEC_PATH);
  if (!existsSync(changelogPath)) {
    console.error(`docs-auto: ${CHANGELOG_PATH} is missing; nothing to update`);
    process.exit(1);
  }
  if (!existsSync(specPath)) {
    console.error(`docs-auto: ${SPEC_PATH} is missing; nothing to update`);
    process.exit(1);
  }

  let changedPaths: string[] = [];
  let subjects: string[] = [];
  try {
    changedPaths = git(root, ["diff", "--name-only", base, "HEAD", "--"]).split("\n").filter(Boolean);
  } catch {
    /* no base / no history: fall back to an empty factual summary */
  }
  try {
    subjects = git(root, ["log", "--no-merges", "--format=%s", `${base}..HEAD`]).split("\n").filter(Boolean);
  } catch {
    /* no base / no history */
  }

  const note = deriveNote(slug, subjects, changedPaths);
  const changelog = readFileSync(changelogPath, "utf8");
  const spec = readFileSync(specPath, "utf8");
  const next = applyAutoDocs(changelog, spec, slug, note);
  if (next.changelog !== changelog) writeFileSync(changelogPath, next.changelog);
  if (next.spec !== spec) writeFileSync(specPath, next.spec);
  console.log(`docs-auto: ${next.changelog === changelog ? "behavior-change already declared" : "behavior-change generated"} for ${slug}`);
  console.log(`docs-auto: SPEC anchor ${next.spec === spec ? "already present" : "ensured"} for ${slug}`);
};

if (import.meta.main) main();
