# Run-state presence fail-closed

Run-state readers now inspect the marker directory entry itself with `lstat` instead of following marker symlinks. A dangling or looping global/project `stopped` symlink therefore counts as a present marker and keeps the runtime, harness, and Pi extension stopped; only proven absence (`ENOENT`/`ENOTDIR`) means running. Ordinary files and valid symlinks to existing markers keep their existing behavior.

Regression coverage in `test/runtime/run-state.test.ts`, `packages/harness/test/run-state.test.ts`, and `packages/harness/test/pi-extension.test.ts` covers both scopes, dangling and looping links, valid-link controls, and Pi registration suppression for an unknown marker.
