import { randomBytes } from 'node:crypto'
import { AppError } from '@shared/ipc-error'
import type { SshTarget } from '@shared/ssh-target'
import { PASTE_IMAGE_MAX_BYTES, PASTE_IMAGE_TOO_LARGE } from '@shared/terminal-image-paste'
import type { SshScriptResult } from '../ssh/ssh-client'

// Image paste into an SSH project terminal (spec ssh-terminal-image-paste):
// the PNG bytes go to the remote host on stdin of one non-interactive ssh
// invocation, and the remote absolute path comes back for the terminal to
// paste. Host, user and port come only from the project's target.

export const PASTE_IMAGE_UNSUPPORTED = 'Image paste is only available in SSH project terminals.'
export const PASTE_IMAGE_SAVE_FAILED = 'The image could not be saved on the SSH host.'

/** Remote file name pattern (spec Invariant 5). */
export const PASTE_IMAGE_NAME_PATTERN = /^clip-\d{8}-\d{6}-[0-9a-f]{8}\.png$/u

/**
 * Remote script. `$1` is the file name (positional data, never script text);
 * stdin is the PNG. Cleanup of files older than 24 hours never fails the
 * upload (spec Invariant 8); a failed write removes the partial file.
 */
export const PASTE_IMAGE_SCRIPT = [
  'umask 077',
  'test -n "$HOME" || exit 1',
  'd="$HOME/.cache/nekode/paste"',
  'mkdir -p "$d" || exit 1',
  'find "$d" -type f -name \'clip-*.png\' -mtime +0 -exec rm -f {} + 2>/dev/null',
  'f="$d/$1"',
  'if cat > "$f"; then printf \'%s\\0\' "$f"; else rm -f "$f"; exit 1; fi',
].join('\n')

/** The ssh client surface the upload needs (injectable in tests). */
export interface SshInputScriptClient {
  runScriptWithInput(
    target: SshTarget,
    script: string,
    args: readonly string[],
    input: Uint8Array,
  ): Promise<SshScriptResult>
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** `clip-<UTC yyyyMMdd-HHmmss>-<8 lowercase hex>.png` (spec Invariant 5). */
export function pasteImageName(
  now: Date = new Date(),
  suffix: () => string = () => randomBytes(4).toString('hex'),
): string {
  const date = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`
  const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`
  return `clip-${date}-${time}-${suffix()}.png`
}

/**
 * Uploads the PNG to `$HOME/.cache/nekode/paste/` on the target host and
 * returns the remote absolute path. Connection and shell failures keep the
 * ssh client's typed errors; a failed remote write is the save error.
 */
export async function uploadPasteImage(
  client: SshInputScriptClient,
  target: SshTarget,
  png: Uint8Array,
  name: string = pasteImageName(),
): Promise<string> {
  if (png.byteLength > PASTE_IMAGE_MAX_BYTES) {
    throw new AppError('validation', PASTE_IMAGE_TOO_LARGE)
  }
  const result = await client.runScriptWithInput(target, PASTE_IMAGE_SCRIPT, [name], png)
  const path = result.fields[0] ?? ''
  if (result.exitCode !== 0 || !path.startsWith('/') || !path.endsWith(`/${name}`)) {
    throw new AppError('unknown', PASTE_IMAGE_SAVE_FAILED)
  }
  return path
}
