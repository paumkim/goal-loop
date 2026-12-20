# non-git-startup-contract

Aligned the live acceptance spec and startup comments with the shipped scaffold: a folder without a repository is git-initialized by default with an initial commit and `dev` branch, while `GOAL_LOOP_NO_GIT_INIT=1` keeps runtime-only startup. No runtime behavior changed.

Regression coverage: `test/docs/retired-loop-doc-claims.test.ts` pins the live SPEC contract and rejects the stale no-git-mutation claim.
