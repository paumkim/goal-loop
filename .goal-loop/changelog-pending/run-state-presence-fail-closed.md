# run-state-presence-fail-closed

Run-state marker reads now fail closed for dangling, looping, and otherwise unknown symlink presence across the runtime, harness, and Pi extension. The Pi extension registers no commands or handlers when such a marker is present. Added regression tests for both scopes and valid symlink controls.
