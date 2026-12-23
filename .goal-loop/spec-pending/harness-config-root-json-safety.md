The harness package resolves user roots through `packages/harness/src/user-roots.ts`: `$HOME` is trimmed and a blank value falls back to the passwd entry, and `XDG_CONFIG_HOME` is honored only when absolute (per the XDG spec), for both CLI install roots and provider detection hints.

JSON merge and removal in `packages/harness/src/install.ts` return `unchanged` when the merged or pruned document is deep-equal to the existing document, so a no-op install/uninstall leaves compact user bytes and the backup list untouched.

Version parsing in `packages/harness/src/compatibility.ts` rejects a four-part version instead of matching a shifted three-part suffix, so `harness doctor` reports `unknown` compatibility for malformed versions.
