# File Layout

A predictable layout removes a search from every change. The reader should guess a path, not hunt for one.

## The Core Rule

Every file has one obvious home, and that home is decided by what the file does, not by who created it or when.

## Layout Rules

- Each top-level folder holds one kind of thing. A folder that needs a sentence to explain is two folders.
- A component or module owns its styles, its tests, and its data, in one folder.
- Shared code moves up only after two or more owners need it.
- A file sits next to the code that changes with it.
- No file is named after a type of change (`new`, `old`, `temp`, `final`, `v2`).

## TypeScript Frontend

```text
src/
├── components/
│   ├── common/
│   │   └── Button/
│   │       ├── Button.tsx
│   │       ├── Button.module.css
│   │       └── Button.test.tsx
│   └── ProductCard/
│       ├── ProductCard.tsx
│       ├── ProductCard.module.css
│       └── ProductCard.test.tsx
├── pages/
│   └── Home.tsx
├── hooks/
│   └── useDebounce.ts
├── utils/
│   └── formatDate.ts
├── assets/
│   ├── images/
│   └── icons/
└── styles/
    └── global.css
```

## TypeScript Backend

```text
src/
├── routes/          # HTTP surface only: parse, call, respond
├── services/        # Business rules and use cases
├── repositories/    # Data access
├── schemas/         # Request and response validation
├── middleware/
├── config/
├── lib/             # Third-party clients and plain helpers
└── index.ts
```

The rule behind this split: a route handler has no business rules, a service has no SQL, a repository has no HTTP.

## Python Package

```text
myapp/
├── __init__.py
├── api/
│   └── routes.py
├── services/
│   └── billing.py
├── repositories/
│   └── invoices.py
├── models/
│   └── invoice.py
├── schemas/
│   └── invoice.py
├── cli.py
└── settings.py

tests/
├── unit/
├── integration/
└── conftest.py
```

## Go Service

```text
cmd/
└── server/
    └── main.go
internal/
├── handler/
    ├── service/
    ├── store/
│   └── model/
pkg/
└── version/
```

`internal/` keeps the package private to the module. `cmd/` holds one folder per binary.

## Adding a Folder

Add a top-level folder when all of these are true:

1. It holds a kind of thing that no existing folder holds.
2. More than one file will live in it.
3. The name is a noun a reader would guess.

Until then, keep the file next to its sibling. Deep trees built ahead of need are the same mistake as premature abstraction, applied to directories.

## Naming Folders

| Rule | Example |
| --- | --- |
| Plural for collections of things | `components`, `services` |
| Singular for a single concept | `util`, `config` |
| No abbreviations | `services`, not `svcs` |
| No numbers | `handlers/v2`, not `handlers2` |

## Checklist

```
- [ ] Each top-level folder holds one kind of thing
- [ ] Every module owns its styles, tests, and data in one place
- [ ] Shared code lives at the level where its owners live
- [ ] No file is named new, old, temp, final, or v2
- [ ] The path of a new file is guessable from its purpose
```
