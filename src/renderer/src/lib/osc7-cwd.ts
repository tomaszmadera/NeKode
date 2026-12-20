// OSC 7 working-directory reports (spec ssh-session-cwd Invariant 5). The
// xterm OSC handler hands over the string after `7;`, normally
// `file://<host><percent-encoded absolute path>`. The host is ignored: the
// tile already knows the machine from the project location.

/** Longest accepted path, in characters after decoding. */
export const OSC7_MAX_PATH_LENGTH = 4096

/** The absolute path of one OSC 7 report, or null when it is not accepted. */
export function parseOsc7Cwd(data: string): string | null {
  if (!data.startsWith('file://')) return null
  const rest = data.slice('file://'.length)
  const slash = rest.indexOf('/')
  if (slash === -1) return null
  let path: string
  try {
    path = decodeURIComponent(rest.slice(slash))
  } catch {
    // A malformed percent sequence: the report is rejected (spec Failure
    // behavior), the tile keeps its previous value.
    return null
  }
  if (path.length === 0 || path.length > OSC7_MAX_PATH_LENGTH) return null
  // C0 control characters and DEL (an encoded newline or ESC) have no place on
  // a tile; the spec rejects nothing else, so C1 characters are accepted.
  for (let index = 0; index < path.length; index++) {
    const code = path.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return null
  }
  return path
}
