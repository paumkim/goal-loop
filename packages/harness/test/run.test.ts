import { describe, expect, test } from "bun:test";
import { providerById } from "../src/registry.ts";
import { bindGenerate, generateWith, probeVersion, probeVersionDetailed, runProcess, tail } from "../src/run.ts";
import { safeHead, safeTail } from "../src/text.ts";
import type { GenerateRequest, HarnessProvider } from "../src/types.ts";

const CWD = process.cwd();

/** Run a node one-liner through the real spawn path. */
const nodeRun = (script: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}) =>
  runProcess(process.execPath, ["-e", script], { cwd: CWD, ...opts });

/** A real provider's shape with the command/parser swapped for a fixture. */
const fakeProvider = (over: Partial<HarnessProvider> = {}): HarnessProvider => ({
  ...providerById("opencode"),
  generateCommand: () => ({ file: "fake-bin", args: ["--flag"] }),
  parseGenerateOutput: (stdout: string) => stdout.trim(),
  ...over,
});

const req: GenerateRequest = { prompt: "do the thing", cwd: CWD };

/** One assistant message in Pi's message_end JSONL shape, which oh-my-pi parses. */
const PI_TEXT = JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } });

describe("runProcess", () => {
  test("captures stdout, stderr and the exit code", async () => {
    const captured = await nodeRun('process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 3');
    expect(captured).toEqual({ code: 3, stdout: "out", stderr: "err" });
  });

  test("preserves UTF-8 characters split across output chunks", async () => {
    const captured = await nodeRun(`
      const stdout = Buffer.from("😀");
      const stderr = Buffer.from("€");
      process.stdout.write(stdout.subarray(0, 2));
      process.stderr.write(stderr.subarray(0, 1));
      setTimeout(() => {
        process.stdout.write(stdout.subarray(2));
        process.stderr.write(stderr.subarray(1));
      }, 50);
    `);
    expect(captured).toEqual({ code: 0, stdout: "😀", stderr: "€" });
  });

  test("the capture tail never starts on an orphan low surrogate", () => {
    expect(tail("abc", 5)).toBe("abc");
    expect(tail("abcde", 3)).toBe("cde");
    // The cut lands on the emoji's low half: drop the pair whole instead of keeping half.
    expect(tail("ab\u{1F600}cd", 3)).toBe("cd");
    // A cut right after a complete pair keeps it.
    expect(tail("ab\u{1F600}cd", 4)).toBe("\u{1F600}cd");
  });

  test("head and tail cuts land on clean UTF-16 boundaries", () => {
    const emoji = "\u{1F600}"; // two code units: a high half then a low half
    expect(safeHead(`ab${emoji}cd`, 3)).toBe("ab"); // between the halves: drop the high half too
    expect(safeHead(`ab${emoji}cd`, 4)).toBe(`ab${emoji}`);
    expect(safeTail(`ab${emoji}cd`, 3)).toBe("cd"); // window starts on the low half: skip it
    expect(safeTail(`ab${emoji}cd`, 4)).toBe(`${emoji}cd`);
    // A corrupt budget clamps instead of propagating NaN.
    expect(safeHead("abc", Number.NaN)).toBe("");
    expect(safeTail("abc", Number.NaN)).toBe("");
    // A malformed run of unpaired halves is skipped whole, not one unit: one step would
    // still leave an orphan at the cut.
    expect(safeHead("\uD800\uD800x", 2)).toBe("");
    expect(safeTail("x\uDC00\uDC00", 2)).toBe("");
  });

  test("feeds stdin and closes it", async () => {
    const closed = await nodeRun("process.stdin.pipe(process.stdout)", {});
    expect(closed.code).toBe(0);
    expect(closed.stdout).toBe("");
    const fed = await runProcess(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], { cwd: CWD, stdin: "hello" });
    expect(fed).toEqual({ code: 0, stdout: "hello", stderr: "" });
  });
  test("a child that exits before reading all stdin does not crash on EPIPE", async () => {
    const early = await runProcess(process.execPath, ["-e", "process.exit(0)"], { cwd: CWD, stdin: "x".repeat(2_000_000) });
    expect(early).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("a missing binary is named in the rejection", async () => {
    await expect(runProcess("definitely-not-a-real-binary-xyz", [], { cwd: CWD })).rejects.toThrow(
      /harness binary not found on PATH: definitely-not-a-real-binary-xyz/,
    );
  });

  test("times out, kills the hung child and rejects", async () => {
    const started = Date.now();
    await expect(nodeRun("setTimeout(() => {}, 10_000)", { timeoutMs: 150 })).rejects.toThrow(/timed out after 150ms/);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("a beyond-timer-range timeoutMs clamps instead of timing out in ~1ms", async () => {
    // Above 2^31-1 the timeout timer overflows (Bun fires it in ~1ms), so a huge ceiling must let a 0.3s child finish.
    const late = await nodeRun("setTimeout(() => process.stdout.write('late'), 300)", { timeoutMs: Number.MAX_SAFE_INTEGER });
    expect(late.code).toBe(0);
    expect(late.stdout).toContain("late");
  });

  test("abort kills a running child", async () => {
    const controller = new AbortController();
    const pending = nodeRun("setTimeout(() => {}, 10_000)", { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    const aborted = await pending;
    expect(aborted.code).toBeNull();
  });

  test("an already-aborted signal kills before the child can run", async () => {
    const controller = new AbortController();
    controller.abort();
    const killed = await nodeRun("process.exit(0)", { signal: controller.signal });
    expect(killed.code).toBeNull();
  });

  test("capture is tail-bounded", async () => {
    const bounded = await nodeRun('process.stdout.write("x".repeat(5_000_000) + "END")');
    expect(bounded.stdout.length).toBe(4_000_000);
    expect(bounded.stdout.endsWith("END")).toBe(true);
  });
});

describe("generateWith", () => {
  test("returns the parsed text and forwards cwd/timeout to the runner", async () => {
    let seen: unknown;
    const run = async (file: string, args: readonly string[], opts: { cwd: string; timeoutMs?: number }) => {
      seen = { file, args, opts };
      return { code: 0, stdout: "ok\n", stderr: "" };
    };
    expect(await generateWith(fakeProvider(), { ...req, cwd: "/somewhere" }, { run, timeoutMs: 1234 })).toBe("ok");
    expect(seen).toMatchObject({ file: "fake-bin", args: ["--flag"], opts: { cwd: "/somewhere", timeoutMs: 1234 } });
  });

  test("spawns the installed alias when the declared binary is absent", async () => {
    const seen: string[] = [];
    const run = async (file: string) => {
      seen.push(file);
      return { code: 0, stdout: PI_TEXT, stderr: "" };
    };
    const ohMyPi = providerById("oh-my-pi");
    await generateWith(ohMyPi, req, { run, findBinary: (name) => (name === "oh-my-pi" ? "/bin/oh-my-pi" : undefined) });
    expect(seen).toEqual(["oh-my-pi"]);
  });

  test("keeps the declared binary when it is installed", async () => {
    const seen: string[] = [];
    const run = async (file: string) => {
      seen.push(file);
      return { code: 0, stdout: PI_TEXT, stderr: "" };
    };
    await generateWith(providerById("oh-my-pi"), req, { run, findBinary: (name) => `/bin/${name}` });
    expect(seen).toEqual(["omp"]);
  });

  test("keeps the declared binary when no alias is installed", async () => {
    const seen: string[] = [];
    const run = async (file: string) => {
      seen.push(file);
      return { code: 0, stdout: PI_TEXT, stderr: "" };
    };
    await generateWith(providerById("oh-my-pi"), req, { run, findBinary: () => undefined });
    expect(seen).toEqual(["omp"]);
  });

  test("a parser failure carries the stderr detail", async () => {
    const provider = fakeProvider({
      parseGenerateOutput: () => {
        throw new Error("bad json");
      },
    });
    await expect(
      generateWith(provider, req, { run: async () => ({ code: 0, stdout: "", stderr: "boom detail\n" }) }),
    ).rejects.toThrow(/opencode generation failed: bad json \(boom detail\)/);
  });

  test("a hostile parser failure renders the unprintable fallback instead of throwing while reporting", async () => {
    const provider = fakeProvider({
      parseGenerateOutput: () => {
        throw Object.create(null);
      },
    });
    await expect(
      generateWith(provider, req, { run: async () => ({ code: 0, stdout: "", stderr: "" }) }),
    ).rejects.toThrow(/generation failed: \[unprintable value\]/);
  });

  test("the parser failure wins over a non-zero exit", async () => {
    const provider = fakeProvider({
      parseGenerateOutput: () => {
        throw new Error("unreadable");
      },
    });
    await expect(
      generateWith(provider, req, { run: async () => ({ code: 1, stdout: "", stderr: "err-detail" }) }),
    ).rejects.toThrow(/opencode generation failed: unreadable \(err-detail\)/);
  });

  test("a non-zero exit reports stderr", async () => {
    await expect(
      generateWith(fakeProvider(), req, { run: async () => ({ code: 2, stdout: "partial", stderr: "kaput" }) }),
    ).rejects.toThrow(/opencode generation exited 2: kaput/);
  });
  test("a stderr JSON error record surfaces its message on parser failure", async () => {
    await expect(
      generateWith(providerById("cline"), req, {
        run: async () => ({ code: 1, stdout: "", stderr: '{"type":"error","message":"cline requires re-authentication."}\n' }),
      }),
    ).rejects.toThrow(/cline generation failed: cline run produced no final text record \(cline requires re-authentication\.\)/);
  });
  test("a stderr JSON error record surfaces its message on non-zero exit", async () => {
    await expect(
      generateWith(fakeProvider(), req, {
        run: async () => ({ code: 1, stdout: "partial", stderr: 'log line\n{"type":"error","message":"quota exceeded"}\n' }),
      }),
    ).rejects.toThrow(/opencode generation exited 1: quota exceeded/);
  });

  test("a non-zero exit without stderr reports the parsed text", async () => {
    await expect(
      generateWith(fakeProvider(), req, { run: async () => ({ code: 2, stdout: "partial", stderr: "" }) }),
    ).rejects.toThrow(/opencode generation exited 2: partial/);
  });

  test("bindGenerate forwards to the injected runner", async () => {
    const generate = bindGenerate({ run: async () => ({ code: 0, stdout: "bound", stderr: "" }) });
    expect(await generate(fakeProvider(), req)).toBe("bound");
  });
});

describe("probeVersion", () => {
  const probe = (over: Partial<HarnessProvider>) =>
    probeVersion({ ...providerById("opencode"), binaries: [process.execPath], ...over }, CWD);

  test("returns the first non-empty version line", async () => {
    expect(await probe({ versionArgs: ["--version"] })).toMatch(/^v?\d+\.\d+/);
  });

  test("falls back to stderr", async () => {
    expect(await probe({ versionArgs: ["-e", 'console.error("only-err")'] })).toBe("only-err");
  });

  test("reports the exit code when there is no output", async () => {
    expect(await probe({ versionArgs: ["-e", "process.exit(0)"] })).toBe("exit 0 with no output");
  });

  test("never throws on a missing binary", async () => {
    expect(await probe({ binaries: ["definitely-not-a-real-binary-xyz"] })).toContain("harness binary not found on PATH");
  });

  test("probes the binary the caller resolved instead of the first declared one", async () => {
    expect(await probeVersion({ ...providerById("oh-my-pi"), binaries: ["definitely-not-a-real-binary-xyz"] }, CWD, process.execPath)).toMatch(/^v?\d+\.\d+/);
  });

  test("truncates a long version line", async () => {
    expect(await probe({ versionArgs: ["-e", 'process.stdout.write("x".repeat(200))'] })).toHaveLength(120);
  });
});

describe("probeVersionDetailed", () => {
  test("captures the exit code, both streams, and the first non-empty line", async () => {
    const provider = {
      ...providerById("opencode"),
      binaries: [process.execPath],
      versionArgs: ["-e", 'process.stdout.write("opencode 2.0.29\\nsecond\\n"); process.stderr.write("warning\\n"); process.exitCode = 3'],
    };
    const detailed = await probeVersionDetailed(provider, CWD);
    expect(detailed).toMatchObject({
      exitCode: 3,
      stdout: "opencode 2.0.29\nsecond\n",
      stderr: "warning\n",
      firstLine: "opencode 2.0.29",
    });
    expect(detailed.error).toBeUndefined();
  });

  test("captures a missing binary as an error instead of throwing", async () => {
    const detailed = await probeVersionDetailed({ ...providerById("opencode"), binaries: ["definitely-not-a-real-binary-xyz"] }, CWD);
    expect(detailed.exitCode).toBeNull();
    expect(detailed.error).toContain("harness binary not found on PATH");
  });
});
