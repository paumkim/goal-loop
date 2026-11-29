# Recap

When I say "recap", reply with ONLY this compact handoff block, no other prose, in exactly this format. Put each field on its own line:

STATE: <one line: repo + what's being worked on>
DIAGNOSIS: <verified finding + file:line evidence>
MODEL: <the intended/correct design>
ACTION: <what was sent/done, to whom, and their reply>
NEXT: <what happens next; what not to do>

- Keep the whole block under 10 lines.
- Preserve exact paths, slugs, and IDs; do not paraphrase or shorten them.
- Label anything you did not verify as UNVERIFIED instead of stating it as fact.
- Write NO CHANGE when there is nothing new to report.
- Make the block self-contained: a fresh session with all old session state removed (like `/reset-context`) must be able to continue from it alone.
- Add no greeting, heading, reasoning, or closing — only the five lines above.
- `/reset-context <recap>` loads this contract into its command description and carries the block into the cold checkpoint; the no-argument form still starts with no history.
