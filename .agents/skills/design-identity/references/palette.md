# Palette

Color carries three jobs: separate surfaces, carry meaning, and give the project a mood. Do them in that order. A palette that is pretty but cannot separate a card from a page is a failed palette.

## Roles, Not Colors

Name the job, then pick the value. Every project needs these roles; add more only when a surface proves it.

| Role | Job | Notes |
| --- | --- | --- |
| `bg` | the page | not pure white or pure black |
| `surface` | cards, inputs, menus | one step from `bg` |
| `surface-2` | nested or hovered surface | two steps at most |
| `ink` | body text | near-black, tinted |
| `muted` | hints, metadata, disabled text | still readable |
| `line` | hairlines and borders | soft, not a second text color |
| `line-strong` | focused or selected borders | |
| `accent` | primary action, links, active state | exactly one hue |
| `accent-ink` | text on `accent` | check it, do not assume white |
| `accent-soft` | selected row, badge fill | accent at low alpha |
| `ok` / `warn` / `danger` | status only | never decorative |
| `focus` | the focus ring | often the accent |

## Choosing the Accent

Derive it from the content, not from the trend of the month: the product noun, the place, the material, the feeling in the one-line description. Then test it:

1. Put it on `bg` as a link. Does it read at 4.5:1?
2. Put `accent-ink` on it as a button. Does that read at 4.5:1?
3. Shrink it to a 16px icon. Does it still look like the same color?
4. Place it beside `ok`, `warn` and `danger`. Does it stay distinct?

If it fails any test, change lightness first, hue second. One hue with a few lightness steps beats three related hues.

## Neutrals

Tint the neutral ramp toward the accent hue by roughly 3–8 degrees of hue and 4–12% saturation. The result reads as a family without anyone noticing why. Keep the ramp ordered by lightness and reuse the same steps in light and dark.

In dark mode, do not invert. Start from a near-black `bg` with a little of the accent's hue, lift `surface` by a clear step, and lower the accent's saturation or raise its lightness so it does not vibrate. Text in dark mode wants slightly less weight, not more.

## Status Colors

Reserve them. A green button that is not "success" teaches the user that green means nothing. Pair every status with a word or an icon, because color alone excludes color-blind readers. Pick status hues far enough from the accent that a glance tells them apart.

## Data Series

When charts appear, fix an order once and reuse it everywhere: series 1 is always the accent, series 2–6 follow a tested sequence. Keep the order stable across light and dark (adjust lightness, not order). Check the sequence with a color-blindness simulator before shipping.

## Terminal Mapping

A CLI is a surface too. Map the roles to ANSI:

| Role | ANSI |
| --- | --- |
| `accent` | cyan or magenta, the prompt |
| `ink` | default foreground |
| `muted` | bright black, hints |
| `ok` | green |
| `warn` | yellow |
| `danger` | red |
| `focus` | reverse video or bold, never a color alone |

Honor `NO_COLOR` and a non-TTY stdout: no escape codes when color is not wanted. Symbols and wording carry the meaning; color is a reinforcement.

## Contrast Floors

- Body text: 4.5:1 against its background.
- Large text (24px, or 19px bold): 3:1.
- Interactive boundaries, focus rings, icons that carry meaning: 3:1.
- Disabled text is exempt from WCAG, but keep it at 3:1 so it is still readable.

Run `node scripts/contrast.mjs design/tokens.css` after every palette edit. It checks the role pairs that usually fail.

## Anti-Patterns

- Gray text on a colored fill without checking the pair.
- A second accent introduced for one badge.
- Pure `#000` and `#fff` as the page pair: harsh, and impossible to layer.
- Opacity used to create a muted color: it changes with the background. Define the value.
- A gradient as the only source of hierarchy.
- Status colors reused for decoration.
- Dark mode built by inverting light mode.
