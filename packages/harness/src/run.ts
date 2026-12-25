/**
 * The one process runner every provider generation goes through, plus the
 * generate() composition (build command -> run -> parse). Keeping execution
 * here means provider descriptors stay pure and their parsers own every
 * harness-specific failure shape, including error records on stdout.
 */
import { spawn } from "node:child_process";
import { findOnPath } from "./detect.ts";
import type { GenerateFn, GenerateRequest, HarnessProvider } from "./types.ts";
import { errorText } from "./errors.ts";
import { isRecord, stringField } from "./providers/shared.ts";
import { safeHead, safeTail } from "./text.ts";

const MAX_CAPTURE_CHARS = 4_000_000;
const DEFAULT_TIMEOUT_MS = 300_000;

export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunOptions {
  readonly cwd: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly stdin?: string;
}

/** Kept for callers and tests: the surrogate-safe tail now lives in `text.ts` with its head twin. */
export const tail = safeTail;

/** Spawn one command, capture tail-bounded stdout/stderr, kill on timeout/abort. ENOENT names the binary. */
export function runProcess(file: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args], { cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: RunResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const kill = () => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
    };
    const onAbort = () => kill();
    const timer = setTimeout(() => {
      kill();
      fail(new Error(`${file} timed out after ${opts.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`));
    }, Math.min(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, 2_147_483_647)); // clamp: delays overflow above 2^31-1 (Bun fires at once instead)
    (timer as { unref?: () => void }).unref?.();
    const cleanup = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    };
    if (opts.signal) {
      if (opts.signal.aborted) kill();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") fail(new Error(`harness binary not found on PATH: ${file}`));
      else fail(error);
    });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => { stdout = tail(stdout + chunk, MAX_CAPTURE_CHARS); });
    child.stderr?.on("data", (chunk: string) => { stderr = tail(stderr + chunk, MAX_CAPTURE_CHARS); });
    child.on("close", (code) => finish({ code, stdout, stderr }));
    // A child that exits or closes stdin before reading the whole prompt raises
    // EPIPE on the stdin stream. Unhandled, that error crashes this process even
    // though the child outcome (usually a failing exit code) is still reportable.
    child.stdin?.on("error", () => { /* child closed stdin early (EPIPE); the exit code and stderr carry the outcome */ });
    if (opts.stdin !== undefined) child.stdin?.end(opts.stdin);
    else child.stdin?.end();
  });
}

interface GenerateDeps {
  readonly run?: typeof runProcess;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** PATH probe used to pick the installed alias of a provider binary; defaults to findOnPath. */
  readonly findBinary?: (name: string) => string | undefined;
}

/**
 * The command binary to spawn. A provider may declare several names for the
 * same CLI (detection takes the first hit), so generation uses the declared
 * name when it is installed and otherwise the first alias that is, instead of
 * always the first declared name.
 */
function commandBinary(provider: HarnessProvider, file: string, findBinary: (name: string) => string | undefined): string {
  if (!provider.binaries.includes(file) || findBinary(file) !== undefined) return file;
  return provider.binaries.find((name) => findBinary(name) !== undefined) ?? file;
}

/** Message from a JSON `{"type":"error","message":...}` record on stderr (Cline and other harnesses). */
function stderrErrorRecord(stderr: string): string {
  for (const line of stderr.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed) && parsed.type === "error") {
        const message = stringField(parsed, "message").trim();
        if (message) return message;
      }
    } catch {
      // not a JSON record; fall back to the raw stderr detail
    }
  }
  return "";
}
/**
 * One headless generation through a provider. The parser runs even on a
 * non-zero exit first: several harnesses report their real failure as an
 * error record on stdout with a failing exit code, and that message is the
 * one worth surfacing.
 */
export async function generateWith(provider: HarnessProvider, req: GenerateRequest, deps: GenerateDeps = {}): Promise<string> {
  const run = deps.run ?? runProcess;
  const { file, args } = provider.generateCommand(req);
  const result = await run(commandBinary(provider, file, deps.findBinary ?? findOnPath), args, { cwd: req.cwd, timeoutMs: deps.timeoutMs, signal: deps.signal });
  let text: string;
  try {
    text = provider.parseGenerateOutput(result.stdout);
  } catch (error) {
    const detail = tail(stderrErrorRecord(result.stderr) || result.stderr.trim(), 300);
    throw new Error(`${provider.id} generation failed: ${errorText(error)}${detail ? ` (${detail})` : ""}`);
  }
  if (result.code !== 0) {
    const detail = tail(stderrErrorRecord(result.stderr) || result.stderr.trim() || text.trim(), 300);
    throw new Error(`${provider.id} generation exited ${result.code}: ${detail}`);
  }
  return text;
}

/** Bind generateWith into the GenerateFn shape the hook handler and driver consume. */
export function bindGenerate(deps: GenerateDeps = {}): GenerateFn {
  return (provider, req) => generateWith(provider, req, deps);
}

export interface DetailedVersionProbeResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly firstLine?: string;
  readonly error?: string;
}

/** Format the detailed probe in the legacy `probeVersion` display form. */
export function formatVersionProbe(result: DetailedVersionProbeResult): string {
  if (result.error !== undefined) return result.error;
  return result.firstLine ? safeHead(result.firstLine, 120) : `exit ${result.exitCode} with no output`;
}

/** Capture the complete version-probe outcome without throwing. */
export async function probeVersionDetailed(provider: HarnessProvider, cwd: string, binary: string = provider.binaries[0] ?? provider.id): Promise<DetailedVersionProbeResult> {
  try {
    const captured = await runProcess(binary, provider.versionArgs, { cwd, timeoutMs: 15_000 });
    const firstLine = (captured.stdout || captured.stderr).split("\n").map((s) => s.trim()).find(Boolean);
    return {
      exitCode: captured.code,
      stdout: captured.stdout,
      stderr: captured.stderr,
      ...(firstLine ? { firstLine } : {}),
    };
  } catch (error) {
    return { exitCode: null, stdout: "", stderr: "", error: errorText(error) };
  }
}

/** `doctor` version probe: first line of `<binary> --version` output, or the failure. Never throws. */
export async function probeVersion(provider: HarnessProvider, cwd: string, binary: string = provider.binaries[0] ?? provider.id): Promise<string> {
  return formatVersionProbe(await probeVersionDetailed(provider, cwd, binary));
}
