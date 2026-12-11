#!/usr/bin/env node
/**
 * Boundary check: the src/ import graph flows one way only.
 *
 * Layers (CONVENTIONS.md "This project", ADR 0001): `src/core` is pure/shared,
 * `src/runtime` (stateful) and `src/agents` (agent identities/prompts) sit
 * above it, and `src/plugin` (server wiring) and `src/tui` (client surfaces)
 * are the app layer. A value import may point downward or within its layer,
 * never upward. The two sibling pairs — plugin/tui and runtime/agents — never
 * import each other at all; shared contracts live in core or runtime/ports.
 *
 * Type-only imports are erased before runtime, so they may cross upward only
 * to the contract modules in TYPE_ONLY_CONTRACTS (`src/runtime/ports`,
 * `src/runtime/messaging` types); any other upward type edge fails.
 *
 * The four core -> agents edges in FACADE_EXCEPTIONS are the documented thin
 * facades (old core paths re-exporting the agents implementation). They are
 * inventoried exactly: an exception whose edge disappears fails as stale, so
 * the list can only shrink. Scoping to src/ only — packages/ and bin/ are
 * separate entry points behind their own surfaces.
 *
 * Run: node script/check-boundaries.mjs [root]   (root defaults to cwd)
 * Exit: 0 = graph satisfies the rule (or sole -h/--help usage), 1 = violation, bad argv, or no src/ graph found.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

const argv = process.argv.slice(2);
if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
  console.log("usage: node script/check-boundaries.mjs [root]");
  process.exit(0);
}
if (argv.length > 1 || argv[0] === "" || argv[0]?.startsWith("-")) {
  fail(["usage: node script/check-boundaries.mjs [root]", `unexpected argument: ${argv.join(" ")}`]);
}
const root = argv[0] ?? process.cwd();
const srcRoot = join(root, "src");

/** Layer rank per src/ subtree. Higher layers may import lower ones. */
const LAYER_OF_PREFIX = [
  ["src/core/", 0],
  ["src/runtime/", 1],
  ["src/agents/", 1],
  ["src/plugin/", 2],
  ["src/tui/", 2],
];

/**
 * Loose files directly under src/ are facades into a subtree; each takes its
 * target's layer. A new loose file or subtree is an error until it is
 * classified here — silence must never read as a pass.
 */
const LAYER_OF_LOOSE_FILE = new Map([
  ["src/index.ts", 2],
  ["src/harness.ts", 2],
  ["src/tui.tsx", 2],
  ["src/tui-history.tsx", 2],
  ["src/hud-card.tsx", 2],
  ["src/status-dialog.tsx", 2],
]);

/** Sibling layers that must never import each other, even type-only. */
const FORBIDDEN_CROSS_PAIRS = [
  ["src/plugin/", "src/tui/"],
  ["src/runtime/", "src/agents/"],
];

/** Upward type-only edges may target only these contract modules (extensionless). */
const TYPE_ONLY_CONTRACTS = new Set(["src/runtime/ports", "src/runtime/messaging"]);

/** Inventoried value edges: documented core facades re-exporting agents impls. */
const FACADE_EXCEPTIONS = [
  ["src/core/judging/evaluator-agent", "src/agents/evaluator"],
  ["src/core/judging/planner", "src/agents/planner"],
  ["src/core/prompts/evaluator", "src/agents/prompts/evaluator"],
  ["src/core/prompts/planner", "src/agents/prompts/planner"],
];

/** Remove line/block comments while preserving string and template literal contents (specifiers live there). */
function stripComments(src) {
  let out = "";
  let mode = "code";
  let quote = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1] ?? "";
    if (mode === "code") {
      if (c === "/" && next === "/") { mode = "line"; i++; continue; }
      if (c === "/" && next === "*") { mode = "block"; i++; continue; }
      if (c === '"' || c === "'") { mode = "string"; quote = c; out += c; continue; }
      if (c === "`") { mode = "template"; out += c; continue; }
      out += c;
    } else if (mode === "line") {
      if (c === "\n") { mode = "code"; out += c; }
    } else if (mode === "block") {
      if (c === "*" && next === "/") { mode = "code"; i++; }
      else if (c === "\n") out += c;
    } else if (mode === "string") {
      out += c;
      if (c === "\\") out += src[++i] ?? "";
      else if (c === quote) mode = "code";
    } else {
      out += c;
      if (c === "\\") out += src[++i] ?? "";
      else if (c === "`") mode = "code";
    }
  }
  return out;
}

/** True when an import/export clause binds types only (`import type …`, or every named binding `type`-marked). */
function clauseIsTypeOnly(clauseRaw) {
  const clause = clauseRaw.trim();
  if (/^type\s/.test(clause)) return true;
  const named = /^\{([\s\S]*)\}$/.exec(clause)?.[1];
  if (named === undefined) return false;
  const parts = named.split(",").map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => /^type\s/.test(part));
}

function layerOf(rel) {
  for (const [prefix, rank] of LAYER_OF_PREFIX) {
    if (rel.startsWith(prefix)) return rank;
  }
  return LAYER_OF_LOOSE_FILE.get(rel) ?? null;
}

function prefixOf(rel) {
  return rel.startsWith("src/core/") ? "src/core/"
    : rel.startsWith("src/runtime/") ? "src/runtime/"
    : rel.startsWith("src/agents/") ? "src/agents/"
    : rel.startsWith("src/plugin/") ? "src/plugin/"
    : rel.startsWith("src/tui/") ? "src/tui/"
    : null;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

function edgesOf(rel) {
  const text = stripComments(readFileSync(join(root, rel), "utf8"));
  const edges = [];
  const add = (specifier, typeOnly) => {
    if (!specifier.startsWith(".")) return;
    const resolved = normalize(join(dirname(rel), specifier)).replace(/\.(ts|tsx|mts|cts|js|jsx|mjs)$/, "");
    edges.push({ resolved, typeOnly });
  };
  for (const match of text.matchAll(/\b(?:import|export)\s+([^;'"]*?)\s+from\s+["']([^"']+)["']/g)) {
    add(match[2], clauseIsTypeOnly(match[1]));
  }
  for (const match of text.matchAll(/\bimport\s+["']([^"']+)["']/g)) {
    add(match[1], false);
  }
  for (const match of text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    add(match[1], false);
  }
  return edges;
}

function fail(lines) {
  console.error("check-boundaries: FAIL");
  for (const line of lines) console.error(`  ${line}`);
  process.exit(1);
}

if (!existsSync(srcRoot) || !statSync(srcRoot).isDirectory()) {
  fail([`no src/ directory under ${root} — refusing to pass an empty graph`]);
}

const files = walk(srcRoot).map((full) => relative(root, full)).sort();
if (files.length === 0) fail([`no .ts/.tsx files under ${srcRoot} — refusing to pass an empty graph`]);

const violations = [];
const presentFiles = new Set(files.map((rel) => rel.replace(/\.(ts|tsx)$/, "")));
const observedExceptions = new Set();
let edgeCount = 0;

for (const rel of files) {
  const fromRank = layerOf(rel);
  if (fromRank === null) {
    violations.push(`unclassified src file ${rel} — assign it a layer in script/check-boundaries.mjs`);
    continue;
  }
  const fromPrefix = prefixOf(rel);
  for (const edge of edgesOf(rel)) {
    if (!edge.resolved.startsWith("src/")) continue;
    edgeCount++;
    const toRank = layerOf(edge.resolved + ".ts") ?? layerOf(edge.resolved + ".tsx");
    const toPrefix = prefixOf(edge.resolved + "/");
    const label = `${rel} -> ${edge.resolved}${edge.typeOnly ? " (type-only)" : ""}`;
    if (toRank === null) {
      violations.push(`${label}: target is not a classified src layer`);
      continue;
    }
    const crossPair = FORBIDDEN_CROSS_PAIRS.some(([a, b]) =>
      (fromPrefix === a && toPrefix === b) || (fromPrefix === b && toPrefix === a));
    if (crossPair) {
      violations.push(`${label}: sibling layers never import each other; put the shared contract in core or runtime/ports`);
      continue;
    }
    if (edge.typeOnly) {
      const facadePair = FACADE_EXCEPTIONS.find(([from, to]) =>
        rel.replace(/\.(ts|tsx)$/, "") === from && edge.resolved === to);
      if (facadePair) observedExceptions.add(facadePair.join(" -> "));
      else if (toRank > fromRank && !TYPE_ONLY_CONTRACTS.has(edge.resolved)) {
        violations.push(`${label}: upward type-only imports may target only ${[...TYPE_ONLY_CONTRACTS].join(" and ")}`);
      }
      continue;
    }
    if (toRank > fromRank) {
      const exception = FACADE_EXCEPTIONS.find(([from, to]) =>
        rel.replace(/\.(ts|tsx)$/, "") === from && edge.resolved === to);
      if (exception) {
        observedExceptions.add(exception.join(" -> "));
      } else {
        violations.push(`${label}: value imports flow downward only (core < runtime/agents < plugin/tui)`);
      }
    }
  }
}

for (const [from, to] of FACADE_EXCEPTIONS) {
  if (presentFiles.has(from) && !observedExceptions.has(`${from} -> ${to}`)) {
    violations.push(`stale boundary exception ${from} -> ${to}: the facade edge is gone; delete the entry in script/check-boundaries.mjs`);
  }
}

if (violations.length > 0) fail(violations.sort());

console.log(`check-boundaries: ok (${files.length} src files, ${edgeCount} intra-src edges, ${observedExceptions.size} inventoried facade exceptions)`);
console.log("Boundary rule: core < runtime/agents < plugin/tui; plugin<->tui and runtime<->agents never import; type-only upward only to src/runtime/ports and src/runtime/messaging.");
