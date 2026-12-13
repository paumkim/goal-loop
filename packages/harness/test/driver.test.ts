import { describe, expect, test } from "bun:test";
import { DEFAULT_MAX_TURNS, runGoalLoop } from "../src/driver.ts";
import { errorText } from "../src/errors.ts";
import { providerById } from "../src/registry.ts";
import type { GenerateFn, GenerateRequest } from "../src/types.ts";

function scripted(verdicts: string[]): { generate: GenerateFn; calls: GenerateRequest[] } {
  const calls: GenerateRequest[] = [];
  let evaluatorTurn = 0;
  const generate: GenerateFn = async (_provider, req) => {
    calls.push(req);
    if (!req.noTools) return `worker summary ${calls.length}`;
    const verdict = verdicts[Math.min(evaluatorTurn, verdicts.length - 1)] as string;
    evaluatorTurn++;
    return verdict;
  };
  return { generate, calls };
}

const met = (reason = "evidence shown") => JSON.stringify({ verdict: "met", reason });
const notMet = (reason = "gap remains") => JSON.stringify({ verdict: "not_met", reason });

describe("external driver", () => {
  test("met ends the run and prior reasons reach the next worker prompt", async () => {
    const { generate, calls } = scripted([notMet("no tests shown"), met()]);
    const outcome = await runGoalLoop({ provider: providerById("pi"), cwd: "/tmp", condition: "tests pass", generate });
    expect(outcome.status).toBe("met");
    expect(outcome.turns).toBe(2);
    const secondWorker = calls[2] as GenerateRequest;
    expect(secondWorker.prompt).toContain("no tests shown");
    const evaluatorCall = calls[1] as GenerateRequest;
    expect(evaluatorCall.noTools).toBe(true);
    expect(evaluatorCall.prompt).toContain("worker summary");
  });

  test("turn cap ends not_met", async () => {
    const { generate } = scripted([notMet()]);
    const outcome = await runGoalLoop({ provider: providerById("kilo"), cwd: "/tmp", condition: "c", maxTurns: 3, generate });
    expect(outcome).toMatchObject({ status: "not_met", turns: 3 });
  });

  test("a non-finite turn cap falls back to the default instead of zero or unbounded turns", async () => {
    for (const maxTurns of [NaN, Infinity]) {
      const { generate, calls } = scripted([notMet()]);
      const outcome = await runGoalLoop({ provider: providerById("kilo"), cwd: "/tmp", condition: "c", maxTurns, generate });
      expect(outcome).toMatchObject({ status: "not_met", turns: DEFAULT_MAX_TURNS });
      expect(calls.length).toBe(DEFAULT_MAX_TURNS * 2);
    }
  });

  test("a fractional turn cap floors to whole turns", async () => {
    const { generate } = scripted([notMet()]);
    const outcome = await runGoalLoop({ provider: providerById("kilo"), cwd: "/tmp", condition: "c", maxTurns: 2.9, generate });
    expect(outcome).toMatchObject({ status: "not_met", turns: 2 });
  });

  test("unreadable verdict continues once then fails the run", async () => {
    const { generate } = scripted(["prose, not json"]);
    const outcome = await runGoalLoop({ provider: providerById("cline"), cwd: "/tmp", condition: "c", maxTurns: 8, generate });
    expect(outcome.status).toBe("failed");
    expect(outcome.turns).toBe(2);
  });

  test("worker generation failure fails without judging", async () => {
    const generate: GenerateFn = async () => {
      throw new Error("binary missing");
    };
    const outcome = await runGoalLoop({ provider: providerById("kiro"), cwd: "/tmp", condition: "c", generate });
    expect(outcome.status).toBe("failed");
    expect(outcome.turns).toBe(0);
    expect(outcome.reason).toContain("binary missing");
  });

  test("a hostile worker generation failure yields a failed outcome, never a crash", async () => {
    const generate: GenerateFn = async () => {
      throw Object.create(null);
    };
    const outcome = await runGoalLoop({ provider: providerById("kiro"), cwd: "/tmp", condition: "c", generate });
    expect(outcome.status).toBe("failed");
    expect(outcome.turns).toBe(0);
    expect(outcome.reason).toContain("worker generation failed: [unprintable value]");
  });

  test("a hostile evaluator generation failure yields a failed outcome, never a crash", async () => {
    const generate: GenerateFn = async (_provider, req) => {
      if (!req.noTools) return "worker text";
      throw Object.create(null);
    };
    const outcome = await runGoalLoop({ provider: providerById("kiro"), cwd: "/tmp", condition: "c", generate });
    expect(outcome.status).toBe("failed");
    expect(outcome.turns).toBe(1);
    expect(outcome.reason).toContain("evaluator generation failed: [unprintable value]");
  });

  test("impossible ends the run as impossible", async () => {
    const { generate } = scripted([JSON.stringify({ verdict: "impossible", reason: "condition contradicts itself" })]);
    const outcome = await runGoalLoop({ provider: providerById("opencode"), cwd: "/tmp", condition: "c", generate });
    expect(outcome.status).toBe("impossible");
  });

  test("onTurn reports each judged turn", async () => {
    const { generate } = scripted([notMet("gap"), met("done")]);
    const seen: string[] = [];
    await runGoalLoop({ provider: providerById("pi"), cwd: "/tmp", condition: "c", generate, onTurn: (turn, _t, reason) => seen.push(`${turn}:${reason}`) });
    expect(seen).toEqual(["1:gap", "2:done"]);
  });
});

describe("errorText", () => {
  test("ordinary values render as before", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("oops")).toBe("oops");
    expect(errorText(42)).toBe("42");
    expect(errorText(null)).toBe("null");
    expect(errorText(undefined)).toBe("undefined");
  });

  test("hostile values never throw and yield the unprintable fallback", () => {
    expect(() => errorText(Object.create(null))).not.toThrow();
    expect(errorText(Object.create(null))).toBe("[unprintable value]");

    const throwingToString = {
      toString() {
        throw new Error("no text");
      },
    };
    expect(() => errorText(throwingToString)).not.toThrow();
    expect(errorText(throwingToString)).toBe("[unprintable value]");

    const throwingMessage = new Error("placeholder");
    Object.defineProperty(throwingMessage, "message", {
      get() {
        throw new Error("no message");
      },
    });
    expect(() => errorText(throwingMessage)).not.toThrow();
    expect(errorText(throwingMessage)).toBe("[unprintable value]");
  });
});
