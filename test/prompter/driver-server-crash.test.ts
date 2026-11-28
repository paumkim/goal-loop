/** A server that dies mid-task must end the poll loop now, not after the 20-minute wall clock. */
import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { runTask } from "../../src/prompter/driver.ts"
import { DEFAULT_CONFIG } from "../../src/prompter/defaults.ts"
import { sleep } from "../../src/prompter/util.ts"

/** Minimal OpenCode HTTP stub: enough for startup and one active goal poll, then we kill it. */
const stubServer = `#!/usr/bin/env node
const http = require("node:http");
const fs = require("node:fs");
const at = process.argv.indexOf("--port");
const port = Number(process.argv[at + 1]);
fs.writeFileSync(process.env.OPENCODE_STUB_PID, String(process.pid));
fs.writeFileSync(process.env.OPENCODE_STUB_READY, "ready");
const json = (res, value, status) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
};
http.createServer((req, res) => {
  req.resume();
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/api/info") return json(res, { version: "test", pid: process.pid }, 200);
  if (url.pathname === "/api/command") return json(res, { data: [{ name: "goal" }] }, 200);
  if (url.pathname === "/api/session" && req.method === "POST") return json(res, { data: { id: "s1" } }, 200);
  if (url.pathname === "/api/session/s1/command") {
    fs.writeFileSync(process.env.OPENCODE_STUB_GOAL, "sent");
    res.writeHead(204); res.end(); return;
  }
  if (url.pathname === "/api/event") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    return;
  }
  if (url.pathname === "/api/rpc/goal/get") {
    return json(res, { output: { goal: { status: "active", reason: "working" } } }, 200);
  }
  res.writeHead(404); res.end();
}).listen(port, "127.0.0.1");
`

describe("runTask server crash", () => {
  test(
    "killing the server mid-task fails fast with a crash reason",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "prompter-crash-"))
      const bin = path.join(dir, "bin")
      mkdirSync(bin)
      const exe = path.join(bin, "opencode")
      writeFileSync(exe, stubServer)
      chmodSync(exe, 0o755)
      const repo = path.join(dir, "repo")
      const worktree = path.join(dir, "worktree")
      mkdirSync(repo)
      mkdirSync(worktree)
      const pidFile = path.join(dir, "pid")
      const readyFile = path.join(dir, "ready")
      const goalFile = path.join(dir, "goal-sent")
      const saved = {
        path: process.env.PATH,
        home: process.env.PROMPTER_HOME,
        pid: process.env.OPENCODE_STUB_PID,
        ready: process.env.OPENCODE_STUB_READY,
        goal: process.env.OPENCODE_STUB_GOAL,
      }
      let pid: number | undefined
      try {
        process.env.OPENCODE_STUB_PID = pidFile
        process.env.OPENCODE_STUB_READY = readyFile
        process.env.OPENCODE_STUB_GOAL = goalFile
        process.env.PROMPTER_HOME = dir
        process.env.PATH = `${bin}${saved.path ? `:${saved.path}` : ""}`

        const started = Date.now()
        const running = runTask({
          repo, worktree, objective: "crash probe",
          config: { ...DEFAULT_CONFIG, plugin: "", pollMs: 500, maxSpendUsd: 0, maxTokens: 0, maxWallMsPerTask: 60_000 },
          shouldStop: () => undefined,
          onLog: () => {},
        })
        const deadline = Date.now() + 8_000
        while ((!existsSync(goalFile) || !existsSync(readyFile)) && Date.now() < deadline) await sleep(20)
        expect(existsSync(readyFile)).toBe(true)
        expect(existsSync(goalFile)).toBe(true)
        pid = Number(readFileSync(pidFile, "utf8"))
        expect(Number.isInteger(pid) && pid > 0).toBe(true)
        process.kill(pid, "SIGKILL")

        const result = await running
        expect(Date.now() - started).toBeLessThan(10_000)
        expect(result.status).toBe("failed")
        expect(result.reason).toMatch(/server exited|SIGKILL/)
      } finally {
        if (pid) { try { process.kill(pid, "SIGKILL") } catch { /* already gone */ } }
        process.env.PATH = saved.path ?? ""
        if (saved.home === undefined) delete process.env.PROMPTER_HOME
        else process.env.PROMPTER_HOME = saved.home
        if (saved.pid === undefined) delete process.env.OPENCODE_STUB_PID
        else process.env.OPENCODE_STUB_PID = saved.pid
        if (saved.ready === undefined) delete process.env.OPENCODE_STUB_READY
        else process.env.OPENCODE_STUB_READY = saved.ready
        if (saved.goal === undefined) delete process.env.OPENCODE_STUB_GOAL
        else process.env.OPENCODE_STUB_GOAL = saved.goal
      }
    },
    20_000,
  )
})
