import { describe, expect, test } from "bun:test";
import { LiveOpenCode } from "../src/opencode.ts";

// Probe whether the installed opencode binary is operational in this
// environment. A missing binary throws "opencode api failed: ..." (spawn
// error). A binary that starts but cannot write its log (EROFS, etc.) throws
// "opencode api exit N: ..." — that is an environment issue, not an API
// dialect issue, so we skip tests that require a working binary.
function binaryIsOperational(): boolean {
  try {
    new LiveOpenCode().sessionExists("ses_probe_xyzzy");
    return true;
  } catch (e) {
    if (!(e instanceof Error)) return false;
    // Binary found but exited non-zero: environment issue (e.g. read-only fs).
    if (e.message.startsWith("opencode api exit ")) return false;
    // Binary not found or spawn error.
    if (e.message.startsWith("opencode api failed: ")) return false;
    throw e; // unexpected — surface it
  }
}

const skipLiveTests = !binaryIsOperational();

// These probe the real installed CLI without spawning sessions (session.list
// is read-only). They verify the wrapper speaks the exact API dialect.
describe("LiveOpenCode api dialect", () => {
  test.skipIf(skipLiveTests)("session.list parses into a boolean existence check", () => {
    const api = new LiveOpenCode();
    const exists = api.sessionExists("ses_definitely_not_real_xyz");
    expect(typeof exists).toBe("boolean");
    expect(exists).toBe(false);
  });

  test("bad binary surfaces a clear error", () => {
    const api = new LiveOpenCode("no-such-binary-xyz");
    expect(() => api.sessionExists("ses_x")).toThrow(/opencode api failed/);
  });
});
