## Repo-map Go stdlib imports ignore repo directories

**Behavior change:** Go import expansion now resolves only specifiers under the root `go.mod` module path. A stdlib or external package such as `fmt` no longer makes a same-named repo directory its dependency.

**Test:** `packages/repo-map/test/imports.test.ts` adds a tracked `fmt/a.go` collision fixture and verifies that only module-qualified package files are returned.
