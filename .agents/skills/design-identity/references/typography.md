# Typography

Type does most of the design work before color is noticed. A project needs three roles, not three fonts: a display face for voice, a body face for reading, and a mono face for data.

## Roles

| Role | Job | Typical use |
| --- | --- | --- |
| display | voice, short text | page titles, section heads, the mark's wordmark |
| body | reading, long text | prose, labels, buttons, tables |
| mono | exact text | code, paths, numbers in columns, logs |

A fourth role (a serif accent, a condensed label) is allowed when it has a job no existing role covers. More than four is a collection, not a system.

## Pairing

Pair for contrast in structure, not in style: a serif display with a sans body, a geometric display with a humanist body, a tight display with a wide body. One personality per project. If both faces are shouting, nothing is heard.

Safe universal stacks, with character:

```css
--font-display: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
--font-body: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
--font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
```

When the project ships a webfont, keep the stack: the fallback is the design on a slow network. Load at most two files, subset them, and set `font-display: swap`.

## Scale

Pick one ratio and keep it: 1.2 for dense UI, 1.25 for most products, 1.333 for editorial. Define six to eight steps in `rem`, from caption to hero. A scale is a promise that two nearby sizes are never both used.

Line height moves opposite to size: tight (1.1–1.25) for display, comfortable (1.5–1.6) for body, loose (1.7–1.8) for long prose. Measure is 45–75 characters; `65ch` is a good default.

Weights: two or three at most per family. Use weight for hierarchy before adding a size. Avoid faux bold and faux italic: if the family lacks it, do not synthesize it.

## Details That Read as Craft

- Use real punctuation: curly quotes, an em dash with no spaces or an en dash with spaces, the ellipsis character.
- Use tabular numbers (`font-variant-numeric: tabular-nums`) in tables, timers and aligned figures.
- Turn off ligatures in code, keep them in prose.
- Hang punctuation in long headings when the platform supports it.
- Underline links in prose; rely on color alone only where the context is unmistakable.
- Do not justify text on the web, and do not center long paragraphs.
- Set `text-wrap: balance` on headings and `pretty` on short blocks where supported.

## Accessibility

Text at 4.5:1, large text at 3:1. Never put text in an image. Support 200% zoom without loss, and let the layout reflow instead of clipping. Avoid all-caps for long text; letter-space short caps. Do not use color as the only emphasis.

## Anti-Patterns

- More than two families on one screen.
- A display face used for body text.
- Five sizes that differ by 1px.
- Centered long paragraphs.
- Letter-spacing added to lowercase body text.
- A webfont that replaces the entire stack instead of extending it.
- Italic for emphasis in UI labels; use weight or a word.
