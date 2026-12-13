#!/usr/bin/env bun
/**
 * spec-anchors: keep SPEC.md's per-slug workstream notes append-only and conflict-free.
 *
 * SPEC.md carries one region (`<!-- per-slug-workstreams:start/end -->`) with exactly one
 * balanced anchor per lease slug:
 *
 *   <!-- workstream:<slug>:start -->
 *   ... that lease's prose ...
 *   <!-- workstream:<slug>:end -->
 *
 * A lease only ever writes its own block, so parallel commits touch disjoint lines and a rebase
 * onto the latest dev (see `merge-next --wait`) lands them without a hand-resolved SPEC conflict.
 *
 * Commands
 *   ensure <slug>            insert an empty anchor for <slug> (idempotent, zero new lines)
 *   append <slug> <file>     replace the content of <slug>'s block with <file>'s text
 *   archive                  move the oldest per-slug blocks to the workstream archive until
 *                            SPEC.md is back under the line cap
 *   list                     print every anchored slug
 *   index                    print each anchored slug with its SPEC.md line range and
 *                            first content line, so only the needed block is read
 *   check                    exit 1 on a missing region, unbalanced markers or duplicate slugs
 *
 * Anchors are inserted inline (`start` immediately followed by `end`) so ensuring one never
 * adds a line: `test/spec/spec-role-split.test.ts` caps SPEC.md at 2070 lines, and a
 * two-line empty anchor is exactly what pushed it over. `ensure`/`append`/`archive` (and
 * merge-next's `docs-auto`, which shares this module) automatically archive the oldest
 * non-empty per-slug blocks verbatim into `specs/archive/workstreams.md`, so rotation
 * needs no manual turn. Blocks already archived are gone from SPEC.md, so archiving is
 * idempotent.
 *
 * Archiving is a ratchet, not a cliff (the live changelog rotates the same way): once
 * SPEC.md passes `SPEC_ARCHIVE_THRESHOLD` lines the oldest blocks move until it is back
 * at `SPEC_ARCHIVE_KEEP`, instead of riding at 2067/2070 until the hard cap fails a gate
 * and an agent rotates by hand. Between keep and threshold nothing moves, so rotation is
 * a batch every few hundred lines, not churn on every lease. `SPEC_MAX_LINES` stays the
 * hard cap `validateAnchors` and the role-split gate enforce.
 *
 * Pure helpers are exported for `test/spec-anchors.test.ts`; I/O lives in main().
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** EISDIR proves a directory sits where a file belongs; presence is known, the type is wrong. */
const isDirectoryPath = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "EISDIR";

/** Detection probe: true when present or presence-unknown; the following read then fails loudly. */
const presentOrUnknown = (path: string): boolean => {
  try {
    statSync(path);
    return true;
  } catch (error) {
    return !provesAbsence(error);
  }
};

const ROOT = join(import.meta.dir, "..", "..");
const SPEC = join(ROOT, "SPEC.md");

/** Repo-relative home of the archived per-slug blocks (the verbatim historical log). */
export const WORKSTREAM_ARCHIVE_PATH = "specs/archive/workstreams.md";
const ARCHIVE = join(ROOT, WORKSTREAM_ARCHIVE_PATH);

/**
 * SPEC.md line cap, counted exactly as the gate counts it (`split("\n").length`).
 * Pinned against the literal in `test/spec/spec-role-split.test.ts` so the two cannot drift.
 */
export const SPEC_MAX_LINES = 2070;

/**
 * Archival ratchet: above THRESHOLD lines, archive the oldest blocks down to KEEP.
 * KEEP must stay above the unmovable live prose ahead of the region (~1,640 lines):
 * below that the ratchet would archive every movable block on every merge.
 * `test/spec/spec-role-split.test.ts` pins the ordering and the live file under THRESHOLD.
 */
export const SPEC_ARCHIVE_THRESHOLD = 1900;
export const SPEC_ARCHIVE_KEEP = 1750;

/** Line count under the same definition the spec-role-split gate uses. */
export const specLineCount = (text: string): number => text.split("\n").length;

export const REGION_START = "<!-- per-slug-workstreams:start -->";
export const REGION_END = "<!-- per-slug-workstreams:end -->";
const startOf = (slug: string) => `<!-- workstream:${slug}:start -->`;
const endOf = (slug: string) => `<!-- workstream:${slug}:end -->`;
export const validSlug = (slug: string) => Boolean(slug) && !/[^A-Za-z0-9._-]/.test(slug);

/** Offsets of the single writable region; throws when it is missing or inverted. */
function regionBounds(spec: string): { start: number; end: number } {
  const start = spec.indexOf(REGION_START);
  const end = spec.indexOf(REGION_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error("SPEC.md is missing the per-slug-workstreams region");
  }
  return { start, end };
}

/**
 * Insert an empty anchor for `slug` just before the region end. Idempotent.
 * The pair goes in inline with no newline of its own: an empty anchor must never spend
 * lines against the SPEC cap (that is how SPEC.md reached 2074/2070), and
 * `validateAnchors`/`appendAnchor` accept the inline form. Presence is checked inside
 * the region only, so a stray marker elsewhere in the file cannot block the real anchor.
 */
export function ensureAnchor(spec: string, slug: string): string {
  if (!validSlug(slug)) throw new Error(`invalid slug: ${slug}`);
  const { start: regionStart, end: regionEnd } = regionBounds(spec);
  if (spec.slice(regionStart, regionEnd).includes(startOf(slug))) return spec;
  return `${spec.slice(0, regionEnd)}${startOf(slug)}${endOf(slug)}${spec.slice(regionEnd)}`;
}

/**
 * Replace only `slug`'s block content with `content`. Throws when the anchor is absent or
 * sits outside the writable region: append must never overwrite prose in the historical
 * workstreams, or a stray marker from another document that happens to use the same slug.
 */
export function appendAnchor(spec: string, slug: string, content: string): string {
  if (!validSlug(slug)) throw new Error(`invalid slug: ${slug}`);
  const { start: regionStart, end: regionEnd } = regionBounds(spec);
  const start = spec.indexOf(startOf(slug), regionStart);
  const end = start === -1 ? -1 : spec.indexOf(endOf(slug), start);
  if (start === -1 || end === -1 || end >= regionEnd) throw new Error(`no anchor for slug: ${slug}`);
  const bodyStart = start + startOf(slug).length;
  // Single-line prose stays inline (zero new lines, like the packed anchors at the region
  // tail); only genuinely multi-line prose gets the readable blank-line format.
  const trimmed = content.replace(/\n+$/, "");
  if (!trimmed.includes("\n")) {
    return `${spec.slice(0, bodyStart)}${trimmed}${spec.slice(end)}`;
  }
  const body = content.endsWith("\n") ? content : `${content}\n`;
  return `${spec.slice(0, bodyStart)}\n\n${body}${spec.slice(end)}`;
}

const blockPattern = /<!-- workstream:([^:]+):start -->([\s\S]*?)<!-- workstream:\1:end -->/g;

/** Append archived blocks verbatim to the archive text (one trailing newline at the end). */
export function appendArchivedBlocks(archive: string, blocks: readonly string[]): string {
  if (!blocks.length) return archive;
  const body = blocks.join("\n");
  if (!archive) return `${body}\n`;
  return `${archive.replace(/\n*$/, "")}\n\n${body}\n`;
}

/**
 * Move the oldest non-empty per-slug blocks from `spec` into `archive` verbatim until the
 * spec is back under `maxLines`. Oldest-first is document order (new blocks land at the
 * region end). Empty anchors are never moved: they carry no prose, and an inline empty
 * anchor reclaims no line anyway. `protectSlug` (the lease being written) is never moved.
 * When nothing movable remains the spec is returned over cap untouched, so the gate still
 * fails loudly instead of silently discarding live-spec prose.
 *
 * Ratchet form: with no `maxLines`, the trigger is `SPEC_ARCHIVE_THRESHOLD` and the
 * target is `SPEC_ARCHIVE_KEEP` — between the two the spec is left alone, and above the
 * threshold blocks move in one batch down to keep. An explicit `maxLines` (the unit
 * tests) keeps the old trigger-equals-target meaning unless `thresholdLines` is also
 * given. A keep above its trigger would archive forever without shrinking, so it throws.
 */
export function archiveOldestBlocks(
  spec: string,
  archive: string,
  options: {
    readonly maxLines?: number;
    readonly thresholdLines?: number;
    readonly protectSlug?: string;
  } = {},
): { readonly spec: string; readonly archive: string; readonly archivedSlugs: string[] } {
  const maxLines = options.maxLines ?? SPEC_ARCHIVE_KEEP;
  const thresholdLines = options.thresholdLines ?? options.maxLines ?? SPEC_ARCHIVE_THRESHOLD;
  if (maxLines > thresholdLines) {
    throw new Error(`SPEC archive keep (${maxLines}) must not exceed its threshold (${thresholdLines})`);
  }
  if (specLineCount(spec) <= thresholdLines) return { spec, archive, archivedSlugs: [] };
  let nextSpec = spec;
  const archived: string[] = [];
  const archivedSlugs: string[] = [];
  while (specLineCount(nextSpec) > maxLines) {
    const { start: regionStart, end: regionEnd } = regionBounds(nextSpec);
    const region = nextSpec.slice(regionStart, regionEnd);
    const match = [...region.matchAll(blockPattern)].find(
      (candidate) => candidate[2]!.trim().length > 0 && candidate[1] !== options.protectSlug,
    );
    if (!match) break;
    const blockStart = regionStart + match.index!;
    const blockEnd = blockStart + match[0].length;
    // Swallow one following newline so a whole-line block leaves no blank line behind.
    const removeEnd = nextSpec[blockEnd] === "\n" ? blockEnd + 1 : blockEnd;
    archived.push(match[0]);
    archivedSlugs.push(match[1]!);
    nextSpec = `${nextSpec.slice(0, blockStart)}${nextSpec.slice(removeEnd)}`;
  }
  return { spec: nextSpec, archive: appendArchivedBlocks(archive, archived), archivedSlugs };
}

/** Every slug that has a balanced start/end pair inside the region. */
export function listAnchors(spec: string): string[] {
  const regionStart = spec.indexOf(REGION_START);
  const regionEnd = spec.indexOf(REGION_END);
  if (regionStart === -1 || regionEnd < regionStart) return [];
  const region = spec.slice(regionStart, regionEnd === -1 ? spec.length : regionEnd);
  const slugs = new Set<string>();
  for (const match of region.matchAll(/<!-- workstream:([^:]+):start -->/g)) {
    const slug = match[1]!;
    if (region.includes(`<!-- workstream:${slug}:end -->`)) slugs.add(slug);
  }
  return [...slugs];
}

/** One line of the SPEC anchor index: where a slug's block sits and what it says first. */
export interface AnchorIndexEntry {
  readonly slug: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly summary: string;
}

/** Longest index summary; one terminal line is the point, so long prose is elided. */
const SUMMARY_MAX_CHARS = 120;

/**
 * The readable form of `listAnchors`: for every balanced block inside the region, its
 * 1-based line range in SPEC.md and the first non-empty content line. A reader then
 * opens only the block it needs (`sed -n '<start>,<end>p' SPEC.md`) instead of the
 * whole file, which is largely historical.
 */
export function indexAnchors(spec: string): AnchorIndexEntry[] {
  const regionStart = spec.indexOf(REGION_START);
  const regionEnd = spec.indexOf(REGION_END);
  if (regionStart === -1 || regionEnd < regionStart) return [];
  const region = spec.slice(regionStart, regionEnd);
  const lineAt = (offset: number): number => spec.slice(0, offset).split("\n").length;
  return [...region.matchAll(blockPattern)].map((match) => {
    const startLine = lineAt(regionStart + match.index!);
    const firstLine = match[2]!.split("\n").map((line) => line.trim()).find((line) => line.length > 0) ?? "";
    return {
      slug: match[1]!,
      startLine,
      endLine: startLine + match[0].split("\n").length - 1,
      summary: firstLine.length > SUMMARY_MAX_CHARS ? `${firstLine.slice(0, SUMMARY_MAX_CHARS - 1)}…` : firstLine,
    };
  });
}

/** Human-readable problems with the anchor region; empty when valid. */
export function validateAnchors(spec: string, maxLines: number = SPEC_MAX_LINES): string[] {
  const regionStart = spec.indexOf(REGION_START);
  const regionEnd = spec.indexOf(REGION_END);
  const problems: string[] = [];
  const lines = specLineCount(spec);
  const overCap =
    lines > maxLines ? [`SPEC.md exceeds ${maxLines} lines (${lines}); run spec-anchors archive`] : [];
  if (regionStart === -1) problems.push("missing per-slug-workstreams region start");
  if (regionEnd === -1) problems.push("missing per-slug-workstreams region end");
  if (problems.length) return [...problems, ...overCap];
  if (regionEnd! < regionStart!) {
    problems.push("per-slug-workstreams region markers are inverted");
    // Slicing with the end before the start yields an empty region, hiding real anchor
    // problems behind the inversion. Report the inversion alone and stop here.
    return [...problems, ...overCap];
  }
  problems.push(...overCap);
  const region = spec.slice(regionStart!, regionEnd!);
  const starts = [...region.matchAll(/<!-- workstream:([^:]+):start -->/g)].map((m) => m[1]!);
  const ends = [...region.matchAll(/<!-- workstream:([^:]+):end -->/g)].map((m) => m[1]!);
  if (starts.length !== ends.length) problems.push(`unbalanced anchors: ${starts.length} start vs ${ends.length} end`);
  if (new Set(starts).size !== starts.length) problems.push("duplicate workstream slug anchors");
  for (const slug of starts) {
    if (!ends.includes(slug)) problems.push(`anchor ${slug} has no end marker`);
  }
  return problems;
}

/**
 * I/O wrapper around `archiveOldestBlocks`: reads the archive, moves blocks, writes it
 * back when anything moved, and warns in the same turn when the spec is still over cap
 * (nothing movable left) instead of letting the merge gate discover it a turn later.
 */
function autoArchive(spec: string, protectSlug: string): string {
  const archive = presentOrUnknown(ARCHIVE) ? readFileSync(ARCHIVE, "utf8") : "";
  const archival = archiveOldestBlocks(spec, archive, { protectSlug });
  if (archival.archivedSlugs.length) {
    // The first rotation in a project without specs/archive/ creates its home instead of
    // dying here with a raw ENOENT (docs-auto's changelog archive already does this).
    mkdirSync(dirname(ARCHIVE), { recursive: true });
    writeFileSync(ARCHIVE, archival.archive);
    console.log(
      `spec-anchors: archived ${archival.archivedSlugs.length} oldest block(s) to ${WORKSTREAM_ARCHIVE_PATH}: ${archival.archivedSlugs.join(", ")}`,
    );
  }
  if (specLineCount(archival.spec) > SPEC_MAX_LINES) {
    console.error(
      `spec-anchors: SPEC.md still exceeds ${SPEC_MAX_LINES} lines after archiving; live-spec prose must shrink by hand`,
    );
  }
  return archival.spec;
}

const USAGE = "usage: bun script/diag/spec-anchors.ts <ensure|append|archive|list|index|check> ...\n  ensure <slug>\n  append <slug> <file>\n  archive\n  list\n  index\n  check";

function main(): void {
  const args = process.argv.slice(2);
  const [command, ...rest] = args;
  // `-h`/`--help` as the sole argument prints usage and exits 0 (the rearm precedent); every other
  // argv shape error is usage on stderr with exit 2, validated before SPEC.md is even read.
  if (args.length === 1 && (command === "-h" || command === "--help")) {
    console.log(USAGE);
    return;
  }
  const arity: Readonly<Record<string, number>> = { ensure: 1, append: 2, archive: 0, list: 0, index: 0, check: 0 };
  const expected = command === undefined ? undefined : arity[command];
  if (expected === undefined || rest.length !== expected) {
    console.error(USAGE);
    process.exit(2);
  }
  if ((command === "ensure" || command === "append") && (rest[0]!.startsWith("-") || !validSlug(rest[0]!))) {
    console.error(USAGE);
    process.exit(2);
  }
  if (command === "append" && (rest[1]!.trim() === "" || rest[1]!.startsWith("-"))) {
    console.error(USAGE);
    process.exit(2);
  }
  let spec: string;
  try {
    spec = readFileSync(SPEC, "utf8");
  } catch (error) {
    // A missing SPEC.md is the one-line report below, not a raw ENOENT stack; a
    // looped one still throws, failing loudly instead of reading as missing.
    if (isDirectoryPath(error)) {
      console.error("spec-anchors: SPEC.md is not a file; restore SPEC.md and rerun");
      process.exit(1);
    }
    if (!provesAbsence(error)) throw error;
    console.error("spec-anchors: SPEC.md is missing; nothing to update");
    process.exit(1);
  }
  switch (command) {
    case "ensure": {
      const slug = rest[0];
      if (!slug) { console.error(USAGE); process.exit(2); }
      const ensured = ensureAnchor(spec, slug);
      const next = autoArchive(ensured, slug);
      if (next !== spec) writeFileSync(SPEC, next);
      console.log(ensured === spec ? `spec-anchors: anchor ${slug} already present` : `spec-anchors: added anchor ${slug}`);
      return;
    }
    case "append": {
      const [slug, file] = rest;
      if (!slug || !file) { console.error(USAGE); process.exit(2); }
      let content: string;
      try {
        content = readFileSync(file, "utf8");
      } catch (error) {
        // Same split as the SPEC read above: proved absence is a one-line
        // report, anything else (looped, unreadable) still throws loudly.
        if (isDirectoryPath(error)) {
          console.error(`spec-anchors: ${file} is not a file; nothing to update`);
          process.exit(1);
        }
        if (!provesAbsence(error)) throw error;
        console.error(`spec-anchors: ${file} is missing; nothing to update`);
        process.exit(1);
      }
      const next = autoArchive(appendAnchor(spec, slug, content), slug);
      if (next !== spec) writeFileSync(SPEC, next);
      console.log(`spec-anchors: wrote block ${slug}`);
      return;
    }
    case "archive": {
      const next = autoArchive(spec, "");
      if (next !== spec) writeFileSync(SPEC, next);
      if (next === spec) console.log("spec-anchors: nothing to archive");
      return;
    }
    case "list":
      for (const slug of listAnchors(spec)) console.log(slug);
      return;
    case "index":
      for (const entry of indexAnchors(spec)) {
        console.log(`${entry.slug}: ${entry.startLine}-${entry.endLine}${entry.summary ? ` - ${entry.summary}` : ""}`);
      }
      return;
    case "check": {
      const problems = validateAnchors(spec);
      if (problems.length) {
        console.error(`spec-anchors: ${problems.join("; ")}`);
        process.exit(1);
      }
      console.log(`spec-anchors: ok (${listAnchors(spec).length} anchors)`);
      return;
    }
    default:
      console.error(USAGE);
      process.exit(2);
  }
}

if (import.meta.main) main();
