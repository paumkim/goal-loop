## Placeholder finding titles

`goal-loop findings add` now applies the existing placeholder rule to `title`, rejecting values such as `unknown` instead of recording proof-incomplete security findings. The title length check and all other checklist fields are unchanged; the regression case is in `test/release/cli-installer.test.ts`.
