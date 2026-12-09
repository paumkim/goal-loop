/**
 * Pins .github/workflows/check.yml — the CI gate documented in README.md and SPEC.md Workstream D.
 * The YAML is parsed with Bun.YAML rather than matched line-by-line, so whitespace or key-order
 * churn cannot silently change the gate. Every documented claim maps to exactly one assertion.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "check.yml");
const yaml = readFileSync(WORKFLOW, "utf8");

interface WorkflowStep {
  uses?: string;
  name?: string;
  run?: string;
  with?: Record<string, string | number>;
  env?: Record<string, string>;
}
interface WorkflowJob {
  "runs-on": string;
  "continue-on-error"?: boolean;
  steps: WorkflowStep[];
}
interface Workflow {
  name: string;
  on: { push: { branches: string[] }; pull_request: unknown };
  jobs: Record<string, WorkflowJob>;
}

const wf = Bun.YAML.parse(yaml) as Workflow;
const steps: WorkflowStep[] = wf.jobs.check?.steps ?? [];
const stepIndex = (predicate: (step: WorkflowStep) => boolean): number => steps.findIndex(predicate);
const byUses = (use: string): WorkflowStep | undefined => steps.find((step) => step.uses === use);
const byRun = (fragment: string): WorkflowStep | undefined => steps.find((step) => step.run?.includes(fragment));

const macosJob = wf.jobs["coordinator-macos"];
const macosSteps: WorkflowStep[] = macosJob?.steps ?? [];
const macosByUses = (use: string): WorkflowStep | undefined => macosSteps.find((step) => step.uses === use);
const macosByRun = (fragment: string): WorkflowStep | undefined => macosSteps.find((step) => step.run?.includes(fragment));

describe("CI workflow (.github/workflows/check.yml)", () => {
  test("exists and declares a workflow name", () => {
    expect(yaml.length).toBeGreaterThan(0);
    expect(wf.name).toBe("check");
  });

  test("triggers on push to exactly dev and main", () => {
    expect(wf.on?.push?.branches).toEqual(["dev", "main"]);
  });

  test("also triggers on pull requests", () => {
    expect(wf.on).toHaveProperty("pull_request");
  });

  test("a check job runs on ubuntu-latest", () => {
    expect(wf.jobs.check?.["runs-on"]).toBe("ubuntu-latest");
  });

  test("uses actions/checkout before oven-sh/setup-bun@v2", () => {
    const checkout = stepIndex((s) => s.uses === "actions/checkout@v4");
    const setupBun = stepIndex((s) => s.uses === "oven-sh/setup-bun@v2");
    expect(checkout).not.toBe(-1);
    expect(setupBun).toBeGreaterThan(checkout);
  });

  test("fetches full history (docs:check derives stamps and the changelog from git log)", () => {
    expect(byUses("actions/checkout@v4")?.with?.["fetch-depth"]).toBe(0);
  });

  test("pins the bun version the dist byte-compare gate was verified with", () => {
    expect(byUses("oven-sh/setup-bun@v2")?.with?.["bun-version"]).toBe("1.4.2");
  });

  test("sets up Node so the published Node-shebang CLI is exercised directly", () => {
    const setupNode = byUses("actions/setup-node@v4");
    expect(setupNode).toBeDefined();
    expect(setupNode?.with?.["node-version"]).toBe("22");
    expect(stepIndex((s) => s.uses === "actions/setup-node@v4")).toBeGreaterThan(
      stepIndex((s) => s.uses === "oven-sh/setup-bun@v2"),
    );
  });

  test("runs the CLI version command under Node, not bun", () => {
    const nodeCli = byRun("node bin/goal-loop.mjs --version");
    expect(nodeCli).toBeDefined();
    expect(nodeCli?.run).toContain("goal-loop [0-9]+");
  });

  test("installs with a frozen lockfile", () => {
    expect(byRun("bun install --frozen-lockfile")).toBeDefined();
  });

  test("runs the same `bun run check` gate as local development", () => {
    expect(byRun("bun run check")).toBeDefined();
  });

  test("runs an npm pack dry-run smoke test", () => {
    expect(byRun("npm pack --dry-run")).toBeDefined();
  });

  test("asserts dist has no untracked files, not just no tracked diff", () => {
    const dist = byRun("git diff --exit-code -- dist/");
    expect(dist).toBeDefined();
    expect(dist?.run).toContain("git ls-files --others --exclude-standard -- dist/");
  });

  test("step order is setup -> install -> check -> node-cli -> pack -> dist", () => {
    const install = stepIndex((s) => s.run?.includes("bun install --frozen-lockfile") === true);
    const check = stepIndex((s) => s.run === "bun run check" || s.run === "bun run check\n");
    const nodeCli = stepIndex((s) => s.run?.includes("node bin/goal-loop.mjs --version") === true);
    const pack = stepIndex((s) => s.run?.includes("npm pack --dry-run") === true);
    const dist = stepIndex((s) => s.run?.includes("git diff --exit-code -- dist/") === true);
    expect(install).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(install);
    expect(nodeCli).toBeGreaterThan(check);
    expect(pack).toBeGreaterThan(nodeCli);
    expect(dist).toBeGreaterThan(pack);
  });

  test("a second job runs the coordinator shell and its tests on macOS", () => {
    // packages/coordinator/bin/* carries deliberate GNU/BSD dual implementations;
    // the Ubuntu job can never execute the BSD half.
    expect(macosJob?.["runs-on"]).toBe("macos-latest");
    expect(macosSteps.length).toBeGreaterThan(0);
  });

  test("the macOS job is non-blocking until it has been green once", () => {
    expect(macosJob?.["continue-on-error"]).toBe(true);
  });

  test("the macOS job pins the same bun and installs the frozen lockfile", () => {
    expect(macosByUses("oven-sh/setup-bun@v2")?.with?.["bun-version"]).toBe("1.4.2");
    expect(macosByRun("bun install --frozen-lockfile")).toBeDefined();
  });

  test("the macOS job checks shell syntax and runs both coordinator test groups", () => {
    expect(macosByRun("bun run check:shell")).toBeDefined();
    expect(macosByRun("cd packages/coordinator && bun test test")).toBeDefined();
    expect(macosByRun("cd test && bun test coordinator")).toBeDefined();
  });

  test("carries no publish secrets and no publish step", () => {
    expect(yaml).not.toMatch(/secrets\./);
    expect(yaml).not.toMatch(/NPM_TOKEN/i);
    expect(yaml).not.toMatch(/npm publish/);
    expect(yaml).not.toMatch(/--access\s+public/);
    expect(yaml).not.toMatch(/NODE_AUTH_TOKEN/);
  });

  test("carries no credentials of any kind beyond package registries", () => {
    expect(yaml).not.toMatch(/password:/i);
    expect(yaml).not.toMatch(/token:/i);
    expect(yaml).not.toMatch(/authorization/i);
    expect(yaml).not.toMatch(/github\.com\/(settings|user\/keys)/i);
  });
});

describe("repo toolchain pins", () => {
  // A clean machine should get the same toolchain CI proved. package.json is the
  // machine-readable pin; this workflow is the one that actually runs it, so the
  // two must agree or a local run can differ from CI for version reasons alone.
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    packageManager?: string;
    engines?: Record<string, string>;
  };

  test("package.json pins the bun version the CI gate runs", () => {
    expect(pkg.packageManager).toBe(`bun@${byUses("oven-sh/setup-bun@v2")?.with?.["bun-version"]}`);
  });

  test("engines.node covers the Node the CI gate runs", () => {
    expect(pkg.engines?.node).toBe(`>=${byUses("actions/setup-node@v4")?.with?.["node-version"]}`);
  });
});
