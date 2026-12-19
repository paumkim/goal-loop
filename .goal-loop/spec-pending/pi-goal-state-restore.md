# Pi goal state restores unreadable verdict streaks

The Pi extension's `session_start` restores `unreadableStreak` from its persisted custom goal entry, accepting only finite non-negative values and flooring them; missing or invalid values default to zero. A restart therefore cannot reset the two-unreadable-reply disarm guard. `packages/harness/test/pi-extension.test.ts` covers restart persistence and invalid restored values.
