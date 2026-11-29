/**
 * Pins the shipped CLI type declaration (bin/goal-loop.d.mts). This file is in
 * the tsconfig program, so `tsc --noEmit` checks every declared export against
 * how a real consumer uses it; a stale or malformed .d.mts fails `bun run check`.
 */
import { describe, expect, test } from "bun:test";
import * as cli from "../../bin/goal-loop.mjs";
import type { CliResult, ScopeResolution, UpdatePrefs } from "../../bin/goal-loop.mjs";

// Type-checked against the declaration: drifting shapes fail tsc, not just runtime.
const result: CliResult = { code: 0, stdout: "", stderr: "" };
const scope: ScopeResolution = { scope: "project", dir: "/tmp", file: "/tmp/config.json" };
const prefs: UpdatePrefs = { channel: "main", mode: "auto" };

describe("bin/goal-loop.d.mts", () => {
  test("declares every runtime export consumers rely on", () => {
    const functions = [
      "addPluginText",
      "listBackups",
      "resolveScope",
      "install",
      "uninstall",
      "probeOpencodeVersion",
      "status",
      "readUpdatePrefs",
      "writeUpdatePrefs",
      "resolveLatestRef",
      "update",
      "setChannel",
      "setUpdates",
      "runCli",
    ] as const;
    for (const name of functions) expect(typeof cli[name]).toBe("function");
    expect(typeof cli.PLUGIN_PACKAGE).toBe("string");
    expect(typeof cli.PLUGIN_SPEC).toBe("string");
    expect(result.code).toBe(0);
    expect(scope.scope).toBe("project");
    expect(prefs.channel).toBe("main");
  });
});
