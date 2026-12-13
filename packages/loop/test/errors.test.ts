import { describe, expect, test } from "bun:test";
import { errorText } from "../src/errors.ts";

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
