# design/

The design identity, in three layers.

| File | Role |
| --- | --- |
| `../DESIGN.md` | decisions: identity card, roles, voice, reasons |
| `tokens.css` | values: semantic custom properties, light and dark |
| `mark.svg`, `favicon.svg`, `social-card.svg` | outputs, once they exist |

Start with `.agents/skills/design-identity/SKILL.md`. Change a token before you change a component. After a palette edit, run the contrast audit:

```bash
node .agents/skills/design-identity/scripts/contrast.mjs design/tokens.css
```

Assets are original work: no stock logos, no traced marks, no emoji as an icon.
