test: pin the pre-flight secret scan's exit-1 shapes

The scan a mutating tool call runs before touching the tree kept its exit mapping (scanner
findings vs. no tracked tree, everything else a rejection) inside an `execFile` callback no
test could reach, so only injected doubles were covered. It now lives in
`src/plugin/goal-loop/secret-scan-run.ts` as `classifyScannerFailure` plus `runSecretScan`,
and five cases in `test/plugin/host-hooks.test.ts` pin both markers, an unclassified stderr
that must reject, the stricter verdict when both markers appear, and the two real scanner
outcomes against scratch repositories.
