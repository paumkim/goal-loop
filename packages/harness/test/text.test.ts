import { describe, expect, test } from "bun:test";
import { safeHead, safeTail } from "../src/text.ts";

/** Two code units: a high half then a low half. A raw slice at either half leaks an orphan. */
const EMOJI = "\u{1F600}";

describe("text boundaries", () => {
  test("safeHead never ends on half a surrogate pair", () => {
    expect(safeHead(`ab${EMOJI}cd`, 2)).toBe("ab");
    // The cut lands between the halves: drop the high half too instead of keeping half a pair.
    expect(safeHead(`ab${EMOJI}cd`, 3)).toBe("ab");
    expect(safeHead(`ab${EMOJI}cd`, 4)).toBe(`ab${EMOJI}`);
    expect(safeHead("abc", 99)).toBe("abc");
  });

  test("safeTail never starts on half a surrogate pair", () => {
    // The window starts on the low half: skip it, never emit it alone.
    expect(safeTail(`ab${EMOJI}cd`, 3)).toBe("cd");
    expect(safeTail(`ab${EMOJI}cd`, 4)).toBe(`${EMOJI}cd`);
    expect(safeTail("abc", 2)).toBe("bc");
    expect(safeTail("abc", 99)).toBe("abc");
  });

  test("a corrupt budget clamps instead of propagating NaN", () => {
    expect(safeHead("abc", -3)).toBe("");
    expect(safeHead("abc", Number.NaN)).toBe("");
    expect(safeTail("abc", -3)).toBe("");
    expect(safeTail("abc", Number.NaN)).toBe("");
  });
});
