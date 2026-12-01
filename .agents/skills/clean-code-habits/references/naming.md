# Naming

A name is the cheapest documentation in the codebase and the first thing a reader parses. Get it right and the code reads closer to prose.

## The Core Rule

A reader should get the meaning of a name from the name alone. No surrounding context, no comment required.

Test: cover the identifier and read the line. Does it still make sense?

```ts
// hard to read
const d = getUser(id);
if (d && d.lvl > 3) grant(d.id);

// readable
const user = getUser(id);
if (user && user.accessLevel > AccessLevel.MANAGER) grant(user.id);
```

## Rules by Category

### Variables and fields

| Rule | Example |
| --- | --- |
| Name the value, not the type | `userCount`, not `num` or `int` |
| Name the unit when it is not obvious | `timeoutMs`, `retryDelaySeconds` |
| Booleans read as assertions | `isEnabled`, `hasPendingItems`, `canEdit` |
| Collections read as plurals | `users`, `pendingRequests` |
| Negative names cost extra reading | use `isDisabled`, not `isNotEnabled` |
| No `_` prefix except where the language demands it | `private_name` in Python, `name` in TypeScript |

### Functions and methods

| Rule | Example |
| --- | --- |
| Start with a verb | `formatDate`, `parseInvoice`, `sendReceipt` |
| Say what it returns, not what it does | `getUserById` over `getData` |
| Booleans answer a question | `isExpired`, `canRefund` |
| No `handle`, `process`, `do` prefixes | `onSubmit`, `refundOrder` |
| Avoid `get` for anything with a side effect | `saveOrder`, not `getOrder` |
| Suffix an async function only if the call site needs it | `fetchUser` over `fetchUserAsync` |

### Classes and types

| Rule | Example |
| --- | --- |
| Noun, singular, specific | `Invoice`, `PaymentGateway`, `SessionCache` |
| Name the responsibility, not the pattern | `RetryPolicy`, not `StrategyManager` |
| Avoid suffixes that add nothing | `Helper`, `Util`, `Manager`, `Base` |
| Keep one concept per type | `User` and `UserAddress`, not `UserAndAddress` |

### Files and folders

| Rule | Example |
| --- | --- |
| Match the file to its main export | `invoice.ts` exports `Invoice` |
| kebab-case for files in JavaScript and TypeScript | `use-debounce.ts` |
| snake_case for files in Python | `format_date.py` |
| lowercase, no separators in Go | `invoice.go` |
| Test files carry the subject and the kind | `invoice.test.ts`, `test_invoice.py` |
| One folder, one thing | `components/Button/Button.tsx` |

## Language Conventions

| Language | Style | Example |
| --- | --- | --- |
| TypeScript, JavaScript | camelCase, PascalCase for types, kebab-case files | `userProfile`, `Invoice`, `use-debounce.ts` |
| Python | snake_case, PascalCase for classes | `user_profile`, `Invoice`, `format_date.py` |
| Go | camelCase, short receivers, lowercase files | `userProfile`, `Invoice`, `invoice.go` |
| Rust | snake_case, PascalCase for types | `user_profile`, `Invoice` |
| Java, Kotlin | camelCase, PascalCase for types | `userProfile`, `Invoice` |
| Shell | snake_case for functions and variables | `cleanup_worktree()` |

## Generic Names to Replace

`data`, `info`, `obj`, `result`, `res`, `tmp`, `temp`, `foo`, `bar`, `baz`, `stuff`, `thing`, `item`, `value`, `val`, `handle`, `process`, `util`, `utils`, `manager`, `helper`, `misc`, `foo2`.

Not every occurrence is a defect. A local `value` in a three-line loop is fine. A field named `data` on a class that crosses a module boundary is not.

## When to Rename

- A name needs a comment to explain it.
- Two names in the same file mean different things and differ only by a suffix.
- The name says what the code does, not what the code is.
- The name is wrong after a behavior change. Rename it in the same commit as the change.

## Anti-Patterns

```ts
// Abbreviations that cost a lookup
const usrCfg = getUserConfig();

// Suffix counters from copy-paste
function onClick2() {}

// Suffix that lies
const userData = new Map<string, User>(); // it is a Map, not a list

// Type in the name
const stringUserName = user.name;

// Dissonant pair
const InvoiceManager processes payments.
```

## Checklist

```
- [ ] Every name is readable without surrounding context
- [ ] Functions start with a verb
- [ ] Booleans read as assertions
- [ ] Collections are plural
- [ ] No generic placeholder names
- [ ] No suffix counters
- [ ] File name matches the main export
- [ ] Names follow the language's case convention
```
