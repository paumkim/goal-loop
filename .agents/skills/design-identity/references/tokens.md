# Tokens

A token is a named decision. Components read names, never values, so one edit changes the whole product and light and dark stay in step.

## Three Tiers

1. **Primitive**: the raw scale. `--gray-100`, `--orange-600`, `--space-4`. Private to the token file.
2. **Semantic**: the role. `--color-surface`, `--color-ink`, `--space-gutter`. Components read these.
3. **Component** (optional): one component's exception. `--button-height`. Add it only when a semantic role would be a lie.

When a component wants a primitive, add a semantic role first.

## Naming

```
--color-<role>[-<state>]      --color-accent, --color-accent-ink, --color-danger
--font-<role>                --font-display, --font-body, --font-mono
--font-size-<n>              --font-size-3
--line-<role>                --line-tight, --line-body
--space-<n>                 --space-1 ... --space-8
--radius-<role>              --radius-sm, --radius-md, --radius-pill
--shadow-<n>                 --shadow-1, --shadow-2
--duration-<n>               --duration-1, --duration-2
--ease-<role>                --ease-out, --ease-in
--z-<layer>                  --z-dropdown, --z-modal, --z-toast
```

One spelling per concept, no abbreviations that need a glossary. Numeric suffixes are a scale, so they must stay ordered.

## Theming

```css
:root { color-scheme: light; --color-bg: #f7f6f3; /* ... */ }
[data-theme="dark"] { color-scheme: dark; --color-bg: #141311; /* ... */ }
```

- Define every semantic role in both themes; a role missing from dark falls back to the light value and looks broken.
- Components never branch on theme. They read the role.
- Set `color-scheme` so form controls and scrollbars follow.
- To follow the system, let the app shell set `data-theme` from `matchMedia("(prefers-color-scheme: dark)")`; do not duplicate the dark block in a media query.
- Support a manual override with the same attribute. The user's choice wins over the system.

## Motion

One curve for entering (`--ease-out`), one for leaving (`--ease-in`), three durations: 120ms for state, 180ms for small moves, 280ms for surfaces. Anything longer is an animation, not feedback. Wrap decorative motion in `@media (prefers-reduced-motion: reduce) { ... }` and keep the state change instant.

## Spacing and Shape

A 4px base scale: 4, 8, 12, 16, 24, 32, 48, 64. Gaps, padding and margins all draw from it, so rhythm is automatic. Radii: one for controls, one for surfaces, one pill. Elevation: borders first, two shadows at most.

## A JSON Mirror

Non-CSS surfaces (a chart library, a deck, an Expo app, a terminal theme) read the same roles from a small JSON file generated from the CSS or kept beside it. Keep one source of truth and generate the other; two hand-edited copies drift.

## Drift

Tokens rot in three places: a raw value in a component, a role that exists in CSS but not in `DESIGN.md`, and a dark value that was never checked. The cure is mechanical:

- Lint for hex values outside the token file.
- Run the contrast audit on the token sheet.
- Read `DESIGN.md` and `tokens.css` side by side at review; they must name the same roles.

## Deprecating a Token

Rename by adding the new role as an alias of the old, migrate the call sites, then delete the old name in a later change. Never reuse a retired name for a different meaning.
