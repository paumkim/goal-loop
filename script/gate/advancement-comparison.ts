#!/usr/bin/env bun
/**
 * advancement-comparison: before/after metric comparison for the advancement ledger.
 *
 * Reads two git refs of one repository without checking out either tree and computes the
 * metrics the repo's own gates care about: tests (files, cases, gate scripts), bloat
 * (tracked files, markdown/source lines, changelog bytes), codequality complexity totals
 * and prompt-budget surface lines. Each metric is classified improved / regressed /
 * unchanged against its natural direction; needsImprovement lists regressions plus
 * metrics at or past 90% of their configured cap. The stored `metrics` array keeps only
 * changed or cap-pressure metrics (unchangedCount covers the rest) so ledger records
 * stay compact.
 *
 * Pure helpers are exported for unit tests; I/O stays in collect/compare and main().
 * Output is one JSON object on stdout. `advancement-checklist` attaches it to every
 * verdict record when this script exists in the compared tree.
 */
import { execFileSync } from "node:child_process";
import { parseCaps, type Caps as BloatCaps } from "./bloat-budget.ts";
import { analyzeSource, CAPS, summarize, type CodeQualityTotals, type MetricKey as CqMetricKey } from "./codequality.ts";
import { parseBudget, type SurfaceGroup } from "./prompt-budget.ts";

export const USAGE = "usage: bun script/gate/advancement-comparison.ts <repo> <old-ref> <new-ref>";
export const CAP_PRESSURE_PERCENT = 90;

export type Direction = "higher" | "lower";
export type MetricVerdict = "improved" | "regressed" | "unchanged";

export interface ComparisonMetric {
  readonly id: string;
  readonly group: string;
  readonly name: string;
  readonly before: number;
  readonly after: number;
  readonly delta: number;
  readonly verdict: MetricVerdict;
  readonly cap?: number;
  readonly capPercent?: number;
}

export interface AdvancementComparison {
  readonly old: string;
  readonly new: string;
  readonly metrics: readonly ComparisonMetric[];
  readonly improved: readonly string[];
  readonly regressed: readonly string[];
  readonly needsImprovement: readonly string[];
  readonly unchangedCount: number;
  readonly summary: { readonly improved: number; readonly regressed: number; readonly unchanged: number };
}

interface RefMetrics {
  readonly tests: { readonly testFiles: number; readonly testCases: number; readonly gateScripts: number };
  readonly bloat: {
    readonly trackedFiles: number;
    readonly markdownLines: number;
    readonly sourceLines: number;
    readonly changelogBytes: number;
  };
  readonly codequality: CodeQualityTotals;
  readonly prompt: Readonly<Record<string, number>>;
}

interface MetricDef {
  readonly id: string;
  readonly group: string;
  readonly name: string;
  readonly direction: Direction;
  readonly cap?: number;
  readonly read: (metrics: RefMetrics) => number;
}

const TEST_FILE = /\.test\.tsx?$/;
const SOURCE_FILE = /\.tsx?$/;
const GATE_SCRIPT = /\.(?:ts|tsx|js|jsx|mjs|cjs|sh)$/;
const TEST_CASE = /^[ \t]*(?:test|it)(?:\.[A-Za-z]+)?\s*\(/gm;

const lineCount = (text: string): number => {
  if (text.length === 0) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
};

export const listFiles = (repo: string, ref: string): string[] => {
  const listing = execFileSync("git", ["-C", repo, "ls-tree", "-r", "--name-only", "-z", ref], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return listing.split("\0").filter((file) => file.length > 0);
};

/** Read many blobs in one `git cat-file --batch` process; keeps gate runtime flat. */
const readBlobs = (repo: string, ref: string, files: readonly string[]): Map<string, string> => {
  if (files.length === 0) return new Map();
  const input = files.map((file) => `${ref}:${file}\n`).join("");
  const output = execFileSync("git", ["-C", repo, "cat-file", "--batch"], {
    input,
    maxBuffer: 128 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  }) as Buffer;
  const blobs = new Map<string, string>();
  let cursor = 0;
  for (const file of files) {
    const headerEnd = output.indexOf(0x0a, cursor);
    if (headerEnd === -1) throw new Error(`git cat-file --batch returned no header for ${file}`);
    const header = output.subarray(cursor, headerEnd).toString("utf8");
    cursor = headerEnd + 1;
    if (header.endsWith(" missing")) throw new Error(`object missing at ${ref}: ${file}`);
    const sizeText = header.split(" ")[2];
    const size = sizeText === undefined ? Number.NaN : Number(sizeText);
    if (!Number.isFinite(size) || size < 0) throw new Error(`unexpected git cat-file header for ${file}: ${header}`);
    const end = cursor + size;
    if (end > output.length) throw new Error(`truncated blob at ${ref}: ${file}`);
    blobs.set(file, output.subarray(cursor, end).toString("utf8"));
    cursor = end + 1;
  }
  return blobs;
};

const readRefFile = (repo: string, ref: string, path: string): string | undefined => {
  try {
    return execFileSync("git", ["-C", repo, "show", `${ref}:${path}`], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return undefined;
  }
};

const matchesGroup = (file: string, group: SurfaceGroup): boolean => {
  const inPath = group.paths.some((target) => {
    const clean = target.replace(/\/+$/, "");
    return file === clean || file.startsWith(`${clean}/`);
  });
  if (!inPath) return false;
  return group.extensions.length === 0 || group.extensions.some((extension) => file.endsWith(extension));
};

const promptLines = (
  files: readonly string[],
  contents: ReadonlyMap<string, string>,
  groups: readonly SurfaceGroup[],
): Record<string, number> => {
  const groupOf = new Map<string, string>();
  for (const group of groups) {
    for (const file of files) {
      if (!groupOf.has(file) && matchesGroup(file, group)) groupOf.set(file, group.name);
    }
  }
  const totals: Record<string, number> = {};
  for (const group of groups) totals[group.name] = 0;
  for (const [file, group] of groupOf) totals[group] = (totals[group] ?? 0) + lineCount(contents.get(file) ?? "");
  return totals;
};

export const collectRefMetrics = (
  repo: string,
  ref: string,
  promptGroups: readonly SurfaceGroup[],
): RefMetrics => {
  const files = listFiles(repo, ref);
  const contents = readBlobs(repo, ref, files);
  const testFiles = files.filter((file) => TEST_FILE.test(file));
  let testCases = 0;
  for (const file of testFiles) testCases += (contents.get(file) ?? "").match(TEST_CASE)?.length ?? 0;
  const sourceFiles = files.filter((file) => file.startsWith("src/"));
  const codequality = summarize(
    sourceFiles
      .filter((file) => SOURCE_FILE.test(file))
      .flatMap((path) => analyzeSource(path, contents.get(path) ?? "")),
  );
  return {
    tests: {
      testFiles: testFiles.length,
      testCases,
      gateScripts: files.filter((file) => file.startsWith("script/gate/") && GATE_SCRIPT.test(file)).length,
    },
    bloat: {
      trackedFiles: files.length,
      markdownLines: files
        .filter((file) => file.endsWith(".md"))
        .reduce((total, file) => total + lineCount(contents.get(file) ?? ""), 0),
      sourceLines: sourceFiles.reduce((total, file) => total + lineCount(contents.get(file) ?? ""), 0),
      changelogBytes: Buffer.byteLength(contents.get("docs/changelog.html") ?? ""),
    },
    codequality,
    prompt: promptLines(files, contents, promptGroups),
  };
};

const cq = (key: CqMetricKey) => (metrics: RefMetrics): number => metrics.codequality[key];

const bloatCapsOf = (repo: string, ref: string): BloatCaps | undefined => {
  const text = readRefFile(repo, ref, "script/gate/bloat-budget.json");
  if (text === undefined) return undefined;
  try {
    return parseCaps(text);
  } catch {
    return undefined;
  }
};

const promptGroupsOf = (repo: string, ref: string): SurfaceGroup[] => {
  const text = readRefFile(repo, ref, "script/gate/prompt-budget.json");
  if (text === undefined) return [];
  try {
    return parseBudget(text).groups as SurfaceGroup[];
  } catch {
    return [];
  }
};

const metricDefs = (promptGroups: readonly SurfaceGroup[], bloatCaps?: BloatCaps): MetricDef[] => {
  const defs: MetricDef[] = [
    { id: "tests.testFiles", group: "tests", name: "testFiles", direction: "higher", cap: bloatCaps?.testFiles, read: (m) => m.tests.testFiles },
    { id: "tests.testCases", group: "tests", name: "testCases", direction: "higher", read: (m) => m.tests.testCases },
    { id: "tests.gateScripts", group: "tests", name: "gateScripts", direction: "higher", read: (m) => m.tests.gateScripts },
    { id: "bloat.trackedFiles", group: "bloat", name: "trackedFiles", direction: "lower", cap: bloatCaps?.trackedFiles, read: (m) => m.bloat.trackedFiles },
    { id: "bloat.markdownLines", group: "bloat", name: "markdownLines", direction: "lower", cap: bloatCaps?.markdownLines, read: (m) => m.bloat.markdownLines },
    { id: "bloat.sourceLines", group: "bloat", name: "sourceLines", direction: "lower", cap: bloatCaps?.sourceLines, read: (m) => m.bloat.sourceLines },
    { id: "bloat.changelogBytes", group: "bloat", name: "changelogBytes", direction: "lower", cap: bloatCaps?.changelogBytes, read: (m) => m.bloat.changelogBytes },
    { id: "codequality.functions", group: "codequality", name: "functions", direction: "lower", cap: CAPS.functions, read: cq("functions") },
    { id: "codequality.worstCognitive", group: "codequality", name: "worstCognitive", direction: "lower", cap: CAPS.worstCognitive, read: cq("worstCognitive") },
    { id: "codequality.totalCognitive", group: "codequality", name: "totalCognitive", direction: "lower", cap: CAPS.totalCognitive, read: cq("totalCognitive") },
    { id: "codequality.worstCyclomatic", group: "codequality", name: "worstCyclomatic", direction: "lower", cap: CAPS.worstCyclomatic, read: cq("worstCyclomatic") },
    { id: "codequality.totalCyclomatic", group: "codequality", name: "totalCyclomatic", direction: "lower", cap: CAPS.totalCyclomatic, read: cq("totalCyclomatic") },
    { id: "codequality.maxNesting", group: "codequality", name: "maxNesting", direction: "lower", cap: CAPS.maxNesting, read: cq("maxNesting") },
    { id: "codequality.worstNpath", group: "codequality", name: "worstNpath", direction: "lower", cap: CAPS.worstNpath, read: cq("worstNpath") },
    { id: "codequality.worstExits", group: "codequality", name: "worstExits", direction: "lower", cap: CAPS.worstExits, read: cq("worstExits") },
    { id: "codequality.totalExits", group: "codequality", name: "totalExits", direction: "lower", cap: CAPS.totalExits, read: cq("totalExits") },
    ...promptGroups.map((group): MetricDef => ({
      id: `prompt.${group.name}`,
      group: "prompt",
      name: group.name,
      direction: "lower",
      cap: group.lines,
      read: (m) => m.prompt[group.name] ?? 0,
    })),
  ];
  return defs;
};

export const classifyMetric = (direction: Direction, before: number, after: number): MetricVerdict => {
  if (after === before) return "unchanged";
  return (direction === "higher" ? after > before : after < before) ? "improved" : "regressed";
};

const formatMetric = (metric: ComparisonMetric): string =>
  `${metric.id} ${metric.before} -> ${metric.after} (${metric.delta > 0 ? "+" : ""}${metric.delta})`;

const formatCap = (metric: ComparisonMetric): string => {
  if (metric.cap === undefined || metric.cap <= 0) return "";
  if (metric.after > metric.cap) return `, over cap ${metric.cap}`;
  return metric.capPercent === undefined ? "" : `, ${metric.capPercent}% of cap ${metric.cap}`;
};

const underCapPressure = (metric: ComparisonMetric): boolean =>
  metric.cap !== undefined &&
  metric.cap > 0 &&
  (metric.after > metric.cap || (metric.capPercent ?? 0) >= CAP_PRESSURE_PERCENT);

export const compareSnapshots = (
  oldRef: string,
  newRef: string,
  before: RefMetrics,
  after: RefMetrics,
  defs: readonly MetricDef[],
): AdvancementComparison => {
  const allMetrics: ComparisonMetric[] = defs.map((def) => {
    const prior = def.read(before);
    const next = def.read(after);
    const delta = next - prior;
    const capPercent =
      def.cap !== undefined && def.cap > 0 ? Math.round((next / def.cap) * 1000) / 10 : undefined;
    return {
      id: def.id,
      group: def.group,
      name: def.name,
      before: prior,
      after: next,
      delta,
      verdict: classifyMetric(def.direction, prior, next),
      ...(def.cap !== undefined ? { cap: def.cap } : {}),
      ...(capPercent !== undefined ? { capPercent } : {}),
    };
  });
  const metrics = allMetrics.filter(
    (metric) => metric.verdict !== "unchanged" || underCapPressure(metric),
  );
  const improved = allMetrics.filter((metric) => metric.verdict === "improved").map(formatMetric);
  const regressed = allMetrics.filter((metric) => metric.verdict === "regressed").map(formatMetric);
  const needsImprovement = allMetrics
    .filter((metric) => metric.verdict === "regressed" || underCapPressure(metric))
    .map((metric) => `${formatMetric(metric)}${formatCap(metric)}`);
  const unchangedCount = allMetrics.filter((metric) => metric.verdict === "unchanged").length;
  return {
    old: oldRef,
    new: newRef,
    metrics,
    improved,
    regressed,
    needsImprovement,
    unchangedCount,
    summary: { improved: improved.length, regressed: regressed.length, unchanged: unchangedCount },
  };
};

export const compareRefs = (repo: string, oldRef: string, newRef: string): AdvancementComparison => {
  const promptGroups = promptGroupsOf(repo, newRef);
  const bloatCaps = bloatCapsOf(repo, newRef);
  const defs = metricDefs(promptGroups, bloatCaps);
  return compareSnapshots(
    oldRef,
    newRef,
    collectRefMetrics(repo, oldRef, promptGroups),
    collectRefMetrics(repo, newRef, promptGroups),
    defs,
  );
};

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
    console.log(USAGE);
    return;
  }
  if (args.length !== 3 || args.some((arg) => arg.length === 0 || arg.startsWith("-"))) {
    console.error(USAGE);
    process.exit(2);
  }
  const [repo, oldRef, newRef] = args as [string, string, string];
  let comparison: AdvancementComparison;
  try {
    comparison = compareRefs(repo, oldRef, newRef);
  } catch (error) {
    console.error(`advancement-comparison: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  console.log(JSON.stringify(comparison));
}

if (import.meta.main) main();
