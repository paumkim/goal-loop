#!/usr/bin/env node
/**
 * Boundary-check starter (goal-loop maintenance scaffold).
 *
 * No-ops cleanly when it cannot infer a stack and prints how to wire the real boundary tool.
 * Replace the TODO at the end with the real check once the stack is known.
 *
 * Run: node script/check-boundaries.mjs   (or: bun script/check-boundaries.mjs)
 */
import { statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
// Only ENOENT/ENOTDIR prove a manifest absent; a looped manifest (ELOOP) is present.
const has = (name) => {
  try {
    statSync(join(root, name));
    return true;
  } catch (error) {
    return error?.code !== "ENOENT" && error?.code !== "ENOTDIR";
  }
};

function detectStack() {
  if (["package.json", "tsconfig.json", "deno.json"].some(has)) return "js";
  if (["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"].some(has)) return "python";
  if (["build.gradle", "build.gradle.kts", "pom.xml"].some(has)) return "jvm";
  if (has("Cargo.toml")) return "rust";
  if (has("go.mod")) return "go";
  return "unknown";
}

const guidance = {
  js: "TypeScript/JavaScript detected.\n" +
    "  Wire one of:\n" +
    "  - dependency-cruiser: npm i -D dependency-cruiser && npx depcruise --init\n" +
    "  - eslint-plugin-boundaries: npm i -D eslint-plugin-boundaries, then add element rules in ESLint\n" +
    "  Enforce: app -> features -> shared; cross-feature only via features/*/index.ts.\n" +
    "  Then replace the TODO below with: npx depcruise src   (or: npx eslint .)",
  python: "Python detected.\n" +
    "  Wire import-linter: pip install import-linter, add [importlinter] to pyproject.toml,\n" +
    "  then define layered/forbidden contracts for app -> features -> shared.\n" +
    "  Then replace the TODO below with: lint-imports",
  jvm: "Java/Kotlin detected.\n" +
    "  Wire ArchUnit: add com.tngtech.archunit:archunit-junit5 and write an ArchitectureTest asserting\n" +
    "  the layered architecture app -> features -> shared.\n" +
    "  Then replace the TODO below with: ./gradlew test   (or: mvn -q test)",
  rust: "Rust detected. Enforce module direction with a test over the crate/module graph (app -> features -> shared).",
  go: "Go detected. Enforce import direction with a test that walks the package import graph (app -> features -> shared).",
  unknown: "Could not infer a stack. This starter no-ops until you pick a boundary tool.\n" +
    "  Language-agnostic option: write a test that builds the import graph and fails on any edge that\n" +
    "  breaks app -> features -> shared (cross-feature only via index.ts).",
};

const stack = detectStack();
console.log("check-boundaries: detected stack: " + stack);
console.log(guidance[stack]);
console.log("Boundary rule: app -> features -> shared; cross-feature imports only through index.ts.");
console.log("This is a starter: wire the real tool above, then replace this no-op.");

// TODO: run the real boundary check and exit non-zero on a violation.
process.exit(0);
