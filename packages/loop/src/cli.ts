import { Engine, type Decision } from "./engine.ts";
import { LiveOpenCode } from "./opencode.ts";
import { loadConfig, loadConfigFromDir, initConfig } from "./config.ts";
import { Q } from "./queue.ts";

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

function parse(argv: string[]): Args {
  const [cmd, ...tail] = argv;
  const out: Args = { cmd: cmd ?? "status", rest: [] };
  for (let i = 0; i < tail.length; i++) {
    const a = tail[i];
    if (a === "--parent") out.parent = tail[++i];
    else if (a === "--dir") out.dir = tail[++i];
    else if (a === "--min") out.min = Number(tail[++i]);
    else if (a === "--stale-ms") out.staleMs = Number(tail[++i]);
    else if (a === "--cooldown-ms") out.cooldownMs = Number(tail[++i]);
    else if (a === "--agent") out.agent = tail[++i];
    else if (a === "--keep") out.keep = Number(tail[++i]);
    else if (a === "--max-loops") out.maxLoops = Number(tail[++i]);
    else out.rest.push(a);
  }
  return out;
}

function usage(): void {
  console.log(`loop — a queue that keeps the parent worker fed.

Commands:
  init --parent <ses_id> [--dir <loop-dir>] [--min 3] [--stale-ms 600000] [--cooldown-ms 120000] [--agent general] [--max-loops 5]
      Write config and create an empty queue. The loop closes after max-loops completed goals.
  start "<objective>" --parent <ses_id> [--dir <loop-dir>] [--max-loops 5] [options]
      Start a fresh loop: reset the queue, queue the objective, dispatch it now.
  add <text>              Add a goal (used by the planner subagent).
  tick                    One event: stock queue, dispatch next goal if free.
  done <id> "<summary>"   Mark a goal done, then dispatch next immediately.
  status                  Show queue counts.
  drop <id>               Drop one goal by id.
  stop                    Stop the loop: drop pending goals and close it until the next start.
  compact [--keep 20]     Trim old done goals and planner markers.

All commands accept --dir <loop-dir> to point at a queue other than <cwd>/${".term/loop"}.
Run from the repo that has .term/loop/config.json.`);
}

function main(): void {
  const args = parse(process.argv.slice(2));
  if (args.cmd === "help" || args.cmd === "--help" || args.cmd === "-h") {
    usage();
    return;
  }

  if (args.cmd === "init") {
    if (!args.parent) throw new Error("loop init needs --parent <session-id>");
    const cfg = initConfig(initArgs(args));
    console.log(`loop: initialized ${cfg.dir} for parent ${cfg.parent}`);
    return;
  }

  if (args.cmd === "start") {
    const objective = args.rest.join(" ").trim();
    if (!objective) throw new Error("loop start needs an objective");
    if (!args.parent) throw new Error("loop start needs --parent <session-id>");
    const cfg = initConfig(initArgs(args));
    const engine = new Engine(cfg, new LiveOpenCode());
    const { id, decision } = engine.start(objective);
    console.log(`loop: started ${id} — ${objective}`);
    printDecision(decision);
    return;
  }

  const cfg = args.dir ? loadConfigFromDir(args.dir) : loadConfig();
  const engine = new Engine(cfg, new LiveOpenCode());

  if (args.cmd === "add") {
    const text = args.rest.join(" ").trim();
    if (!text) throw new Error("loop add needs goal text");
    const r = engine.add(text);
    console.log(`loop: ${r.added ? "added" : "duplicate"} ${r.id} — ${text}`);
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
    Q.drop(engine.queuePath, id, Date.now(), "dropped");
    console.log(`loop: dropped ${id}`);
    return;
  }

  if (args.cmd === "stop" || args.cmd === "clear") {
    Q.stop(engine.queuePath, Date.now(), "stopped");
    console.log("loop: stopped — pending goals dropped; the loop is closed until the next start.");
    return;
  }

  if (args.cmd === "status") {
    const s = engine.status();
    console.log(`loop: queued=${s.queued} active=${s.active} done=${s.done} dropped=${s.dropped}`);
    console.log(`loop: completed=${s.done}/${s.maxLoops} remaining=${s.remaining}${s.complete ? " (complete)" : ""}${s.stopped ? " (stopped)" : ""}`);
    console.log(`loop: queue=${s.goalFile}`);
    return;
  }

  if (args.cmd === "compact") {
    const r = Q.compact(engine.queuePath, args.keep ?? 20);
    console.log(`loop: compacted — kept ${r.kept}, removed ${r.removed}`);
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
  console.log(`loop: ${d.action} — ${d.reason}`);
  if (d.goal) console.log(`loop: goal ${d.goal.id}: ${d.goal.text}`);
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
