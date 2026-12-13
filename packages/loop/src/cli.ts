import { existsSync } from "node:fs";
import { Engine, type Decision } from "./engine.ts";
import { LiveOpenCode } from "./opencode.ts";
import { loadConfig, loadConfigFromDir, initConfig } from "./config.ts";
import { Q } from "./queue.ts";
import { errorText } from "./errors.ts";

// Mirrors packages/repo-map: --version prints this constant; keep it in sync with package.json (test pins both).
const VERSION = "0.1.0";

interface Args {
  cmd: string;
  rest: string[];
  parent?: string;
  dir?: string;
  min?: number;
  staleMs?: number;
  cooldownMs?: number;
  agent?: string;
  keep?: number;
  maxLoops?: number;
}

const VALUE_FLAGS = new Set(["--parent", "--dir", "--min", "--stale-ms", "--cooldown-ms", "--agent", "--keep", "--max-loops"]);
// Valued flags only some commands read (usage scopes them per command; --dir is the
// all-commands exception). Accepting one elsewhere would silently drop the caller's intent.
const FLAG_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  "--parent": ["init", "start"], "--min": ["init", "start"], "--stale-ms": ["init", "start"],
  "--cooldown-ms": ["init", "start"], "--agent": ["init", "start"], "--max-loops": ["init", "start"], "--keep": ["compact"],
};
const STRUCTURED_COMMANDS = new Set(["init", "tick", "status", "stop", "clear", "compact", "drop"]);
const FREE_TEXT_COMMANDS = new Set(["start", "add", "done"]);
const NO_ARG_COMMANDS = new Set(["status", "tick", "stop", "clear", "init", "compact"]);
const KNOWN_COMMANDS = new Set(["help", "--help", "-h", "init", "start", "add", "tick", "done", "status", "drop", "stop", "clear", "compact"]);

/** The token after a known flag: absent, blank, or flag-shaped means the value is missing. */
function flagValue(tail: string[], index: number, flag: string): string {
  const flagToken = tail[index + 1];
  if (flagToken === undefined || flagToken.trim() === "" || flagToken.startsWith("--")) throw new Error(`${flag} needs a value`);
  return flagToken;
}

function parse(argv: string[]): Args {
  const [cmd, ...tail] = argv;
  if ((cmd === "help" || cmd === "--help" || cmd === "-h") && tail.length > 0) throw new Error("-h/--help must be the only argument");
  if ((cmd === "--version" || cmd === "version") && tail.length > 0) throw new Error("--version must be the only argument");
  const out: Args = { cmd: cmd ?? "status", rest: [] };
  const seenValueFlags = new Set<string>();
  for (let i = 0; i < tail.length; i++) {
    const a = tail[i];
    if (a === undefined) continue;
    // `--flag=value` splits like the sibling CLIs (repo-map, harness, local-context):
    // every guard below keys on the flag name, so the `=` form gets the same
    // duplicate, applicability, and missing-value refusals as the space form.
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const name = eq === -1 ? a : a.slice(0, eq);
    const inline = eq === -1 ? undefined : a.slice(eq + 1);
    // A repeated valued flag is ambiguous (last-win would silently pick a different
    // parent/dir/etc.), so fail before consuming its value.
    if (VALUE_FLAGS.has(name)) {
      if (seenValueFlags.has(name)) throw new Error(`${name} given twice`);
      seenValueFlags.add(name);
      const appliesTo = FLAG_COMMANDS[name];
      if (appliesTo !== undefined && KNOWN_COMMANDS.has(out.cmd) && !appliesTo.includes(out.cmd)) {
        throw new Error(`${name} only applies to ${appliesTo.join(" and ")}`);
      }
    }
    // The raw value of a valued flag: inline after `=`, else the next token (which
    // flagValue still refuses when absent or flag-shaped). An empty inline is missing.
    const takeValue = (): string => {
      if (inline !== undefined) {
        if (inline.trim() === "") throw new Error(`${name} needs a value`);
        return inline;
      }
      const value = flagValue(tail, i, name);
      i += 1;
      return value;
    };
    const takeNumber = (): number => {
      const parsed = Number(takeValue());
      if (!Number.isFinite(parsed)) throw new Error(`${name} needs a number`);
      return parsed;
    };
    switch (name) {
      case "--parent": out.parent = takeValue(); break;
      case "--dir": out.dir = takeValue(); break;
      case "--agent": out.agent = takeValue(); break;
      case "--min": out.min = takeNumber(); break;
      case "--stale-ms": out.staleMs = takeNumber(); break;
      case "--cooldown-ms": out.cooldownMs = takeNumber(); break;
      case "--keep": out.keep = takeNumber(); break;
      case "--max-loops": out.maxLoops = takeNumber(); break;
      default:
        // Unknown long flags fail loud before free text begins, so a typo'd flag is not
        // silently swallowed into a structured command or pollutes the first goal token.
        // Once free text has started (add/start/done), `--words` are user text and pass.
        if (a.startsWith("--") && (STRUCTURED_COMMANDS.has(out.cmd) || (FREE_TEXT_COMMANDS.has(out.cmd) && out.rest.length === 0))) {
          throw new Error(`unknown flag: ${a}`);
        }
        out.rest.push(a);
    }
  }
  if (NO_ARG_COMMANDS.has(out.cmd) && out.rest.length > 0) throw new Error(`${out.cmd} takes no arguments`);
  if (out.cmd === "drop" && out.rest.length !== 1) throw new Error("loop drop needs a goal id");
  return out;
}

function usage(): void {
  process.stdout.write(`loop — a queue that keeps the parent worker fed.

Commands:
  init --parent <ses_id> [--dir <loop-dir>] [--min 3] [--stale-ms 600000] [--cooldown-ms 120000] [--agent general] [--max-loops 5]
      Write config and create an empty queue. The loop closes after max-loops completed goals.
  start "<objective>" --parent <ses_id> [--dir <loop-dir>] [--max-loops 5] [options]
      Start a fresh loop: reset the queue, queue the objective, dispatch it now.
  add <text>              Add a goal (used by the planner subagent).
  tick                    One event: stock queue, dispatch next goal if free.
  done <id> "<summary>"   Mark a goal done, then dispatch next immediately.
  status                  Show queue counts.
  drop <id>               Drop one pending (queued/active) goal by id.
  stop (alias clear)      Stop the loop: drop pending goals and close it until the next start.
  compact [--keep 20]     Trim old done goals and planner markers.
  help (-h/--help)      Show this help.
  --version, version    Print the version (must be the only argument).

All commands accept --dir <loop-dir> to point at a queue other than <cwd>/${".goal-loop/loop"}.
Run from the repo that has .goal-loop/loop/config.json.` + "\n");
}

function main(): void {
  const args = parse(process.argv.slice(2));
  if (args.cmd === "help" || args.cmd === "--help" || args.cmd === "-h") {
    usage();
    return;
  }

  if (args.cmd === "--version" || args.cmd === "version") {
    process.stdout.write(`loop ${VERSION}\n`);
    return;
  }

  // Reject unknown commands before any config load/write, so a typo reports usage
  // instead of a misleading "no config" error in a fresh directory.
  if (!KNOWN_COMMANDS.has(args.cmd)) {
    usage();
    process.exitCode = 1;
    return;
  }

  if (args.cmd === "init") {
    if (!args.parent) throw new Error("loop init needs --parent <session-id>");
    const cfg = initConfig(initArgs(args));
    // `init` starts a new loop: a stopped queue stays closed and a completed one stays
    // `complete` until the next start/init, so either closed state resets to a fresh tally.
    // A live queue is left untouched — repointing a dead parent with `init --parent`
    // must not lose queued goals. A fresh directory has no queue file yet, and the
    // usage promises init creates an empty one.
    const queuePath = `${cfg.dir}/queue.jsonl`;
    if (!existsSync(queuePath) || Q.isStopped(queuePath) || Q.count(queuePath, "done") >= cfg.maxLoops) Q.reset(queuePath);
    process.stdout.write(`loop: initialized ${cfg.dir} for parent ${cfg.parent}` + "\n");
    return;
  }

  if (args.cmd === "start") {
    const objective = args.rest.join(" ").trim();
    if (!objective) throw new Error("loop start needs an objective");
    if (!args.parent) throw new Error("loop start needs --parent <session-id>");
    const cfg = initConfig(initArgs(args));
    const engine = new Engine(cfg, new LiveOpenCode());
    const { id, decision } = engine.start(objective);
    process.stdout.write(`loop: started ${id} — ${objective}` + "\n");
    printDecision(decision);
    return;
  }

  const cfg = args.dir ? loadConfigFromDir(args.dir) : loadConfig();
  const engine = new Engine(cfg, new LiveOpenCode());

  if (args.cmd === "add") {
    const text = args.rest.join(" ").trim();
    if (!text) throw new Error("loop add needs goal text");
    const r = engine.add(text);
    process.stdout.write(`loop: ${r.added ? "added" : "duplicate"} ${r.id} — ${text}` + "\n");
    return;
  }

  if (args.cmd === "done") {
    const [id, ...summaryParts] = args.rest;
    if (!id) throw new Error("loop done needs a goal id");
    const d = engine.done(id, summaryParts.join(" ").trim());
    printDecision(d);
    return;
  }

  if (args.cmd === "tick") {
    printDecision(engine.tick());
    return;
  }

  if (args.cmd === "drop") {
    const id = args.rest[0];
    if (!id) throw new Error("loop drop needs a goal id");
    if (Q.drop(engine.queuePath, id, Date.now(), "dropped")) process.stdout.write(`loop: dropped ${id}` + "\n");
    else process.stdout.write(`loop: ${id} is not a pending goal (done, dropped or stopped); nothing dropped` + "\n");
    return;
  }

  if (args.cmd === "stop" || args.cmd === "clear") {
    Q.stop(engine.queuePath, Date.now(), "stopped");
    process.stdout.write("loop: stopped — pending goals dropped; the loop is closed until the next start." + "\n");
    return;
  }

  if (args.cmd === "status") {
    const s = engine.status();
    process.stdout.write(`loop: queued=${s.queued} active=${s.active} done=${s.done} dropped=${s.dropped}` + "\n");
    process.stdout.write(`loop: completed=${s.done}/${s.maxLoops} remaining=${s.remaining}${s.complete ? " (complete)" : ""}${s.stopped ? " (stopped)" : ""}` + "\n");
    process.stdout.write(`loop: queue=${s.goalFile}` + "\n");
    return;
  }

  if (args.cmd === "compact") {
    const r = Q.compact(engine.queuePath, args.keep ?? 20);
    process.stdout.write(`loop: compacted — kept ${r.kept}, removed ${r.removed}` + "\n");
    return;
  }

  usage();
  process.exitCode = 1;
}

function initArgs(args: Args) {
  return {
    parent: args.parent as string,
    ...(args.dir ? { dir: args.dir } : {}),
    minQueue: args.min,
    staleMs: args.staleMs,
    planCooldownMs: args.cooldownMs,
    plannerAgent: args.agent,
    maxLoops: args.maxLoops,
  };
}

function printDecision(d: Decision): void {
  process.stdout.write(`loop: ${d.action} — ${d.reason}` + "\n");
  if (d.goal) process.stdout.write(`loop: goal ${d.goal.id}: ${d.goal.text}` + "\n");
}

try {
  main();
} catch (e) {
  console.error(errorText(e));
  process.exitCode = 1;
}
