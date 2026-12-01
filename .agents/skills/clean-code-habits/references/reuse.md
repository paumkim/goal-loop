# Reuse and Duplication

Duplication is cheaper than the wrong abstraction. A shared component that grows flags to fit every caller costs more than three copies of a small block.

## The Core Rule

The third copy becomes the shared thing. The first two stay local until the third proves the shape.

## The Extraction Test

Extract a block when all of these hold:

1. The block appears three or more times.
2. The copies are identical in behavior, not just in shape.
3. The block changes for the same reason every time.
4. The block has a name you can write down.

If you cannot fill in the name, do not extract yet.

## What To Share, What To Copy

| Situation | Move |
| --- | --- |
| Same logic, three callers, one reason to change | Extract into a shared function or component |
| Same shape, different reasons to change | Copy, and say so in a comment |
| Same shape, different data | Copy with different data |
| One caller today, maybe more later | Leave it local |
| Configuration that differs per caller | Copy, or pass a small config object with named fields |

## The Cost Of Premature Abstraction

A shared component that has to serve every caller usually grows:

- a boolean flag per special case
- a nullable parameter for the case nobody has yet
- a config object with fields only one caller uses

That component is now harder to read than three copies were. The duplication was not the problem. The shared contract was.

## Signs You Extracted Too Early

- The name has "or" in it: `parseOrFormat`, `renderCardOrList`.
- A parameter is only ever passed one value.
- The shared version has more branches than the copies.
- Callers pass `null` to mean "default".
- You are adding a flag to keep one old caller working.

Undo the extraction. Copy the block back. Keep the copies.

## Shared Code Placement

- A helper used by one folder lives in that folder.
- A helper used by three folders moves to `utils` or `lib`.
- A helper that grows a config object per caller usually wants to be a type, a class, or a strategy.

## DRY Without Dogma

DRY is a tool, not a rule. The target is code where a change lands in one place when that change is actually wanted everywhere.

Sometimes one place is wrong. A pricing rule and a display rule can look identical and change for different reasons. Duplicating them is correct.

## Checklist

```
- [ ] No block is copied a third time
- [ ] Every shared function has a name that fits on one line
- [ ] No shared function takes a flag nobody sets
- [ ] Shared code sits at the level of its callers
- [ ] Copies that must stay separate carry a comment saying why
```
