import { describe, expect, test } from "bun:test";
import { evaluatorPrompt, parseVerdict, workerPrompt } from "../src/verdict.ts";

describe("parseVerdict", () => {
  test("parses a clean verdict object", () => {
    expect(parseVerdict('{"verdict":"met","reason":"tests pass"}')).toEqual({ verdict: "met", reason: "tests pass" });
  });

  test("extracts the object from surrounding prose", () => {
    const parsed = parseVerdict('Here is my judgment: {"verdict":"not_met","reason":"no tests run"} — done.');
    expect(parsed).toEqual({ verdict: "not_met", reason: "no tests run" });
  });

  test("handles braces inside strings", () => {
    const parsed = parseVerdict('{"verdict":"impossible","reason":"needs {x} which is absent"}');
    expect(parsed.verdict).toBe("impossible");
    expect(parsed.reason).toBe("needs {x} which is absent");
  });

  test("prose without JSON is unreadable", () => {
    expect(parseVerdict("the goal looks done to me").verdict).toBe("unreadable");
  });

  test("an unknown verdict value is unreadable, not met", () => {
    expect(parseVerdict('{"verdict":"pass","reason":"ok"}').verdict).toBe("unreadable");
  });

  test("a missing reason is unreadable", () => {
    expect(parseVerdict('{"verdict":"met"}').verdict).toBe("unreadable");
  });

  test("unterminated JSON is unreadable", () => {
    expect(parseVerdict('{"verdict":"met","reason":"x"').verdict).toBe("unreadable");
  });

  test("a brace-balanced but malformed object is unreadable, not a thrown error", () => {
    const parsed = parseVerdict('{"verdict":"met","reason":}');
    expect(parsed.verdict).toBe("unreadable");
    expect(parsed.reason).toContain("did not parse");
  });
});

describe("prompts", () => {
  test("worker prompt carries condition and prior reason", () => {
    const prompt = workerPrompt("all tests pass", "no test output shown");
    expect(prompt).toContain("all tests pass");
    expect(prompt).toContain("no test output shown");
  });

  test("evaluator prompt demands exactly one JSON object", () => {
    const prompt = evaluatorPrompt("all tests pass", "ran bun test: 12 pass");
    expect(prompt).toContain("exactly one JSON object");
    expect(prompt).toContain("ran bun test: 12 pass");
  });

  test("evaluator prompt bounds runaway evidence to the tail", () => {
    const prompt = evaluatorPrompt("c", "x".repeat(50_000) + "TAIL");
    expect(prompt.length).toBeLessThan(20_000);
    expect(prompt).toContain("TAIL");
  });

  test("the evidence tail never starts on an orphan low surrogate", () => {
    // 12002 code units: the 12000-unit window starts exactly on the emoji's low half.
    const evidence = `x\u{1F600}${"y".repeat(11_999)}`;
    const prompt = evaluatorPrompt("c", evidence);
    expect(prompt).not.toContain("\uDE00");
    // The pair is dropped whole and the rest of the window is kept.
    expect(prompt).toContain("y".repeat(11_999));
  });
});
