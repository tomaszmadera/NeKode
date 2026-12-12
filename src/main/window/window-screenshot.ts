import { AppError } from '@shared/ipc-error'
import { ClipboardItem, clipboard, type NativeImage } from 'electron'

/** The capture surface of the invoking window (Electron `WebContents`). */
export interface CapturableContents {
  capturePage(): Promise<NativeImage>
}

/** Writes PNG bytes to the system clipboard as one image entry. */
export type PngClipboardWriter = (png: Buffer) => Promise<void>

export const WINDOW_SCREENSHOT_ERROR = 'Failed to copy the window screenshot.'

/** Electron's async clipboard (the sync `writeImage` is gone in Electron 44). */
export const writePngToClipboard: PngClipboardWriter = (png) =>
  clipboard.write([
    new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) }),
  ])

/**
 * Captures the whole content area of the invoking window and writes it to the
 * system clipboard as an image (window-screenshot-terminal-clipboard spec
 * Behaviour 2). An empty capture, such as a minimized window, is an error and
 * leaves the clipboard unchanged (spec Errors).
 */
export async function copyWindowScreenshot(
  contents: CapturableContents,
  writePng: PngClipboardWriter = writePngToClipboard,
): Promise<void> {
  let image: NativeImage
  try {
    image = await contents.capturePage()
  } catch (error) {
    console.error('[window] capturePage failed:', error)
    throw new AppError('unknown', WINDOW_SCREENSHOT_ERROR)
  }
  if (image.isEmpty()) {
    console.error('[window] capturePage returned an empty image')
    throw new AppError('unknown', WINDOW_SCREENSHOT_ERROR)
  }
  try {
    await writePng(image.toPNG())
  } catch (error) {
    console.error('[window] clipboard write failed:', error)
    throw new AppError('unknown', WINDOW_SCREENSHOT_ERROR)
  }
}
