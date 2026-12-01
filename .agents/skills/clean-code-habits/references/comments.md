# Comments

A comment earns a line when the code cannot carry the information itself. Most comments in a healthy codebase are shorter than the code they sit above.

## The Core Rule

Explain why, not what. The code already says what.

## The Four Comment Forms

Keep a comment when it records one of these.

### Constraint

A rule the code must obey and the reader would not guess.

```ts
// The gateway rejects requests larger than 32 KB, so chunk before uploading.
```

### Decision

A choice with a reason. The reason is the value. The choice is visible in the code.

```ts
// Retries use jitter because a fleet-wide retry storm takes the gateway down.
```

### Workaround

A defect in something you do not control, and the cost of living with it.

```go
// The upstream client leaks connections on retry, so we close them ourselves.
```

### Hazard

Something that will break if a reader changes the code without knowing.

```python
# The scheduler assumes this runs before midnight UTC.
```

## Delete These

| Comment | Why it goes |
| --- | --- |
| `// loop starts` | The loop is right there |
| `// increment counter` | The code says it |
| `// set the value` | The code says it |
| `// import the module` | The import says it |
| `// TODO: fix this` | Either fix it or file it with an owner |
| A comment above a function that repeats its name | The name is the documentation |

## Placement

- Put the comment above the block it describes, not inline at the end of a line.
- Keep it within three lines of what it describes.
- One sentence. Two if the second carries the reason.
- Use the language's comment syntax and no other.

## Style

- Write for someone with less context than you.
- State the constraint, not the emotion: "the gateway rejects requests over 32 KB", not "this is super important".
- Do not narrate your feelings, your session, or the date you wrote the code.
- Delete commented-out code. Version control remembers it.

## Before And After

```ts
// Bad
// Loop through the users array
for (const user of users) {
  // Check if the user is active
  if (user.active) {
    // Add the user to the result array
    result.push(user);
  }
}

// Good
const activeUsers = users.filter((user) => user.active);
```

```python
# Bad
# Loop over the items
for item in items:
    # Multiply by two
    doubled.append(item * 2)

# Good
doubled = [item * 2 for item in items]
```

## Comment Budget

A file with a comment on every line is a file whose code is being read aloud. Two ways to fix it:

1. The code is doing too much. Extract, rename, split.
2. The code is fine and the comments are noise. Delete them.

## Checklist

```
- [ ] No comment restates the line below it
- [ ] Every surviving comment names a constraint, decision, workaround, or hazard
- [ ] No commented-out code
- [ ] No comment without an owner or a date on a TODO
- [ ] Comments sit above the block they describe
```
