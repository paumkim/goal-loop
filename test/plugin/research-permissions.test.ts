import { describe, expect, test } from "bun:test"
import { assertResearchToolAllowed, isReadOnlyShellInput } from "../../src/plugin/goal-loop/research-permissions.ts"

const allowed = (command: string): boolean => isReadOnlyShellInput({ command })
const rejected = (command: string): boolean => !allowed(command)

describe("research-first read-only shell allowlist", () => {
  test("allows read-only inspection commands and option values that look like flags", () => {
    const commands = [
      "printf 'SPEC FILES\\n'; find specs -maxdepth 2 -type f -print | sort | head -20; git log -5 --oneline",
      "find . -maxdepth 2 -name '*.ts' -print",
      "sort -tT -k1,2 in.txt",
      "sort -to in.txt",
      "sort in.txt | uniq",
      "uniq -c in.txt",
      "uniq -f 1 in.txt",
      "uniq -f1 in.txt",
      "file -b -m magic in.txt",
      "git grep -e O -- src",
      "git grep -e --pre -- src",
      "git log --oneline -5",
      "git diff --stat HEAD",
      "git show --format=%h HEAD",
      "git cat-file -p HEAD:src/index.ts",
      "git status --short",
      "rg -e --pre src",
      "grep '[a-z]' package.json",
      "echo 'a;b'",
      "cat package.json && wc -l package.json",
    ]
    for (const command of commands) expect(allowed(command), command).toBe(true)
  })

  test("rejects the uniq output operand", () => {
    expect(rejected("uniq in.txt out.txt")).toBe(true)
    expect(rejected("uniq -c in.txt out.txt")).toBe(true)
    expect(rejected("uniq -- in.txt out.txt")).toBe(true)
    expect(rejected("sort in.txt | uniq - out.txt")).toBe(true)
  })

  test("rejects every find predicate that writes or executes", () => {
    for (const command of [
      "find . -fls out.txt",
      "find . -fprint out.txt",
      "find . -fprint0 out.txt",
      "find . -fprintf out.txt '%p'",
      "find . -delete",
      "find . -exec touch x {} +",
      "find . -execdir touch x {} +",
      "find . -ok touch x {} +",
      "find . -okdir touch x {} +",
    ]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("rejects file compile mode, including short-option clusters and long abbreviations", () => {
    expect(rejected("file -C -m magic")).toBe(true)
    expect(rejected("file -bC -m magic")).toBe(true)
    expect(rejected("file --compile -m magic")).toBe(true)
    expect(rejected("file --comp -m magic")).toBe(true)
  })

  test("rejects sort output, temp and compress options in clusters and abbreviations", () => {
    for (const command of [
      "sort -o out.txt in.txt",
      "sort -uo out.txt in.txt",
      "sort -ro out.txt in.txt",
      "sort --output out.txt in.txt",
      "sort --o=out.txt in.txt",
      "sort -T /tmp in.txt",
      "sort --temporary-directory /tmp in.txt",
      "sort --compress-program cat in.txt",
      "sort --co=cat in.txt",
    ]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("rejects git write, filter and pager options", () => {
    for (const command of [
      "git grep -O'touch x' pattern -- src",
      "git grep -nO'touch x' pattern -- src",
      "git grep --open-files-in-pager=touch pattern -- src",
      "git grep --op=touch pattern -- src",
      "git log --output=out.txt",
      "git diff --ext-diff",
      "git show --textconv HEAD",
      "git cat-file --filters HEAD:src/index.ts",
      "git cat-file --textconv HEAD:src/index.ts",
    ]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("rejects rg preprocessor and hostname options", () => {
    for (const command of ["rg --pre 'touch x' .", "rg --pre=touch .", "rg --pre-glob '*.gz' .", "rg --hostname-bin touch ."]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("keeps shell metacharacter and redirection guards", () => {
    for (const command of [
      "echo x > out.txt",
      "echo x; touch y",
      "echo $(touch x)",
      "echo `touch x`",
      "cat package.json | tee out.txt",
    ]) {
      expect(rejected(command), command).toBe(true)
    }
  })
})

describe("research tool gate", () => {
  test("admits read-only shell in research-first only", () => {
    expect(() => assertResearchToolAllowed("research-first", "bash", { command: "cat package.json" })).not.toThrow()
    expect(() => assertResearchToolAllowed("research-first", "shell", { command: "sort in.txt | uniq" })).not.toThrow()
    expect(() => assertResearchToolAllowed("research", "shell", { command: "cat package.json" })).toThrow(/no write or execution tools/)
    expect(() => assertResearchToolAllowed("research-first", "edit", { filePath: "src/index.ts" })).toThrow(/no write or execution tools/)
  })

  test("rejects unsafe shell forms with the research-only shell message", () => {
    for (const command of ["uniq in.txt out.txt", "find . -fls out.txt", "file -C -m magic", "git grep -O'touch x' a"]) {
      expect(() => assertResearchToolAllowed("research-first", "bash", { command })).toThrow(/only read-only inspection commands/)
    }
  })
})
