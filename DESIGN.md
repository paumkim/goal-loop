# DESIGN

This project's design identity: one page, kept current. The machine form is `design/tokens.css`; assets live in `design/`.

Read `.agents/skills/design-identity/SKILL.md` before changing anything here.

## Identity card

- Name: <project name>
- One line: <what it does, for whom>
- Mark: <wordmark | monogram | symbol>; concept: <one line>
- Personality: <three adjectives>
- Voice: <do say> / <never say>
- Audience: <who reads or uses this>

## Surfaces

<web UI | docs | CLI | slides | library>. The identity shows up in <list the real surfaces>.

## Palette

One accent, tinted neutrals, reserved status colors. Values live in `design/tokens.css`.

| Role | Light | Dark | Use |
| --- | --- | --- | --- |
| bg | #f7f6f3 | #141311 | page |
| surface | #ffffff | #1d1b18 | cards, inputs |
| ink | #1c1b19 | #ece9e2 | body text |
| muted | #5f5c56 | #a8a49b | hints, metadata |
| line | #e4e1da | #302d28 | borders |
| accent | #c2410c | #fb923c | primary action, links |
| accent-ink | #ffffff | #1c1b19 | text on accent |
| ok / warn / danger | #166534 / #92400e / #b91c1c | #4ade80 / #fbbf24 / #f87171 | status only |

Why this accent: <one line>.

## Typography

| Role | Family | Weight | Size | Use |
| --- | --- | --- | --- | --- |
| display | <family> | 600–700 | clamp(1.95rem, 4vw, 2.44rem) | headings |
| body | <family> | 400 | 1rem | prose, labels |
| mono | <family> | 400 | 0.875rem | code, data |

Scale: <1.25>; measure: <65ch>; line height: <1.6 body, 1.15 display>.

## Space, shape, motion

- Spacing: 4px grid, `--space-1` through `--space-8`.
- Radii: <4 | 8 | 12 | pill>; one rule for controls, one for surfaces.
- Elevation: two shadows at most; borders before shadows.
- Motion: `--ease-out` for enter, `--ease-in` for exit, 120/180/280ms; respect reduced motion.

## Icons and illustration

- Icon family: <Lucide | Heroicons | custom>, stroke <1.5>, sizes 16/20/24.
- Illustration: <none | one line style | diagrams only>. Never mix styles.

## Components

- Button: primary (accent), secondary (surface + line), ghost. One primary per view.
- Input: surface, line, focus ring; error text in danger plus an icon.
- Card: surface, line, radius. No shadow unless it floats.
- Nav: one active state, accent underline or soft fill.
- Empty state: one line, one action, optional mark.
- Error: what happened, what to do, one voice.

## Accessibility floor

4.5:1 text, 3:1 large text and UI; visible focus; keyboard reachable; no color-only signals; reduced motion; 200% zoom without loss.

## Assets

```
design/
  tokens.css       the values
  mark.svg         the mark, currentColor
  favicon.svg      32px legible
  social-card.svg  1200x630
```

## Decisions

| Date | Decision | Why | Reversed by |
| --- | --- | --- | --- |
| | starter identity adopted | no identity existed yet | a recorded replacement |

## Anti-patterns

Project-specific never list: <...>.
