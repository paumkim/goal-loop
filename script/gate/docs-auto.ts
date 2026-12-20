#!/usr/bin/env bun
/**
 * docs-auto: pipeline-owned docs for coordinator merges.
 *
 * `coordinator merge-next` calls this on the merged scratch tree before docs-watch. It performs
 * mechanical, factual doc work so agents do not hand-edit generated docs:
 *   - insert `<!-- behavior-change: <slug> — <note> -->` into docs/changelog.html when no
 *     `behavior-change: <slug>` declaration exists (agent-authored notes and folded
 *     .goal-loop/changelog-pending notes are preserved, never duplicated);
 *   - resolve a pre-merge `<!-- pending:<slug> … -->` placeholder: a real note supersedes it,
 *     otherwise the placeholder's text becomes the note, so no stale marker is stranded;
 *   - ensure SPEC.md has a balanced per-slug workstream anchor `<!-- workstream:<slug>:start/end -->`
 *     inside `<!-- per-slug-workstreams:start/end -->`, without rewriting existing prose,
 *     folding a `.goal-loop/spec-pending/<slug>.md` note into that anchor when one is
 *     present (and deleting the pending file), so a lease never hand-edits SPEC.md; every
 *     other committed pending note is drained into its own anchor the same way, so none is
 *     stranded when its lease merged under a different filename;
 *   - when SPEC.md passes the archive threshold, archive the oldest non-empty
 *     per-slug blocks verbatim into `specs/archive/workstreams.md` down to the keep
 *     line (the current lease's block is never moved), so rotation costs no agent turn;
 *   - when the live changelog passes its archival threshold, move the oldest behavior-change
 *     notes verbatim into `specs/archive/changelog-behavior-changes.html`, so the page stays
 *     small without a manual rotation lease.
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
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { appendAnchor, archiveOldestBlocks, ensureAnchor, validSlug, WORKSTREAM_ARCHIVE_PATH } from "../diag/spec-anchors.ts";
import { esc } from "./docs-watch.ts";

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** Detection probe: true when present or presence-unknown; the following read then fails loudly. */
const presentOrUnknown = (path: string): boolean => {
  try {
    statSync(path);
    return true;
  } catch (error) {
    return !provesAbsence(error);
  }
};

/** EISDIR proves a directory sits where a file belongs; presence is known, the type is wrong. */
const isDirectoryPath = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "EISDIR";

/** Read a repo text file; a directory at the path is the one-line "not a file" exit below, anything else still throws. */
const readTextFile = (path: string, label: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isDirectoryPath(error)) {
      console.error(`docs-auto: ${label} is not a file; nothing to update`);
      process.exit(1);
    }
    throw error;
  }
};

const isRepoContained = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** Find the nearest existing ancestor without treating a dangling symlink as absent. */
const nearestExistingRealPath = (path: string): string | undefined => {
  let current = path;
  while (true) {
    try {
      return realpathSync(current);
    } catch (error) {
      if (!provesAbsence(error)) throw error;
      try {
        lstatSync(current);
      } catch (lstatError) {
        if (!provesAbsence(lstatError)) throw lstatError;
        const parent = dirname(current);
        if (parent === current) return undefined;
        current = parent;
        continue;
      }
      throw error;
    }
  }
};

/**
 * Resolve a pending note and prove its canonical location is the literal path inside the real
 * repo root. An absent note returns undefined, but an absent note below an escaping symlink is
 * still rejected: absence is only safe when the existing ancestor is inside the repository too.
 */
const containedPendingPath = (root: string, path: string): string | undefined => {
  let realPath: string;
  try {
    realPath = realpathSync(path);
  } catch (error) {
    if (!provesAbsence(error)) throw error;
    try {
      lstatSync(path);
    } catch (lstatError) {
      if (!provesAbsence(lstatError)) throw lstatError;
      const ancestor = nearestExistingRealPath(dirname(path));
      if (ancestor !== undefined && !isRepoContained(root, ancestor)) {
        throw new Error(`docs-auto: ${path} resolves outside the repository`);
      }
      return undefined;
    }
    // A dangling final symlink is present but cannot be read or safely unlinked.
    throw error;
  }
  if (!isRepoContained(root, realPath) || realPath !== path) {
    throw new Error(`docs-auto: ${path} resolves outside the repository or through a symlink`);
  }
  return realPath;
};

const readPendingNote = (root: string, path: string, label: string): string | undefined => {
  const realPath = containedPendingPath(root, path);
  return realPath === undefined ? undefined : readTextFile(realPath, label);
};

const unlinkPendingNote = (root: string, path: string): void => {
  if (containedPendingPath(root, path) !== undefined) unlinkSync(path);
};

export const CHANGELOG_PATH = "docs/changelog.html";
export const CHANGELOG_ARCHIVE_PATH = "specs/archive/changelog-behavior-changes.html";
export const SPEC_PATH = "SPEC.md";
/** Per-slug SPEC note a lease commits instead of hand-editing SPEC.md; folded here, then deleted. */
export const specPendingNotePath = (slug: string): string => `.goal-loop/spec-pending/${slug}.md`;
export const CHANGELOG_MARKER = "<!-- changes:start -->";
export const BODY_CLOSE = "</body>";
/**
 * Archival ratchet for the live changelog: above THRESHOLD notes, rotate down to KEEP.
 * `test/docs/changelog-archive.test.ts` pins the live page against these same constants.
 */
export const CHANGELOG_ARCHIVE_THRESHOLD = 80;
export const CHANGELOG_KEEP = 40;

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

/**
 * Resolve the pre-merge `<!-- pending:<slug> … -->` placeholder. Nothing else in the tree reads
 * it, so leaving it strands a stale line forever once the lease lands. A real behavior-change
 * note supersedes the placeholder (drop it); otherwise its caller-authored text becomes the note.
 */
export function resolvePendingMarker(html: string, slug: string): { readonly html: string; readonly note: string | null } {
  const marker = `<!-- pending:${slug}`;
  const lines: string[] = [];
  let note: string | null = null;
  for (const line of html.split("\n")) {
    // The marker must end at the slug (` ` before text, `-->` for a bare marker), so
    // `pending:foo` never matches a `pending:foobar` placeholder.
    if (!line.startsWith(marker) || !/^(?:\s|-->)/.test(line.slice(marker.length))) {
      lines.push(line);
      continue;
    }
    const text = line
      .slice(marker.length)
      .replace(/\s*-->\s*$/, "")
      .replace(/^\s*(?:[—-]\s*)?/, "")
      .trim();
    if (note === null && text) note = text;
  }
  return { html: lines.join("\n"), note };
}

interface NoteBlock {
  readonly start: number;
  readonly end: number;
  readonly slug: string;
}

/**
 * Behavior-change comment blocks in file order. A note opens on its marker line and closes on
 * the next line ending with `-->`; an unclosed note stays one line, so a malformed comment can
 * never drag the rest of the page into a move.
 */
const noteBlocks = (lines: readonly string[]): NoteBlock[] => {
  const blocks: NoteBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.startsWith("<!-- behavior-change:")) continue;
    let end = i;
    if (!line.trimEnd().endsWith("-->")) {
      end = -1;
      for (let j = i + 1; j < lines.length && !lines[j]!.startsWith("<!-- behavior-change:"); j++) {
        if (lines[j]!.trimEnd().endsWith("-->")) {
          end = j;
          break;
        }
      }
      if (end === -1) end = i;
    }
    blocks.push({ start: i, end, slug: line.match(/behavior-change:\s*(\S+)/)?.[1] ?? "" });
    i = end;
  }
  return blocks;
};

export interface ChangelogRotation {
  readonly changelog: string;
  readonly archive: string;
  readonly movedSlugs: string[];
}

/**
 * Keep the live changelog small: above `CHANGELOG_ARCHIVE_THRESHOLD` notes, move the oldest ones
 * (notes append before the changes table, so the file runs oldest-first) into the archive down to
 * `CHANGELOG_KEEP`, appended after the archived history. Without this the archive test's ratchet
 * is a manual step that blocks every merge until someone claims a rotation lease; docs-auto
 * already rotates over-cap SPEC blocks the same way. Notes move whole and unedited, and a slug
 * with several notes is never split: a straddling slug stays live whole, so no slug ever lives
 * in both files (the live page then holds a few notes over KEEP, still under the threshold).
 * `keepSlug` (the slug this merge is about) is never moved: the advancement `declared` item reads
 * its note on the live page, so archiving it in the same merge would fail the merge it describes.
 */
export function rotateChangelogNotes(changelog: string, archive: string, keepSlug?: string): ChangelogRotation {
  const lines = changelog.split("\n");
  const blocks = noteBlocks(lines);
  if (blocks.length <= CHANGELOG_ARCHIVE_THRESHOLD) return { changelog, archive, movedSlugs: [] };
  const cut = blocks.length - CHANGELOG_KEEP;
  // Moving only the older notes of a slug that still has a newer one live would put that slug in
  // both files; the archive test forbids it, so keep every note of a straddling slug.
  const keptSlugs = new Set(blocks.slice(cut).map((block) => block.slug));
  if (keepSlug) keptSlugs.add(keepSlug);
  const moved = blocks.slice(0, cut).filter((block) => !keptSlugs.has(block.slug));
  const dropped = new Set<number>();
  for (const block of moved) for (let i = block.start; i <= block.end; i++) dropped.add(i);
  const movedLines = moved.flatMap((block) => lines.slice(block.start, block.end + 1));
  const archiveBody = archive === "" || archive.endsWith("\n") ? archive : `${archive}\n`;
  return {
    changelog: lines.filter((_, i) => !dropped.has(i)).join("\n"),
    archive: `${archiveBody}${movedLines.join("\n")}\n`,
    movedSlugs: moved.map((block) => block.slug),
  };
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

/** Hard ceiling for a generated note: the changelog is a log, not a second SPEC. */
export const NOTE_MAX = 320;

/** Trim at the last word boundary so a cap never splits a path or a word in half. */
const capNote = (note: string): string => {
  if (note.length <= NOTE_MAX) return note;
  const cut = note.slice(0, NOTE_MAX - 1);
  const boundary = cut.lastIndexOf(" ");
  return `${(boundary > 0 ? cut.slice(0, boundary) : cut).trimEnd()}…`;
};

/**
 * Factual note derived from git only. `subjects` are non-docs commit subjects in base..HEAD;
 * `changedPaths` are tracked paths in base..HEAD. No semantic claims are invented.
 */
export function deriveNote(
  slug: string,
  subjects: readonly string[],
  changedPaths: readonly string[],
  // Paths still present on the merged tree. A deleted path stays in the count but is not
  // shown: the generated note lands in docs/changelog.html, where docs-line-refs requires
  // every cited src/… path to exist — naming a just-deleted file would fail the merged gate.
  existingPaths: readonly string[] = changedPaths,
): string {
  const relevant = subjects.filter(isRelevantSubject);
  const fileSummary = changedPaths.length
    ? `${plural(changedPaths.length, "tracked file", "tracked files")} changed`
    : "no tracked file change";
  const subjectSummary = relevant.length
    ? `commits: ${relevant.slice(0, 3).join("; ")}${relevant.length > 3 ? "; ..." : ""}`
    : "no non-docs commit subject available";
  const shownPaths = existingPaths.slice(0, 5);
  const pathSummary = shownPaths.length
    ? `changed paths: ${shownPaths.join(", ")}${existingPaths.length > shownPaths.length ? `, +${existingPaths.length - shownPaths.length} more` : ""}`
    : "changed paths: none";
  return capNote(`automated merge-next note for ${slug}: ${fileSummary}; ${subjectSummary}; ${pathSummary}; no manual docs editing required`);
}

/**
 * Insert a balanced per-slug anchor inside the writable region WITHOUT adding lines.
 * Delegates to `spec-anchors` `ensureAnchor` so the merge path and the manual CLI share
 * one inline form; keeping a second copy is what let the CLI version spend two lines per
 * anchor and push SPEC.md over its cap. Idempotent; never rewrites prose.
 */
export function ensureSpecAnchor(spec: string, slug: string): string {
  return ensureAnchor(spec, slug);
}

/**
 * Pure core: resolve the pending placeholder, add a behavior-change comment when absent;
 * ensure the SPEC anchor without rewriting prose. When `specNote` is non-empty it becomes
 * the slug's anchor content (the `.goal-loop/spec-pending/<slug>.md` fold), replacing an
 * empty block; an absent or blank note never blanks prose an agent already wrote. When
 * `archive` text is supplied, also archive the oldest per-slug blocks into it once the
 * spec passes the archive threshold, down to the keep line (`archivedSlugs` names what
 * moved); omitting it keeps the historical two-output behavior for callers with no archive.
 */
export function applyAutoDocs(
  changelogHtml: string,
  spec: string,
  slug: string,
  note: string,
  archive?: string,
  specNote?: string,
): { readonly changelog: string; readonly spec: string; readonly archive: string; readonly archivedSlugs: string[] } {
  const pending = resolvePendingMarker(changelogHtml, slug);
  const changelog = hasBehaviorChange(pending.html, slug)
    ? pending.html
    : insertBehaviorChange(pending.html, slug, esc(pending.note ?? note));
  const ensuredAnchor = ensureSpecAnchor(spec, slug);
  const ensured = specNote?.trim() ? appendAnchor(ensuredAnchor, slug, specNote) : ensuredAnchor;
  if (archive === undefined) return { changelog, spec: ensured, archive: "", archivedSlugs: [] };
  const archival = archiveOldestBlocks(ensured, archive, { protectSlug: slug });
  return { changelog, spec: archival.spec, archive: archival.archive, archivedSlugs: archival.archivedSlugs };
}

export interface PendingSpecNote {
  readonly slug: string;
  readonly content: string;
}

/** Body between a slug's balanced start/end markers, or null when the anchor is absent/unbalanced. */
const anchorBody = (spec: string, slug: string): string | null => {
  const start = `<!-- workstream:${slug}:start -->`;
  const end = `<!-- workstream:${slug}:end -->`;
  const from = spec.indexOf(start);
  if (from === -1) return null;
  const to = spec.indexOf(end, from + start.length);
  return to === -1 ? null : spec.slice(from + start.length, to);
};

/**
 * Fold committed pending notes that no current lease owns into their own per-slug anchors.
 * A note is named for the slug it documents, so the anchor is the file's basename, not the
 * merging lease: an orphaned note (its lease merged under another name) would otherwise sit
 * in `.goal-loop/spec-pending` forever, never folded and never reported. Never overwrites
 * prose: an empty anchor takes the note inline, an anchor that already has prose keeps it
 * and the note is appended as a following paragraph. Invalid/blank notes are skipped and
 * stay on disk. Returns the updated SPEC and the slugs that were folded (their files are
 * safe to delete only after the SPEC write lands).
 */
export function foldOrphanSpecNotes(
  spec: string,
  notes: readonly PendingSpecNote[],
): { readonly spec: string; readonly folded: string[] } {
  let next = spec;
  const folded: string[] = [];
  for (const { slug, content } of notes) {
    if (!validSlug(slug) || !content.trim()) continue;
    const ensured = ensureAnchor(next, slug);
    const body = anchorBody(ensured, slug);
    if (body === null) continue;
    const end = `<!-- workstream:${slug}:end -->`;
    if (body.trim()) {
      const prose = content.replace(/\n+$/, "");
      const breakLine = body.endsWith("\n") ? "" : "\n";
      next = ensured.replace(end, `${breakLine}${prose}\n${end}`);
    } else {
      next = appendAnchor(ensured, slug, content);
    }
    folded.push(slug);
  }
  return { spec: next, folded };
}

/** Tracked pending notes other than `slug`'s own file: the ones no current lease can fold. */
const trackedSpecPendingNotes = (root: string, slug: string): PendingSpecNote[] => {
  let listed: string[];
  try {
    listed = git(root, ["ls-files", "--", ".goal-loop/spec-pending"]).split("\n").filter(Boolean);
  } catch {
    return [];
  }
  const notes: PendingSpecNote[] = [];
  for (const path of listed) {
    const matched = /^\.goal-loop\/spec-pending\/([^/]+)\.md$/.exec(path);
    if (!matched || matched[1] === slug) continue;
    const content = readPendingNote(root, join(root, path), path);
    if (content !== undefined) notes.push({ slug: matched[1]!, content });
  }
  return notes;
};

const main = (): void => {
  const args = process.argv.slice(2);
  const usage = "usage: bun script/gate/docs-auto.ts <slug> [base-ref]";
  // `-h`/`--help` as the sole argument prints usage and exits 0 (the rearm precedent); any other
  // extra, flag-like, or invalid slug (and any empty or flag-like base-ref) is usage on stderr
  // with exit 2, before any read or write —
  // a flag typo must never become a slug that writes a SPEC anchor and changelog entry.
  if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
    console.log(usage);
    return;
  }
  const [slug, baseArg] = args;
  const base = baseArg ?? "dev";
  if (!slug || args.length > 2 || slug.startsWith("-") || !validSlug(slug) || (baseArg !== undefined && (baseArg.trim() === "" || baseArg.startsWith("-")))) {
    console.error(usage);
    process.exit(2);
  }
  let root: string;
  try {
    root = realpathSync(repoRoot());
  } catch {
    console.error("docs-auto: not a git repo (git rev-parse --show-toplevel failed); nothing to update");
    process.exit(1);
  }
  const changelogPath = join(root, CHANGELOG_PATH);
  const specPath = join(root, SPEC_PATH);
  if (!presentOrUnknown(changelogPath)) {
    console.error(`docs-auto: ${CHANGELOG_PATH} is missing; nothing to update`);
    process.exit(1);
  }
  if (!presentOrUnknown(specPath)) {
    console.error(`docs-auto: ${SPEC_PATH} is missing; nothing to update`);
    process.exit(1);
  }

  // A failed git inspection is not "no change": validate the base resolves and
  // fail before any write instead of committing a false factual note (exit 1,
  // like the missing-file exits above). A resolving base with an empty diff is
  // the only legitimate "no tracked file change" summary.
  try {
    git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
  } catch {
    console.error(`docs-auto: base ref ${base} could not be resolved; nothing to update`);
    process.exit(1);
  }
  let changedPaths: string[] = [];
  let subjects: string[] = [];
  try {
    changedPaths = git(root, ["diff", "--name-only", base, "HEAD", "--"]).split("\n").filter(Boolean);
  } catch {
    console.error(`docs-auto: git diff against ${base} failed; nothing to update`);
    process.exit(1);
  }
  try {
    subjects = git(root, ["log", "--no-merges", "--format=%s", `${base}..HEAD`]).split("\n").filter(Boolean);
  } catch {
    console.error(`docs-auto: git log against ${base} failed; nothing to update`);
    process.exit(1);
  }

  const note = deriveNote(slug, subjects, changedPaths, changedPaths.filter((path) => presentOrUnknown(join(root, path))));
  const changelog = readTextFile(changelogPath, CHANGELOG_PATH);
  const spec = readTextFile(specPath, SPEC_PATH);
  const archivePath = join(root, WORKSTREAM_ARCHIVE_PATH);
  const archive = presentOrUnknown(archivePath) ? readTextFile(archivePath, WORKSTREAM_ARCHIVE_PATH) : "";
  // The lease's pending SPEC note, when it committed one instead of hand-editing SPEC.md.
  // Read before any write; folded into the anchor below and deleted only after the SPEC
  // write lands, so a failed fold never loses the note.
  const pendingSpecPath = join(root, specPendingNotePath(slug));
  const specNote = readPendingNote(root, pendingSpecPath, specPendingNotePath(slug));
  // Committed notes for other slugs: drained here so a note whose lease merged under another
  // filename cannot sit in the shared pending directory forever. Tracked paths only, so an
  // uncommitted local note is never folded and deleted out from under its author.
  const orphans = trackedSpecPendingNotes(root, slug);
  const drained = foldOrphanSpecNotes(spec, orphans);
  const next = applyAutoDocs(changelog, drained.spec, slug, note, archive, specNote);
  const changelogArchivePath = join(root, CHANGELOG_ARCHIVE_PATH);
  const changelogArchive = presentOrUnknown(changelogArchivePath) ? readTextFile(changelogArchivePath, CHANGELOG_ARCHIVE_PATH) : "";
  const rotation = rotateChangelogNotes(next.changelog, changelogArchive, slug);
  // Archives first: a looped/unwritable archive must fail before a live page loses the moved
  // notes, leaving them in neither file on disk.
  if (rotation.archive !== changelogArchive) {
    // First rotation in a project without the archive creates its home; docs-auto already owns
    // the changelog write, so a missing directory is not worth failing a merge over.
    mkdirSync(dirname(changelogArchivePath), { recursive: true });
    writeFileSync(changelogArchivePath, rotation.archive);
  }
  if (next.archive !== archive) {
    // Same as the changelog archive above: the first rotation in a project without
    // specs/archive/ creates its home instead of dying here with a raw ENOENT, before
    // the SPEC write below — archives-first means the unarchived SPEC keeps its blocks.
    mkdirSync(dirname(archivePath), { recursive: true });
    writeFileSync(archivePath, next.archive);
  }
  if (next.spec !== spec) writeFileSync(specPath, next.spec);
  if (rotation.changelog !== changelog) writeFileSync(changelogPath, rotation.changelog);
  const foldedSpecNote = Boolean(specNote?.trim());
  if (foldedSpecNote) unlinkPendingNote(root, pendingSpecPath);
  for (const foldedSlug of drained.folded) unlinkPendingNote(root, join(root, specPendingNotePath(foldedSlug)));
  console.log(`docs-auto: ${next.changelog === changelog ? "behavior-change already declared" : "behavior-change generated"} for ${slug}`);
  console.log(`docs-auto: SPEC anchor ${next.spec === spec ? "already present" : "ensured"} for ${slug}`);
  if (foldedSpecNote) console.log(`docs-auto: folded spec-pending note for ${slug} into SPEC.md`);
  for (const foldedSlug of drained.folded) console.log(`docs-auto: folded orphan spec-pending note for ${foldedSlug} into SPEC.md`);
  if (next.archivedSlugs.length) {
    console.log(
      `docs-auto: archived ${next.archivedSlugs.length} oldest block(s) to ${WORKSTREAM_ARCHIVE_PATH}: ${next.archivedSlugs.join(", ")}`,
    );
  }
  if (rotation.movedSlugs.length) {
    console.log(`docs-auto: rotated ${rotation.movedSlugs.length} changelog note(s) to ${CHANGELOG_ARCHIVE_PATH}`);
  }
};

if (import.meta.main) main();
