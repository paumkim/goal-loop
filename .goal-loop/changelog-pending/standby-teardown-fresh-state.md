---
<!-- behavior-change: standby-teardown-fresh-state — Re-check standby teardown after the fresh coordinator-state read so an aborted plugin instance cannot send or steer a merge wake or mutate records after disposal; covered by `test/plugin/standby-host-busy.test.ts`. -->
