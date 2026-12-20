#!/usr/bin/env bun
/**
 * docs-watch: zero-dependency watcher + changelog generator for the docs site.
 *
 * What it does
 *   once   Scan the watched paths, log any working-tree changes to .docs-watch.log,
 *          re-derive each docs page's "Last updated" stamp from git history, and
 *          regenerate the table in docs/changelog.html. Safe to run any time.
 *   watch  Same as `once` at startup, then re-scans (debounced) whenever a watched
 *          file, directory, or .git/index changes. Event-driven (inotify via fs.watch),
 *          no polling loop. Designed to be idle-quiet and cheap.
 *   log    Print the last 50 lines of .docs-watch.log.
 *   check  Read-only freshness gate: exits 1 listing every docs page whose
 *          "Last updated" stamp trails the last commit touching it, a changelog
 *          table that does not match git history, or a relative link that climbs
 *          above the published docs root or points at a missing file (both 404 on
 *          Pages). Exits 0 when all are clean.
 *          Never writes anything. Wired into `bun run check` and CI.
 *
 * Freshness anchor: the newest non-merge commit touching the path, excluding
 * mechanical "docs: refresh" commits (stamps/changelog regenerated from history).
 * Commit your content first, then `bun script/gate/docs-watch.ts once`, then commit the
 * result as `docs: refresh stamps and changelog`. The anchor excludes merges and
 * refresh commits, so the gate is stable across branches, merge-next and CI.
 *
 * What it does not do
 *   - No network, no dependencies, no build step. docs/ stays static HTML/CSS/JS.
 *   - It never invents dates. Stamps and commit rows come from `git log` only.
 *   - It does not commit anything. Commit the regenerated files yourself.
 *
 * Files it writes (the only ones)
 *   .docs-watch-state.json   path -> mtimeMs/size snapshot (gitignored)
 *   .docs-watch.log          one line per detected change (gitignored via *.log)
 *   docs/changelog.html      rows between <!-- changes:start --> / <!-- changes:end -->
 *   docs/<page>.html         the date inside <span class="stamp">...</span>
 *
 * Why git for the stamp: the stamp promises "last commit that touched this page",
 * so it must come from git, not from file mtimes or the wall clock.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";

const WATCH_PATHS = ["docs", "src", "script", "README.md"];
/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** Detection probe: true when present or presence-unknown; the following read/stat then fails loudly. */
const presentOrUnknown = (path: string): boolean => {
  try {
    statSync(path);
    return true;
  } catch (error) {
    return !provesAbsence(error);
  }
};

/** Entry names in docs/, or [] when docs/ is absent. Any other error (ELOOP, EACCES) fails loudly. */
const docsEntries = (root: string): string[] => {
  try {
    return readdirSync(join(root, "docs"));
  } catch (error) {
    if (provesAbsence(error)) return [];
    throw error;
  }
};

const LOG = ".docs-watch.log";
const STATE = ".docs-watch-state.json";
export const CHANGE_START = "<!-- changes:start -->";
export const CHANGE_END = "<!-- changes:end -->";
const LOG_MAX = 500;

const git = (args: string[]): string =>
  execFileSync("git", args, {
    encoding: "utf8",
    env: { ...process.env, TZ: "UTC" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const repoRoot = (): string => git(["rev-parse", "--show-toplevel"]);

export const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Non-merge commits, with mechanical stamp-refresh commits excluded, keep the
// freshness anchor stable across merges and across the restamp commit itself.
const ANCHOR_ARGS = ["--no-merges", "--grep=^docs: refresh", "--invert-grep", "-i"];
const STAMP_FORMAT = "--date=format:%Y-%m-%d %H:%M UTC";

// A repo with zero commits (or a git that fails) yields "unknown" instead of throwing — the
// historical behavior crashed `once` mid-scan, leaving the log appended but the state file
// never written (duplicating "baseline" forever).
const stampFor = (pageRel: string): string => {
  try {
    return git(["log", "-1", "--format=%cd", STAMP_FORMAT, ...ANCHOR_ARGS, "--", pageRel]) ||
      git(["log", "-1", "--format=%cd", STAMP_FORMAT, "--", pageRel]) ||
      "unknown";
  } catch {
    return "unknown";
  }
};

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
};

const watchedFiles = (root: string): string[] => {
  const files: string[] = [];
  for (const p of WATCH_PATHS) {
    const full = join(root, p);
    if (!presentOrUnknown(full)) continue;
    const st = statSync(full);
    if (st.isDirectory()) files.push(...walk(full));
    else if (st.isFile()) files.push(full);
  }
  return files;
};

export const loadState = (root: string): Record<string, string> => {
  const p = join(root, STATE);
  if (!presentOrUnknown(p)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(p, "utf8"));
  } catch (error) {
    // A coded fs failure (looped/unreadable state) must fail loudly instead of being rescanned as
    // a first run and overwritten by saveState. A vanished state file stays a silent {} baseline;
    // an unparseable one falls back to {} with a warning, never a crash in scan.
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && !provesAbsence(error)) throw error;
    if (!provesAbsence(error)) {
      console.error(`warning: could not parse docs-watch state ${p}; falling back to {} baseline`);
    }
    return {};
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !Object.values(parsed).every((value) => typeof value === "string")
  ) {
    console.error(`warning: invalid shape in docs-watch state ${p}; falling back to {} baseline`);
    return {};
  }
  return parsed as Record<string, string>;
};

const saveState = (root: string, files: string[]): void => {
  const state: Record<string, string> = {};
  for (const f of files) {
    try {
      const st = statSync(f);
      state[relative(root, f)] = `${st.mtimeMs}:${st.size}`;
    } catch {
      /* file vanished mid-scan */
    }
  }
  writeFileSync(join(root, STATE), JSON.stringify(state, null, 0));
};

const appendLog = (root: string, lines: string[]): void => {
  if (!lines.length) return;
  const p = join(root, LOG);
  const existing = presentOrUnknown(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
  const merged = [...existing, ...lines].slice(-LOG_MAX);
  writeFileSync(p, merged.join("\n") + "\n");
};

/** Rewrite the date inside every <span class="stamp"> in docs/*.html. Returns pages touched. */
const restampPages = (root: string): string[] => {
  const touched: string[] = [];
  const docsDir = join(root, "docs");
  for (const name of docsEntries(root)) {
    if (!name.endsWith(".html")) continue;
    const pageRel = `docs/${name}`;
    const full = join(docsDir, name);
    const html = readFileSync(full, "utf8");
    const stamp = stampFor(pageRel);
    const next = html.replace(
      /(<span class="stamp">)[^<]*(<\/span>)/,
      `$1${stamp}$2`,
    );
    if (next !== html) {
      writeFileSync(full, next);
      touched.push(pageRel);
    }
  }
  return touched;
};

/** One changelog row: calendar date, commit subject, source tag. */
interface ChangelogRow {
  readonly when: string;
  readonly what: string;
  readonly source: string;
}

/** Parse `%cd\t%s` git-log output into rows. Subjects may contain tabs (rest re-joined). */
export function parseChangelogLog(out: string): ChangelogRow[] {
  const rows: ChangelogRow[] = [];
  for (const line of out.split("\n").filter(Boolean)) {
    const [when, ...rest] = line.split("\t");
    rows.push({ when: when ?? "", what: rest.join("\t"), source: "commit" });
  }
  return rows;
}

/** The committed table is newest-first; returns a sorted copy (input order is left alone). */
export function sortRows(rows: ChangelogRow[]): ChangelogRow[] {
  return [...rows].sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0));
}

/** Render rows to the HTML table body (one `<tr>` per row, rows newest-first). */
export function renderRows(rows: ChangelogRow[]): string {
  return sortRows(rows)
    .map(
      (r) =>
        `<tr><td><code>${esc(r.when)}</code></td><td>${esc(r.what)}</td><td>${esc(r.source)}</td></tr>`,
    )
    .join("\n");
}

const changelogRows = (): string => {
  let out = "";
  try {
    out = git([
      "log",
      "--format=%cd\t%s",
      STAMP_FORMAT,
      "-30",
      ...ANCHOR_ARGS,
      "--",
      "docs/",
      "README.md",
      "src/",
      "script/",
    ]);
  } catch {
    /* not a git repo or no history: commit rows just stay empty */
  }
  // The HTML table is a pure function of git history so the committed page never
  // drifts. Working-tree (uncommitted) changes live in LOG and are shown by
  // `bun script/gate/docs-watch.ts log`; they stay out of the committed HTML.
  return renderRows(parseChangelogLog(out));
};

/** Extract the text inside the first `<span class="stamp">…</span>`, if any. */
export const extractStamp = (html: string): string | undefined =>
  /(<span class="stamp">)([^<]*)(<\/span>)/.exec(html)?.[2];

/** Per-page freshness verdict; undefined when the stamp matches the last commit touching the page. */
export function stampVerdict(pageRel: string, html: string, expected: string): string | undefined {
  const actual = extractStamp(html);
  if (actual === undefined) return `${pageRel}: no <span class="stamp"> found`;
  if (actual !== expected) return `${pageRel}: stamp "${actual}" trails last commit "${expected}"`;
  return undefined;
}

/** The table rows between the changes markers, trimmed; undefined when the markers are missing or inverted. */
export function sliceChangelogRows(html: string): string | undefined {
  const start = html.indexOf(CHANGE_START);
  const end = html.indexOf(CHANGE_END);
  if (start === -1 || end === -1 || end < start) return undefined;
  return html
    .slice(start + CHANGE_START.length, end)
    .replace(/\r\n/g, "\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");
}

/** Changelog freshness verdict; undefined when the committed rows match git history. */
export function changelogVerdict(actual: string, expected: string): string | undefined {
  return actual === expected
    ? undefined
    : "docs/changelog.html: changelog rows are stale (run `bun script/gate/docs-watch.ts once`)";
}

/** Resolve a local link against its page, returning undefined for non-file URLs. */
const localLinkTargetRel = (pageRel: string, href: string): string | undefined => {
  // A scheme (http:, mailto:, data:), an anchor or a protocol-relative URL never resolves against the tree.
  if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) return undefined;
  const target = href.replace(/[#?].*$/, "");
  if (!target) return undefined;
  return target.startsWith("/") ? join("docs", target) : join(dirname(pageRel), target);
};

/** True when a normalized target is outside the directory uploaded to GitHub Pages. */
const escapesDocsRoot = (targetRel: string): boolean => {
  const rel = relative("docs", targetRel);
  return rel === ".." || rel.startsWith(`..${sep}`);
};

/**
 * Relative links that climb above the published docs root 404 on GitHub Pages: the workflow uploads only
 * `docs/`, so a normalized path outside that directory resolves outside the deployed tree. Pure so it can be
 * unit-tested and reused.
 */
export function parentLinkVerdict(pageRel: string, html: string): string | undefined {
  const escapes: string[] = [];
  for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const href = match[1];
    if (!href) continue;
    const targetRel = localLinkTargetRel(pageRel, href);
    if (targetRel && escapesDocsRoot(targetRel)) escapes.push(href);
  }
  return escapes.length ? `${pageRel}: link(s) leave the docs root: ${escapes.join(", ")}` : undefined;
}

/**
 * Relative links whose target is missing under the published docs root 404 on GitHub Pages exactly
 * like an escaping one: a renamed or deleted page leaves every link to it dead. `exists` takes a
 * root-relative path so the scan stays pure enough to unit test; links that leave the root remain
 * `parentLinkVerdict`'s to report.
 */
export function brokenLinkVerdict(
  pageRel: string,
  html: string,
  exists: (targetRel: string) => boolean,
): string | undefined {
  const broken: string[] = [];
  for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const href = match[1];
    if (!href) continue;
    const targetRel = localLinkTargetRel(pageRel, href);
    if (!targetRel || escapesDocsRoot(targetRel)) continue;
    if (!exists(targetRel)) broken.push(href);
  }
  return broken.length ? `${pageRel}: link target(s) missing under docs/: ${broken.join(", ")}` : undefined;
}

/**
 * Structural verdict for a docs page: exactly one footer, no bare text after that footer, and
 * nothing renderable after `</html>`. The changelog keeps its behavior-change log in comments
 * after the close tag, so comments are stripped before the content checks — a raw prose line
 * in either place would render as visible text.
 */
export function pageStructureVerdict(pageRel: string, html: string): string | undefined {
  // Comments carry the behavior-change log and may quote markup; strip them before inspecting structure.
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  const footers = markup.match(/<footer\b/g)?.length ?? 0;
  if (footers !== 1) return `${pageRel}: expected exactly one <footer>, found ${footers}`;
  const close = markup.indexOf("</html>");
  if (close === -1) return `${pageRel}: no </html> found`;
  const trailing = markup.slice(close + "</html>".length).trim();
  if (trailing) return `${pageRel}: non-comment content after </html>: ${trailing.slice(0, 80)}`;
  // Only the stretch between the footer and the first script (or the body close) is in scope:
  // a script body is text by design, and everything past the footer is script/markup chrome.
  const afterFooter = markup.slice(markup.indexOf("</footer>") + "</footer>".length);
  const tail = afterFooter.split(/<script\b/)[0]?.split("</body>")[0] ?? "";
  const bareText = tail.replace(/<[^>]*>/g, "").trim();
  return bareText ? `${pageRel}: bare text after </footer>: ${bareText.slice(0, 80)}` : undefined;
}

/** The multi-line failure report: header, one `  - <failure>` per line, then the fix hint. */
export function formatFailures(failures: readonly string[]): string {
  return [
    "docs freshness check failed:",
    ...failures.map((failure) => `  - ${failure}`),
    "fix: bun script/gate/docs-watch.ts once   (then commit the result)",
  ].join("\n");
}

/** Read-only: pages whose stamp trails the last commit touching them (or has no stamp). */
const stalePages = (root: string): string[] => {
  const stale: string[] = [];
  const docsDir = join(root, "docs");
  for (const name of docsEntries(root)) {
    if (!name.endsWith(".html")) continue;
    const pageRel = `docs/${name}`;
    const html = readFileSync(join(docsDir, name), "utf8");
    const expected = stampFor(pageRel);
    const verdict = stampVerdict(pageRel, html, expected);
    if (verdict) stale.push(verdict);
  }
  return stale;
};

/** Read-only: changelog rows that do not match git history. Undefined when fresh. */
const staleChangelog = (root: string): string | undefined => {
  const page = join(root, "docs", "changelog.html");
  if (!presentOrUnknown(page)) return "docs/changelog.html is missing";
  const html = readFileSync(page, "utf8");
  const actual = sliceChangelogRows(html);
  if (actual === undefined)
    return "docs/changelog.html is missing the <!-- changes:start/end --> markers";
  return changelogVerdict(actual, changelogRows());
};

/** Read-only: pages whose relative links climb outside the published docs root. */
const escapingLinks = (root: string): string[] => {
  const failures: string[] = [];
  const docsDir = join(root, "docs");
  for (const name of docsEntries(root)) {
    if (!name.endsWith(".html")) continue;
    const verdict = parentLinkVerdict(`docs/${name}`, readFileSync(join(docsDir, name), "utf8"));
    if (verdict) failures.push(verdict);
  }
  return failures;
};

/** Read-only: pages whose relative links point at a file missing under docs/. */
const brokenLinks = (root: string): string[] => {
  const failures: string[] = [];
  const docsDir = join(root, "docs");
  for (const name of docsEntries(root)) {
    if (!name.endsWith(".html")) continue;
    const verdict = brokenLinkVerdict(`docs/${name}`, readFileSync(join(docsDir, name), "utf8"), (targetRel) =>
      existsSync(join(root, targetRel)),
    );
    if (verdict) failures.push(verdict);
  }
  return failures;
};

/** Read-only: pages with a duplicated/missing footer or renderable content after `</html>`. */
const malformedPages = (root: string): string[] => {
  const failures: string[] = [];
  const docsDir = join(root, "docs");
  for (const name of docsEntries(root)) {
    if (!name.endsWith(".html")) continue;
    const verdict = pageStructureVerdict(`docs/${name}`, readFileSync(join(docsDir, name), "utf8"));
    if (verdict) failures.push(verdict);
  }
  return failures;
};

const check = (root: string): number => {
  const stale = stalePages(root);
  const changelog = staleChangelog(root);
  if (changelog) stale.push(changelog);
  if (stale.length) {
    console.error(formatFailures(stale));
    return 1;
  }
  const linkFailures = [...escapingLinks(root), ...brokenLinks(root)];
  if (linkFailures.length) {
    console.error(
      ["docs link check failed (pages are published from docs/ as the root):", ...linkFailures.map((e) => `  - ${e}`)].join("\n"),
    );
    return 1;
  }
  const malformed = malformedPages(root);
  if (malformed.length) {
    console.error(
      ["docs page structure check failed:", ...malformed.map((e) => `  - ${e}`)].join("\n"),
    );
    return 1;
  }
  console.log("docs freshness check passed");
  return 0;
};

const renderChangelog = (root: string): boolean => {
  const page = join(root, "docs", "changelog.html");
  if (!presentOrUnknown(page)) return false;
  const html = readFileSync(page, "utf8");
  const start = html.indexOf(CHANGE_START);
  const end = html.indexOf(CHANGE_END);
  if (start === -1 || end === -1 || end < start) return false;
  const rows = changelogRows();
  const next = `${html.slice(0, start + CHANGE_START.length)}\n${rows}\n${html.slice(end)}`;
  if (next !== html) writeFileSync(page, next);
  return true;
};

const scan = (root: string, opts: { quiet?: boolean } = {}): void => {
  const files = watchedFiles(root);
  const statePath = join(root, STATE);
  const firstRun = !presentOrUnknown(statePath);
  const prev = loadState(root);
  const now: Record<string, string> = {};
  for (const f of files) {
    try {
      const st = statSync(f);
      now[relative(root, f)] = `${st.mtimeMs}:${st.size}`;
    } catch {
      /* vanished */
    }
  }
  const lines: string[] = [];
  const iso = new Date().toISOString();
  if (firstRun) {
    // Baseline snapshot: log one line, not one per file.
    lines.push(`${iso}\tbaseline\t${Object.keys(now).length} files watched`);
  } else {
    for (const [rel, sig] of Object.entries(now)) {
      if (!(rel in prev)) lines.push(`${iso}\tadded\t${rel}`);
      else if (prev[rel] !== sig) lines.push(`${iso}\tmodified\t${rel}`);
    }
    for (const rel of Object.keys(prev)) {
      if (!(rel in now)) lines.push(`${iso}\tremoved\t${rel}`);
    }
  }
  appendLog(root, lines);
  const restamped = restampPages(root);
  renderChangelog(root);
  saveState(root, files);
  if (!opts.quiet) {
    for (const l of lines) console.log(l);
    if (restamped.length) console.log(`stamped: ${restamped.join(", ")}`);
    if (!lines.length && !restamped.length) console.log("no changes");
  }
};

const watchDirs = (root: string): string[] => {
  const dirs: string[] = [];
  for (const p of WATCH_PATHS) {
    const full = join(root, p);
    if (!presentOrUnknown(full)) continue;
    if (statSync(full).isDirectory()) {
      dirs.push(full);
      for (const f of walk(full)) dirs.push(dirname(f));
    }
  }
  return [...new Set(dirs)];
};

const main = (): void => {
  const argv = process.argv.slice(2);
  const usage = "usage: bun script/gate/docs-watch.ts once|watch|log|check";
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage);
    return;
  }
  if (argv.length > 1) {
    console.error(usage);
    process.exit(2);
  }
  const cmd = argv[0] ?? "once";
  if (cmd !== "once" && cmd !== "watch" && cmd !== "log" && cmd !== "check") {
    console.error(usage);
    process.exit(2);
  }
  let root: string;
  try {
    root = repoRoot();
  } catch {
    console.error("docs-watch: not a git repo (git rev-parse --show-toplevel failed)");
    process.exit(2);
  }

  if (cmd === "log") {
    const p = join(root, LOG);
    if (!presentOrUnknown(p)) return console.log("(no log yet)");
    process.stdout.write(readFileSync(p, "utf8").split("\n").filter(Boolean).slice(-50).join("\n") + "\n");
    return;
  }

  if (cmd === "once") return scan(root);

  if (cmd === "check") process.exit(check(root));

  if (cmd === "watch") {
    scan(root, { quiet: true });
    let timer: ReturnType<typeof setTimeout> | null = null;
    // fs.watch is not recursive and reports nothing for directories created after startup,
    // so the watch set is re-derived and topped up on every debounced trigger. A shallow
    // watch on .git catches the index swap-via-rename that orphans a plain .git/index handle;
    // .git/refs/heads rides along for ref updates. Nested ref writes (refs/remotes, packed-refs)
    // are still out of scope — commits that rewrite neither the index nor a refs/heads ref need
    // a manual `docs-watch once`.
    const watched = new Set<string>(watchDirs(root));
    const trigger = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        scan(root, { quiet: true });
        for (const d of watchDirs(root)) {
          if (!watched.has(d)) {
            watched.add(d);
            watch(d, { persistent: true }, trigger);
          }
        }
      }, 300);
    };
    for (const d of watched) watch(d, { persistent: true }, trigger);
    for (const f of ["README.md", ".git", join(".git", "index"), join(".git", "refs", "heads")]) {
      const full = join(root, f);
      if (presentOrUnknown(full)) watch(full, { persistent: true }, trigger);
    }
    console.log(`docs-watch: watching ${watched.size} dirs + git metadata; Ctrl-C to stop`);
    return; // never resolves; the watchers keep the process alive
  }
};

if (import.meta.main) main();
