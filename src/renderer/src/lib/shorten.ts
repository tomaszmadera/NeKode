/** Text of at most `max` UTF-16 units; a longer one ends with an ellipsis and never with half a character. */
export function shorten(text: string, max: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= max) return trimmed
  return `${trimmed
    .slice(0, max - 1)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd()}…`
}
