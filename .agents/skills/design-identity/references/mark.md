# Mark

The mark is the smallest piece of the identity: the thing that survives at 16px, in one color, without the name beside it. Build it last, after the name, the one line and the palette are settled.

## Three Forms

| Form | What it is | When it wins |
| --- | --- | --- |
| wordmark | the name set in the display face | the name is short and distinctive |
| monogram | one or two letters in a frame | the name is long, or the wordmark is unreadable small |
| symbol | an abstract or pictorial shape | the product has a concrete image, or the mark must work alone |

Start with the wordmark. A monogram is a wordmark's fallback, and a symbol is a claim that the shape means something. Most projects need a wordmark plus a favicon, not a symbol.

## Concept Tests

A mark ships when it passes all of them:

1. One-second read: a stranger can say what it is, or at least remember it.
2. 16px: it survives as a favicon without detail loss.
3. One color: it works in `currentColor`, black, white and on the accent.
4. No text inside the symbol: tiny type is unreadable and untranslatable.
5. No gradient, shadow, bevel or 3D: those are presentation, not mark.
6. It is not a traced stock icon, a letter in a default circle, or an emoji.

If the concept needs a caption to be understood, it is an illustration, not a mark.

## SVG Rules

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" role="img" aria-labelledby="mark-title">
  <title id="mark-title">Project mark</title>
  <path fill="currentColor" d="..."/>
</svg>
```

- One `viewBox`, usually 24 or 32, with the shape drawn on the grid.
- `fill="currentColor"` or `stroke="currentColor"`; no hardcoded palette value.
- Plain paths and primitives. No embedded font, no `<text>`, no filter, no raster image.
- Round joins consistently, and keep one optical weight across the shape.
- Name the file for its role, not its version: `mark.svg`, `mark-mono.svg`, `favicon.svg`.

## Favicon and Social Card

- `favicon.svg`: the mark simplified for 32px, with a background that reads on light and dark browser chrome. Add a 16px check; if it turns to mush, drop detail.
- `social-card.svg`: 1200×630, the mark at one corner, the name and one line, the `bg` and `ink` tokens. It is the first impression on every shared link.
- `mark-mono.svg`: a single-color version for stamps, watermarks and terminal output.

## Clear Space and Size

Clear space is at least the height of the mark's counter or half its height, whichever is larger. Nothing (text, edge, other logo) enters it. Minimum size: 24px for the symbol, 16px for the favicon, and the size at which the wordmark stops being legible for the full lockup.

## Don'ts

Do not stretch, rotate, recolor outside the palette, add effects, outline it, place it on a busy photo, or pair it with a second mark. Do not redraw it per surface: export variants from one source.

## Voice Is Part of the Mark

The name, the one line and the tone are the verbal half of the identity. Write them down with the visual half:

- Name: what it is called, spelled one way.
- One line: what it does, for whom, in plain words.
- Voice: three "do say" examples and three "never say" examples.

A mark with no voice is a sticker. A voice with no mark is a blog.
