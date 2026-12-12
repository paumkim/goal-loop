---
name: design-identity
description: "Builds and applies a project's design identity: name, mark, palette, typography, spacing, motion, iconography and voice, recorded in DESIGN.md and design/tokens.css. Use when starting a project, designing UI, docs, slides or CLI output, choosing colors or fonts, creating a logo, theming, dark mode, or reviewing visual consistency."
license: MIT
metadata:
  version: "1.0.0"
  category: "design"
  tags: "design-system,branding,design-tokens,typography,color,accessibility,logo"
---

# Design Identity

Every project has a face, whether or not anyone chose it: the README's first screen, the button color, the tone of an error message, the terminal's output. A design identity is that face chosen on purpose and written down, so the user and the agent stop re-litigating taste on every change.

This skill is the method. The project's `DESIGN.md` is the decision record, and `design/tokens.css` is the machine form every component reads. When they disagree with the code, the code is the bug, not the document.

## When to Use

- A new project starts and no identity exists yet.
- A UI, docs page, slide deck, CLI output or error message needs to look like it belongs.
- Someone asks for colors, fonts, spacing, a logo, a theme, dark mode or a design review.
- An existing project looks inconsistent and nobody knows which value is canonical.

Skip it for a one-off script with no user-facing surface. Even a CLI has a voice, though, so "no surface" is rarer than it sounds.

## The Contract

Three layers, one direction:

1. `DESIGN.md` records decisions: identity card, palette roles, type roles, motion, voice, and the reasons.
2. `design/tokens.css` holds the values: semantic custom properties for light and dark.
3. Components read tokens only. A raw hex value in a component is a bug unless it is data (a chart series, an image).

Change a token, not a component. If a component needs a value no token covers, add the role to both layers first.

## Handholding Intake

The user hired a partner, not a questionnaire. On the first design conversation:

1. Read the project: `README.md`, `SPEC.md`, `DESIGN.md`, `design/tokens.css`, the main screen or output.
2. Propose a complete identity card in one message: name, one line, three adjectives, one palette direction, one type pairing, one mark concept, one motion feel. Mark each as "starter" or "my pick" with a one-line reason.
3. Ask one question only: "Confirm, or change one line." Never open with "what style do you want?".
4. If the user has no opinion, keep the starter. If they push back on one line, change that line and keep the rest coherent.
5. Record the result in `DESIGN.md` before writing a component.

A user who says "make it nice" has delegated taste. Accept the delegation, make a specific choice, and show it.

## Decision Order

Decide in this order, because each step constrains the next:

1. Content and audience: what is this, who reads it, in what mood?
2. Density: airy marketing page, compact dashboard, or terse terminal?
3. Type: one display face for voice, one body face for reading, one mono for data.
4. Color: neutrals first, one accent second, status colors last.
5. Mark: wordmark, monogram, or symbol, derived from the name.
6. Motion: one curve, three durations, only where it explains a change.
7. Iconography and illustration: one family, one stroke weight, or none.

## Rules of Taste

- One accent. A second accent is a status color or a mistake.
- Tint the neutrals toward the accent by a few degrees. Pure gray beside a saturated accent looks dead.
- Light and dark are designed together, not inverted. Dark is not light with the colors flipped.
- Three type sizes per block at most. Hierarchy comes from size, weight and space, not from more fonts.
- Space sits on a 4px grid. If two values are within 2px, use the same token.
- Contrast is a floor, not a style: 4.5:1 for text, 3:1 for large text and interactive boundaries.
- Icons are SVG from one family at one stroke weight. Emoji are not icons.
- Motion explains a change (enter, exit, move). Decorative motion is the first thing to remove.
- If a choice needs a paragraph to defend, it is probably the wrong choice.

## Avoid the Generic AI Look

These read as generated, not designed: Inter/Roboto/Arial/system as the display face, purple-to-blue gradients on white, glassmorphism everywhere, emoji as UI icons, three equal feature cards with generic icons, centered everything, a dark hero with a glowing orb. Use them only when the brief truly calls for them, and then commit harder than the cliché.

## Surfaces

The same identity adapts to each surface; it does not fork:

- Web UI: tokens drive every color, radius, shadow and duration.
- Docs and README: the display face for headings, the body face for prose, one accent for links.
- CLI: map tokens to ANSI (accent = prompt, muted = hints, danger = errors, ok = success). Respect `NO_COLOR`.
- Slides and decks: the same type roles and accent order; chart series follow the palette's fixed order.
- Error messages and empty states: the voice layer, written like a person.

## Workflow

Writing a new surface:

1. Read `DESIGN.md` and `design/tokens.css`.
2. Name the roles the surface needs before choosing values.
3. Reuse an existing token. Add a role only when it is genuinely new.
4. Build the smallest version, then compare it with the rest of the project.
5. Run the contrast audit on the token sheet.
6. Update `DESIGN.md` when a decision changed.

Reviewing a design:

1. Read the identity card first: does the screen sound like the same project?
2. Check the tokens: any raw value, any off-grid space, any second accent?
3. Check the type: how many sizes, weights, families?
4. Check the states: hover, focus, disabled, empty, error, loading, dark.
5. Check the floor: contrast, focus ring, reduced motion, color not the only signal.
6. Name findings by severity, and fix the token before the screen.

## Audit Checklist

```
- [ ] DESIGN.md and tokens.css agree with the code
- [ ] One accent, status colors reserved
- [ ] Neutrals tinted, light and dark both designed
- [ ] Type roles limited, measure readable
- [ ] Spacing on the 4px grid, radii from the scale
- [ ] Icons one family, no emoji
- [ ] Text 4.5:1, large text and UI 3:1
- [ ] Focus visible, reduced motion respected
- [ ] Empty, error, loading, disabled states designed
- [ ] Voice consistent in labels, errors and empty states
```

## Tools

`scripts/contrast.mjs` checks a token sheet or a pair of colors against the WCAG floor:

```bash
node scripts/contrast.mjs design/tokens.css
node scripts/contrast.mjs "#c2410c" "#ffffff"
```

Exit 0 means every checked pair passes; 1 names the failing pairs.

## References

| Topic | File |
| --- | --- |
| Color roles, palettes, dark mode, terminal mapping | [references/palette.md](references/palette.md) |
| Type pairing, scales, fallbacks, measure | [references/typography.md](references/typography.md) |
| Wordmark, monogram, symbol, favicon, clear space | [references/mark.md](references/mark.md) |
| Token architecture, naming, motion, theming | [references/tokens.md](references/tokens.md) |
