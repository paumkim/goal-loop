# The Review Pass

A review of a diff is a short, ordered pass. Ten minutes with this order catches most of what a long review with the wrong order misses.

## The Order

### 1. Names

Read the identifiers first. Most review comments are naming comments, and a name that is wrong makes the rest of the diff hard to judge.

Ask: could a reader who has never seen this file tell what each name means?

### 2. Layout

For each new or moved file: is this where a reader would look for it? Is the folder holding one kind of thing?

### 3. Duplication

Look for the same block three times. Look for a shared function that grew a flag to fit a second caller.

### 4. Comments

Read each comment. Delete the ones that restate the code. Rewrite the ones that say "why" without saying which why.

### 5. Behavior

Last. Read the logic knowing the names, the layout, and the intent.

## Severity

| Severity | Meaning | Example |
| --- | --- | --- |
| Blocker | Wrong behavior, data loss, a security hole | The retry drops the second page of results |
| Major | Correct but will cost real time later | A 400-line module with four jobs |
| Minor | Small friction for the next reader | A misleading name, a stale comment |
| Nit | Preference, no cost to ignore | Import order, wrapping |

Say which one you mean. "This is a nit" lets the author skip it. "This is a blocker" stops the merge.

## Review Comments Worth Writing

- The name says what it is, not what it does. `pendingRequests` over `reqList`.
- This is the third copy of the pagination block. Extract it into `paginate`.
- The comment restates the code. Delete it.
- This folder now holds pages, hooks, and components. Split it before the fourth one arrives.
- The flag `legacyMode` has one caller left. Remove it and delete the branch.

## Comments Not Worth Writing

- "Consider refactoring this" with no reason and no target.
- "Why did you do it this way?" as an opener. Ask what the code does, then ask only what the answer changes.
- Restating the diff back to the author.
- Style the formatter already enforces.

## Reviewing Your Own Diff

Before you ask for a review, run the pass yourself:

1. Read the diff with the names only. Would a stranger know what this changes?
2. Run `scripts/code-hygiene.sh` on the changed paths.
3. Check that the change does one thing. Split it if it does two.
4. Confirm the behavior is unchanged if the change was a cleanup.

## Checklist

```
- [ ] Names are readable without context
- [ ] New files are in the folder the layout implies
- [ ] No third copy of a block
- [ ] No comment restates the code
- [ ] Each comment names its severity
- [ ] The change does one thing
```
