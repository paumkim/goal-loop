/**
 * Install/uninstall application for provider install plans. Four kinds:
 * write (our file), copy (our packaged file, e.g. the Pi extension),
 * append-block (marker-delimited block inside a user file), json-merge
 * (deep merge with array-append-by-identity, for hook configs). Every
 * mutation backs up first (`<file>.bak-<timestamp>`, never overwritten);
 * uninstall removes exactly what install added — a file the user edited
 * since install is left in place and reported.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InstallFile } from "./types.ts";
import { assertProjectPathContained } from "./project-path-containment.ts";

export const BLOCK_START = "<!-- goal-loop:harness:start -->";
export const BLOCK_END = "<!-- goal-loop:harness:end -->";

type InstallAction = "created" | "updated" | "unchanged" | "removed" | "kept-modified" | "skipped";

interface InstallResult {
  readonly path: string;
  readonly kind: InstallFile["kind"];
  readonly action: InstallAction;
}

interface InstallOptions {
  readonly packageDir: string;
  /** Set for project-scope plans; global plans deliberately retain symlink behavior. */
  readonly projectRoot?: string;
  readonly dryRun?: boolean;
  readonly now?: () => number;
}

function guardPath(opts: InstallOptions, path: string): void {
  if (opts.projectRoot !== undefined) assertProjectPathContained(opts.projectRoot, path);
}

function guardPlan(plan: readonly InstallFile[], opts: InstallOptions): void {
  if (opts.projectRoot === undefined) return;
  for (const file of plan) guardPath(opts, file.path);
}

function blockText(block: string): string {
  return `${BLOCK_START}\n${block}\n${BLOCK_END}`;
}

function backup(path: string, opts: InstallOptions & { readonly now: () => number }): void {
  if (!existsSync(path)) return;
  const stamp = new Date(opts.now()).toISOString().replace(/[:.]/g, "-");
  let target = `${path}.bak-${stamp}`;
  for (let i = 1; ; i++) {
    guardPath(opts, target);
    if (!existsSync(target)) break;
    target = `${path}.bak-${stamp}-${i}`;
  }
  renameSync(path, target);
}

function readOrEmpty(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function writeWithBackup(path: string, content: string, opts: InstallOptions & { readonly now: () => number }): InstallAction {
  guardPath(opts, path);
  const existed = existsSync(path);
  const existing = existed ? readFileSync(path, "utf8") : undefined;
  if (existing === content) return "unchanged";
  if (opts.dryRun) return existed ? "updated" : "created";
  // Edit through a symlink: the bytes live at its real path, so renaming the
  // link into the backup would detach it and leave the linked file stale.
  const target = existed ? realpathSync(path) : path;
  guardPath(opts, target);
  // backup renames the original away, so capture its mode before writing a fresh file.
  const mode = existed ? statSync(target).mode & 0o7777 : undefined;
  guardPath(opts, dirname(target));
  mkdirSync(dirname(target), { recursive: true });
  if (existed) backup(target, opts);
  guardPath(opts, target);
  writeFileSync(target, content, "utf8");
  if (mode !== undefined) chmodSync(target, mode);
  return existed ? "updated" : "created";
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object") {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    const ka = Object.keys(ra).sort();
    const kb = Object.keys(rb).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && deepEqual(ra[k], rb[k]));
  }
  return false;
}

/** Identity of a command handler: its invocation (type + command + args), ignoring sibling fields such as timeout. */
function commandHandlerId(value: unknown): string | undefined {
  if (!isPlainObject(value) || typeof value.command !== "string") return undefined;
  return JSON.stringify([value.type ?? null, value.command, value.args ?? null]);
}

/** Identity of an array item: a handler, a hook group (by its handlers), or undefined for plain values. */
function arrayItemId(value: unknown): string | undefined {
  const direct = commandHandlerId(value);
  if (direct !== undefined) return direct;
  if (!isPlainObject(value) || !Array.isArray(value.hooks) || value.hooks.length === 0) return undefined;
  const ids = value.hooks.map(commandHandlerId);
  return ids.every((id) => id !== undefined) ? JSON.stringify(["hooks", ids]) : undefined;
}

/** Array items match by deep equality, or by handler-command identity when both carry one. */
function sameArrayItem(a: unknown, b: unknown): boolean {
  if (deepEqual(a, b)) return true;
  const id = arrayItemId(a);
  return id !== undefined && id === arrayItemId(b);
}

/** Deep-merge `value` into `doc`: objects recurse, arrays append items not already present (by deep equality, or handler-command identity for hook entries). A matched hook entry is replaced by the canonical value in place, and later duplicates of it are dropped. */
function mergeJson(doc: unknown, value: unknown): unknown {
  if (Array.isArray(doc) && Array.isArray(value)) {
    const out: unknown[] = [...doc];
    for (const item of value) {
      const index = out.findIndex((existing) => sameArrayItem(existing, item));
      if (index === -1) out.push(item);
      else {
        out[index] = item;
        for (let later = out.length - 1; later > index; later--) if (sameArrayItem(out[later], item)) out.splice(later, 1);
      }
    }
    return out;
  }
  if (isPlainObject(doc) && isPlainObject(value)) {
    const out: Record<string, unknown> = { ...doc };
    for (const [key, v] of Object.entries(value)) out[key] = key in out ? mergeJson(out[key], v) : v;
    return out;
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Remove every subtree of `doc` matching a part of `value` (deep equality, or handler-command identity for hook entries), so a user timeout edit cannot strand our entry (uninstall of a json-merge). */
function removeJson(doc: unknown, value: unknown): unknown {
  if (deepEqual(doc, value)) return undefined;
  if (Array.isArray(doc) && Array.isArray(value)) {
    const kept = doc.filter((item) => !value.some((v) => sameArrayItem(item, v)));
    return kept.length === 0 && kept.length < doc.length ? undefined : kept;
  }
  if (isPlainObject(doc) && isPlainObject(value)) {
    const out: Record<string, unknown> = { ...doc };
    for (const [key, v] of Object.entries(value)) {
      if (!(key in out)) continue;
      const next = removeJson(out[key], v);
      if (next === undefined) delete out[key];
      else out[key] = next;
    }
    return out;
  }
  if (Array.isArray(doc)) return doc.filter((item) => !sameArrayItem(item, value));
  return doc;
}

/**
 * Locate every well-formed marker pair: a start whose next marker is its end.
 * A stray start or end (a partial write or user edit) must not pair across user
 * content and turn install/uninstall into a deletion of everything between.
 * Multiple well-formed pairs are all returned so duplicates can be collapsed.
 */
function findBlocks(text: string): { readonly start: number; readonly end: number }[] {
  const blocks: { readonly start: number; readonly end: number }[] = [];
  let searchFrom = 0;
  for (;;) {
    const start = text.indexOf(BLOCK_START, searchFrom);
    if (start === -1) return blocks;
    const afterStart = start + BLOCK_START.length;
    const end = text.indexOf(BLOCK_END, afterStart);
    if (end === -1) return blocks;
    const nestedStart = text.indexOf(BLOCK_START, afterStart);
    if (nestedStart !== -1 && nestedStart < end) {
      searchFrom = nestedStart;
      continue;
    }
    blocks.push({ start, end });
    searchFrom = end + BLOCK_END.length;
  }
}

/** Remove one block and only the separator newlines install added around it. */
function removeBlockAt(text: string, block: { readonly start: number; readonly end: number }): string {
  const before = text.slice(0, block.start).replace(/\n+$/, "");
  const after = text.slice(block.end + BLOCK_END.length).replace(/^\n+/, "");
  return before === "" ? after : after === "" ? `${before}\n` : `${before}\n${after}`;
}

function applyAppendBlock(path: string, block: string, opts: InstallOptions & { readonly now: () => number }): InstallAction {
  const wrapped = blockText(block);
  const existing = readOrEmpty(path);
  const [first, ...duplicates] = findBlocks(existing);
  let next: string;
  if (first !== undefined) {
    let body = existing;
    for (const duplicate of duplicates.reverse()) body = removeBlockAt(body, duplicate);
    next = body.slice(0, first.start) + wrapped + body.slice(first.end + BLOCK_END.length);
  } else if (!existing) {
    next = `${wrapped}\n`;
  } else {
    next = `${existing.endsWith("\n") ? existing : `${existing}\n`}\n${wrapped}\n`;
  }
  if (next === existing) return "unchanged";
  return writeWithBackup(path, next, opts);
}

function removeAppendBlock(path: string, opts: InstallOptions & { readonly now: () => number }): InstallAction {
  const existing = readOrEmpty(path);
  const blocks = findBlocks(existing);
  if (blocks.length === 0) return "unchanged";
  if (opts.dryRun) return "updated";
  // Remove every well-formed block and only the separator newlines install added around
  // them. Normalizing the whole file would also collapse newline runs inside the user's text.
  let next = existing;
  for (const block of [...blocks].reverse()) next = removeBlockAt(next, block);
  return writeWithBackup(path, next, opts);
}

function applyJsonMerge(path: string, value: unknown, opts: InstallOptions & { readonly now: () => number }): InstallAction {
  const existing = readOrEmpty(path);
  let doc: unknown = {};
  if (existing.trim()) {
    try {
      doc = JSON.parse(existing);
    } catch {
      throw new Error(`refusing to merge into unparseable JSON: ${path}`);
    }
  }
  const merged = mergeJson(doc, value);
  // A semantic no-op must leave the user's file bytes (and backup list) untouched.
  if (deepEqual(merged, doc)) return "unchanged";
  const content = `${JSON.stringify(merged, null, 2)}\n`;
  if (content === existing) return "unchanged";
  return writeWithBackup(path, content, opts);
}

function removeJsonMerge(path: string, value: unknown, opts: InstallOptions & { readonly now: () => number }): InstallAction {
  const existing = readOrEmpty(path);
  if (!existing.trim()) return "unchanged";
  let doc: unknown;
  try {
    doc = JSON.parse(existing);
  } catch {
    return "kept-modified";
  }
  const next = removeJson(doc, value);
  if (deepEqual(next ?? {}, doc)) return "unchanged";
  const content = `${JSON.stringify(next ?? {}, null, 2)}\n`;
  if (content === existing) return "unchanged";
  return writeWithBackup(path, content, opts);
}

function resolveContent(file: Extract<InstallFile, { kind: "write" } | { kind: "copy" }>, opts: InstallOptions): string {
  if (file.kind === "write") return file.content;
  const source = join(opts.packageDir, file.from);
  if (!existsSync(source)) throw new Error(`install source missing: ${source}`);
  return readFileSync(source, "utf8");
}

export function applyInstall(plan: readonly InstallFile[], opts: InstallOptions): InstallResult[] {
  guardPlan(plan, opts);
  const withNow = { ...opts, now: opts.now ?? Date.now };
  const results: InstallResult[] = [];
  for (const file of plan) {
    let action: InstallAction;
    switch (file.kind) {
      case "write":
      case "copy":
        action = writeWithBackup(file.path, resolveContent(file, opts), withNow);
        if (!opts.dryRun && "executable" in file && file.executable) {
          try {
            // Also repair a lost execute bit when the content already matches: reinstall is the repair path.
            if (action !== "unchanged" || (statSync(file.path).mode & 0o111) === 0) chmodSync(file.path, 0o755);
          } catch { /* best effort */ }
        }
        break;
      case "append-block":
        action = applyAppendBlock(file.path, file.block, withNow);
        break;
      case "json-merge":
        action = applyJsonMerge(file.path, file.value, withNow);
        break;
    }
    results.push({ path: file.path, kind: file.kind, action });
  }
  return results;
}

function removeExactFile(path: string, opts: InstallOptions): void {
  if (opts.dryRun) return;
  // Uninstall removes the bytes install wrote; for a symlink leaf those bytes
  // live at the real path, so unlink the target and keep the user's link.
  const target = existsSync(path) ? realpathSync(path) : path;
  guardPath(opts, target);
  unlinkSync(target);
}
export function removeInstall(plan: readonly InstallFile[], opts: InstallOptions): InstallResult[] {
  guardPlan(plan, opts);
  const withNow = { ...opts, now: opts.now ?? Date.now };
  const results: InstallResult[] = [];
  for (const file of plan) {
    let action: InstallAction;
    switch (file.kind) {
      case "write":
      case "copy": {
        const current = existsSync(file.path) ? readFileSync(file.path, "utf8") : undefined;
        if (current === undefined) action = "unchanged";
        else if (current === resolveContent(file, opts)) {
          removeExactFile(file.path, opts);
          action = "removed";
        } else action = "kept-modified";
        break;
      }
      case "append-block":
        action = removeAppendBlock(file.path, withNow);
        break;
      case "json-merge":
        action = removeJsonMerge(file.path, file.value, withNow);
        break;
    }
    results.push({ path: file.path, kind: file.kind, action });
  }
  return results;
}
