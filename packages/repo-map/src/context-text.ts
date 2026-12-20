/** Escaping for repo-map's text protocols. Repository paths and file bodies are untrusted. */

const XML_TEXT_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
}

const XML_ATTRIBUTE_ESCAPES: Readonly<Record<string, string>> = {
  ...XML_TEXT_ESCAPES,
  '"': "&quot;",
  "'": "&apos;",
  "\r": "&#13;",
  "\n": "&#10;",
}

const escapeWith = (value: string, escapes: Readonly<Record<string, string>>): string =>
  value.replace(/[&<>"'\r\n]/g, (character) => escapes[character] ?? character)

/** Escape text before placing it between XML-like context tags. */
export const escapeContextText = (value: string): string => escapeWith(value, XML_TEXT_ESCAPES)

/** Escape a path used as a quoted XML-like attribute, including line breaks. */
export const escapeContextAttribute = (value: string): string => escapeWith(value, XML_ATTRIBUTE_ESCAPES)

/** Escape one path or symbol for the line-oriented map/files output. */
export const escapeContextLine = (value: string): string =>
  escapeContextText(value)
    .replaceAll("\\", "\\\\")
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
