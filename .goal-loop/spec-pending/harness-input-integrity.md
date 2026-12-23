## Harness parser and block-marker integrity

`parseClineOutput` throws on a JSON-looking line that does not parse as a JSON object instead of skipping it and returning earlier text; purely non-JSON styled stdout still falls back to trimmed text. Harness append-block install and uninstall now locate the first well-formed start/end marker pair, so a stray start or end marker never pairs across user content and deletes it. Pinned by `packages/harness/test/providers.test.ts` and `packages/harness/test/install.test.ts`.
