### Follow-up (uninstall-separator-edges) — uninstall removes the plugin without eating a neighboring entry or a comma inside a comment.

Two separator cases in `removeOwnedLineSpan` (`bin/goal-loop.mjs`) broke `uninstall` on valid JSONC:

- A comma-first array (`[entry\n  , "other"]`) left the comma behind when the entry owned its line, so the re-parse threw `unexpected token ','` with the plugin still installed. The line drop now also takes the first real comma token after it, token-aware so a comma inside a comment is never taken.
- When a line comment before the entry ended in a comma (`// note,`), that comma was read as the separator. It either threw on the keyless comma left behind, or silently folded the next plugin entry into the comment (`"a", // note,` + entry + `, "b"` came back as `"a", // note /* c */, "b"`). The preceding-comma check now requires a real comma token, falling back to the existing comment-aware following-comma path.

Pinned by `test/release/cli-installer.test.ts`.
