// OSC 7 working-directory reports (spec ssh-session-cwd Invariant 7). The
// xterm OSC handler hands over the string after `7;`, normally
// `file://<host><percent-encoded absolute path>` (including RFC 8089 Windows
// paths `file://<host>/C:/...` and hostless `file://C:/...`). The host is
// ignored: the app already knows the machine from the project location.

/** Longest accepted path, in characters after decoding. */
export const OSC7_MAX_PATH_LENGTH = 4096

/** Hostless Windows drive path right after `file://`, e.g. `C:/...` or `C:\...`. */
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/

/** The absolute path of one OSC 7 report, or null when it is not accepted. */
export function parseOsc7Cwd(data: string): string | null {
  if (!data.startsWith('file://')) return null
  const rest = data.slice('file://'.length)
  let rawPath: string
  if (WINDOWS_DRIVE_PREFIX.test(rest)) {
    rawPath = `/${rest}`
  } else {
    const slash = rest.indexOf('/')
    if (slash === -1) return null
    rawPath = rest.slice(slash)
  }
  let path: string
  try {
    path = decodeURIComponent(rawPath)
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
