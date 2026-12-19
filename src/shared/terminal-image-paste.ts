/**
 * Largest PNG a terminal image paste accepts (spec ssh-terminal-image-paste
 * Invariant 7). Shared so the renderer rejects an oversized image before the
 * IPC call and main validates the same limit at the boundary.
 */
export const PASTE_IMAGE_MAX_BYTES = 20 * 1024 * 1024

/** Size failure message, shown by the renderer and thrown by main. */
export const PASTE_IMAGE_TOO_LARGE = 'The image is too large to paste (limit 20 MiB).'
