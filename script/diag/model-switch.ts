#!/usr/bin/env bun
/**
 * model-switch: switch the model used by OpenCode session tabs, in one command.
 *
 * The local HttpApi's `session.switchModel` takes effect from the session's next model
 * call; no TUI interaction is needed. Run from the project directory whose tabs you want
 * to switch (tabs are scoped to cwd), or pass explicit session ids.
 *
 * Commands
 *   model-switch tabs <model>                switch every top-level tab in this cwd
 *   model-switch set <model> <id> [id...]    switch named sessions
 *   model-switch list                        show recent models and their variants
 *   model-switch help                        print this reference
 *
 * A leading model argument with no command is shorthand for `tabs <model>`, so the
 * common case is `bun run model opencode/hy4-flash-free`. Add `--dry-run` to print the
 * plan instead of calling the API.
 *
 * Model form: `provider/id` or `provider/id#variant`, e.g. opencode/hy4-flash-free#high.
 * A bare id or name matches the most recent model from ~/.local/state/opencode/model.json.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type ModelRef = { id: string; providerID: string; variant?: string };
export type RecentModel = { providerID: string; modelID: string };
export type ModelCatalog = { recent: readonly RecentModel[]; variants: Readonly<Record<string, string>> };
export type SessionRef = {
  id: string;
  parentID?: string;
  title?: string;
  location?: { directory?: string };
  model?: ModelRef;
};

/** Parse an explicit `provider/id` or `provider/id#variant` reference. */
export function parseModelRef(input: string): ModelRef | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  const hash = trimmed.indexOf("#");
  const base = hash >= 0 ? trimmed.slice(0, hash) : trimmed;
  const rawVariant = hash >= 0 ? trimmed.slice(hash + 1).trim() : "";
  if (hash >= 0 && !rawVariant) return undefined;
  const slash = base.indexOf("/");
  if (slash <= 0 || slash === base.length - 1) return undefined;
  const providerID = base.slice(0, slash);
  const id = base.slice(slash + 1);
  return rawVariant ? { providerID, id, variant: rawVariant } : { providerID, id };
}

/** Resolve an explicit ref or a bare id/name against OpenCode's recent-model catalog. */
export function resolveModel(input: string, catalog: ModelCatalog): ModelRef | undefined {
  const explicit = parseModelRef(input);
  if (explicit) {
    if (explicit.variant) return explicit;
    const saved = catalog.variants[`${explicit.providerID}/${explicit.id}`];
    return saved ? { ...explicit, variant: saved } : explicit;
  }
  const needle = input.trim().toLowerCase();
  if (!needle) return undefined;
  const match = catalog.recent.find((entry) => {
    const full = `${entry.providerID}/${entry.modelID}`.toLowerCase();
    const id = entry.modelID.toLowerCase();
    return full === needle || id === needle || id.endsWith(`/${needle}`);
  });
  if (!match) return undefined;
  const variant = catalog.variants[`${match.providerID}/${match.modelID}`];
  return variant
    ? { providerID: match.providerID, id: match.modelID, variant }
    : { providerID: match.providerID, id: match.modelID };
}

/** The JSON body accepted by `session.switchModel`. */
export function switchBody(ref: ModelRef): string {
  return JSON.stringify({ model: ref });
}

/** Top-level sessions whose cwd is this project; child sessions are excluded. */
export function topLevelTabs(sessions: readonly SessionRef[], cwd: string): SessionRef[] {
  if (!Array.isArray(sessions)) return [];
  return sessions.filter(
    (session) =>
      session !== null &&
      typeof session === "object" &&
      !Array.isArray(session) &&
      !(session as SessionRef).parentID &&
      (session as SessionRef).location?.directory === cwd,
  );
}

export function formatRef(ref: ModelRef): string {
  return `${ref.providerID}/${ref.id}${ref.variant ? `#${ref.variant}` : ""}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readModelCatalog(home: string): ModelCatalog {
  const file = join(home, ".local", "state", "opencode", "model.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    // Absent (ENOENT/ENOTDIR) catalogs stay empty; a coded fs failure
    // (looped/unreadable model.json) fails loudly instead.
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { recent: [], variants: {} };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`invalid shape in model catalog ${file}: could not parse JSON`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`invalid shape in model catalog ${file}: expected an object with recent/variant`);
  }
  if (parsed.recent !== undefined && !Array.isArray(parsed.recent)) {
    throw new Error(`invalid shape in model catalog ${file}: recent must be an array`);
  }
  if (parsed.variant !== undefined && !isRecord(parsed.variant)) {
    throw new Error(`invalid shape in model catalog ${file}: variant must be an object`);
  }
  const recent: RecentModel[] = [];
  for (const entry of parsed.recent ?? []) {
    if (!isRecord(entry)) continue;
    if (typeof entry.providerID !== "string" || typeof entry.modelID !== "string") continue;
    recent.push({ providerID: entry.providerID, modelID: entry.modelID });
  }
  const variants: Record<string, string> = {};
  for (const [variantKey, variantValue] of Object.entries(parsed.variant ?? {})) {
    if (typeof variantValue === "string") variants[variantKey] = variantValue;
  }
  return { recent, variants };
}

function api<T>(args: string[]): T | undefined {
  try {
    const out = execFileSync("opencode", ["api", ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return (JSON.parse(out) as { data: T }).data;
  } catch {
    return undefined;
  }
}

function errorText(err: unknown): string {
  if (err && typeof err === "object" && "stderr" in err) {
    const stderr = (err as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim()) return stderr.trim();
  }
  return String(err);
}

function switchSession(id: string, ref: ModelRef, dryRun: boolean): boolean {
  const data = switchBody(ref);
  if (dryRun) {
    console.log(`[dry-run] ${id} <- ${data}`);
    return true;
  }
  try {
    execFileSync(
      "opencode",
      ["api", "session.switchModel", "--param", `sessionID=${id}`, "--data", data],
      { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] },
    );
    return true;
  } catch (err) {
    console.error(`failed ${id}: ${errorText(err)}`);
    return false;
  }
}

function help(): void {
  console.log(`model-switch — switch the model used by OpenCode session tabs

  bun run model tabs <model>              switch every top-level tab in this cwd
  bun run model set <model> <id> [id...]  switch named sessions
  bun run model list                      show recent models and variants
  bun run model <model>                   shorthand for 'tabs <model>'

Model form: provider/id or provider/id#variant (e.g. opencode/hy4-flash-free#high).
Add --dry-run to print the plan without calling the API.`);
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.filter((arg) => arg === "--dry-run").length > 1) {
    console.error("model-switch: duplicate --dry-run");
    process.exitCode = 1;
    return;
  }
  const dryRun = argv.includes("--dry-run");
  const args = argv.filter((arg) => arg !== "--dry-run");
  const command = args[0] ?? "help";

  // --dry-run only modifies a command; filtered away it must not leave a phantom help.
  if (args.length === 0 && dryRun) {
    console.error("model-switch: --dry-run requires a command");
    process.exitCode = 1;
    return;
  }

  if (command === "help" || command === "--help" || command === "-h") {
    if (dryRun) {
      console.error("model-switch: -h/--help must be the only argument");
      process.exitCode = 1;
      return;
    }
    if (args.length > 1) {
      console.error(`model-switch: unexpected extra argument(s) for help: ${args.slice(1).join(" ")}`);
      process.exitCode = 1;
      return;
    }
    help();
    return;
  }

  const catalog = readModelCatalog(process.env.HOME ?? "");

  if (command === "list") {
    if (args.length > 1) {
      console.error(`model-switch: unexpected extra argument(s) for list: ${args.slice(1).join(" ")}`);
      process.exitCode = 1;
      return;
    }
    if (dryRun) {
      console.error("model-switch: --dry-run does not apply to list");
      process.exitCode = 1;
      return;
    }
    if (catalog.recent.length === 0) {
      console.log("no recent models in ~/.local/state/opencode/model.json");
      return;
    }
    for (const entry of catalog.recent) {
      const key = `${entry.providerID}/${entry.modelID}`;
      const variant = catalog.variants[key];
      console.log(variant ? `${key}#${variant}` : key);
    }
    return;
  }

  // A bare name that resolves in the catalog is the documented `tabs` shorthand;
  // an unresolvable bare token keeps today's help instead.
  if (command !== "tabs" && command !== "set" && !command.includes("/") && !resolveModel(command, catalog)) {
    help();
    process.exitCode = 1;
    return;
  }

  if (command === "tabs" && args.length > 2) {
    console.error(`model-switch: unexpected extra argument(s) for tabs: ${args.slice(2).join(" ")}`);
    process.exitCode = 1;
    return;
  }
  if (command !== "tabs" && command !== "set" && args.length > 1) {
    console.error(`model-switch: unexpected extra argument(s): ${args.slice(1).join(" ")} (shorthand takes exactly one model)`);
    process.exitCode = 1;
    return;
  }

  const modelArg = command === "tabs" || command === "set" ? args[1] : command;
  if (!modelArg) {
    console.error(`model-switch: missing model for ${command}`);
    process.exitCode = 1;
    return;
  }
  const ref = resolveModel(modelArg, catalog);
  if (!ref) {
    console.error(`model-switch: cannot resolve model "${modelArg}" (try 'list' or pass provider/id)`);
    process.exitCode = 1;
    return;
  }

  let ids: string[];
  if (command === "set") {
    ids = args.slice(2);
    if (ids.length === 0) {
      console.error("model-switch: `set` needs at least one session id");
      process.exitCode = 1;
      return;
    }
    const invalidSessionId = ids.find((id) => id.trim() === "" || id.startsWith("-"));
    if (invalidSessionId !== undefined) {
      console.error(`model-switch: invalid session id "${invalidSessionId}"`);
      process.exitCode = 1;
      return;
    }
  } else {
    const sessions = api<SessionRef[]>(["session.list"]);
    if (!Array.isArray(sessions)) {
      console.error("model-switch: `opencode api session.list` failed (invalid shape: expected an array of sessions)");
      process.exitCode = 1;
      return;
    }
    ids = topLevelTabs(sessions, process.cwd()).map((session) => session.id);
    if (ids.length === 0) {
      console.log("model-switch: no top-level tabs in this project");
      return;
    }
  }

  let failed = 0;
  for (const id of ids) {
    if (!switchSession(id, ref, dryRun)) failed += 1;
  }
  const verb = dryRun ? "would switch" : "switched";
  console.log(`model-switch: ${verb} ${ids.length - failed}/${ids.length} session(s) to ${formatRef(ref)}`);
  if (failed > 0) process.exitCode = 1;
}

if (import.meta.main) main();
