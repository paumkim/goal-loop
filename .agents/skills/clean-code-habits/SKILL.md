---
name: clean-code-habits
description: "Applies five clean-code habits: meaningful names, predictable file layout, reuse before duplication, comments that explain why, readable diffs. Use when writing, refactoring, or reviewing code."
license: Apache-2.0
metadata:
  origin: "https://dev.to/preeti_yadav/from-spaghetti-code-to-clean-code-what-i-started-doing-differently-2lj4"
  author: "Preeti yadav"
  version: "1.0.0"
  category: "code-quality"
  tags: "clean-code,naming,refactoring,code-review,maintainability"
---

# Clean Code Habits

Five habits keep working code changeable. They apply to any language, on new code and old code, in any order.

Name things for what they are. Give files a predictable home. Reuse before you repeat, but not before you understand. Comment the parts that need a human. Write for the reader.

## When to Use

Use this skill when:

- writing a new module, component, or service
- cleaning up a file that grew past one job
- reviewing a diff or a pull request
- taking over code you did not write

Do not use it as a rewrite mandate. A cleanup and a behavior change are separate steps, in separate commits.

## The Five Habits

### 1. Name things for what they are

A reader should get the meaning of a name from the name alone, with no surrounding context.

| Instead of | Write |
| --- | --- |
| `box1` | `productCard` |
| `loadStatus` | `isLoading` |
| `dataArray` | `userList` |
| `n` | `retryCount` |
| `handleClick2` | `onSubmitOrder` |

Rename when a name needs a comment to explain it. That comment is the signal the name is wrong.

Per-language conventions and the full rule set: [references/naming.md](references/naming.md).

### 2. Give every file a predictable home

A reader who knows the project layout should be able to guess a file's path before searching for it.

- One component per folder, with its styles and its tests beside it.
- Shared code moves to `utils` or `lib` after it is genuinely shared.
- Each top-level folder holds one kind of thing. No mixed bins.

Layout templates for TypeScript apps, Node services, Python packages, and Go services: [references/file-layout.md](references/file-layout.md).

### 3. Reuse before you repeat, but not before you understand

The third copy is the one that becomes a shared component. The first two stay local until the third proves the shape.

- Two call sites with the same name are not yet the same thing.
- Extract when the copy is stable, not when the duplication looks untidy.
- A shared component with three configuration flags is worse than three components.

Decision rules and the cost of premature abstraction: [references/reuse.md](references/reuse.md).

### 4. Comment the parts that need a human

A comment explains why, not what. It earns a line only when the code cannot say it itself.

```ts
// Delay the API call until the user stops typing.
```

Not `// loop starts`.

Keep comments that record a constraint, a decision, a workaround, or a hazard. Delete the ones that restate the code.

Comment forms and a delete list: [references/comments.md](references/comments.md).

### 5. Write for the reader

The next reader is a teammate with less context than you. Optimize the diff for them.

- Keep one change to one concern.
- Name things so a search finds them.
- Leave the tree in a state the next person can run.
- Match the existing codebase over your own preference.

## Workflow

Writing a new file:

1. Name the thing before you create the file.
2. Put the file where the layout says it goes.
3. Write the smallest version that works.
4. Comment only what needs a human.
5. Run `scripts/code-hygiene.sh` over the path.

Cleaning up a file:

1. List what the file does. If the list needs an "and", the file has more than one job.
2. Split on the job boundary, not on the line count.
3. Rename as you go.
4. Keep observable behavior identical.

Reviewing a diff:

1. Read the names first. Most review comments are naming comments.
2. Check the layout. Does every new file live where a reader expects it?
3. Look for copy-paste that has a clear shared form.
4. Read the comments. Delete the ones that restate the code.
5. Work the full pass in [references/review.md](references/review.md).

## Review Checklist

```
- [ ] No name needs a comment to explain it
- [ ] No generic names (data, result, tmp, foo, bar, stuff)
- [ ] Every new file sits in the folder the layout implies
- [ ] No copy-paste block with a clear shared form
- [ ] No comment restates the code below it
- [ ] Every surviving comment explains a why
- [ ] Debug leftovers removed (console.log, print, debugger, commented-out code)
- [ ] The diff does one thing
- [ ] Behavior is unchanged when the change was a cleanup
```

`console.log` is the one exception to the first line: in a CLI script under a
`script/` directory it is how the script reports its result, so the hygiene
script does not flag it there. The other console methods are debug output
everywhere and stay flagged.

## Tools

[scripts/code-hygiene.sh](scripts/code-hygiene.sh) runs the mechanical checks a linter cannot judge: debug leftovers, merge markers, commented-out code, generic and single-letter names, oversized files, trailing whitespace.

```bash
scripts/code-hygiene.sh src/
scripts/code-hygiene.sh --max-file-lines 300 src/
scripts/code-hygiene.sh --strict src/
```

Exit code 0 means no errors, 1 means errors were found, 2 means bad usage. `--strict` also fails on advisories.

## References

| Topic | File |
| --- | --- |
| Naming rules per category and language | [references/naming.md](references/naming.md) |
| Folder layouts and where files go | [references/file-layout.md](references/file-layout.md) |
| When to extract, when to leave local | [references/reuse.md](references/reuse.md) |
| Comment forms and what to delete | [references/comments.md](references/comments.md) |
| Review pass and severity rubric | [references/review.md](references/review.md) |
| Source article and build log | [CREATION-LOG.md](CREATION-LOG.md) |
