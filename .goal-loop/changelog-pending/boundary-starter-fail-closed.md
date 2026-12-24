fix(scaffold): the seeded boundary check fails closed instead of passing vacuously

`boundaryCheckTemplate()` ended with a TODO and `process.exit(0)`, so a scaffolded project's
`node script/check-boundaries.mjs` (the maintenance check command when no `scripts.check` exists)
reported a pass without ever evaluating app -> features -> shared. It now prints `NOT EVALUATED`
on stderr and exits 2 for a real source stack (js/python/jvm/rust/go); content and unknown stacks
keep exit 0 because there is no source graph to guard. Exit 1 stays reserved for a violation.
