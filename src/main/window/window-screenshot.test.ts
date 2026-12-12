import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ clipboard: { write: vi.fn() }, ClipboardItem: class {} }))

import { copyWindowScreenshot, WINDOW_SCREENSHOT_ERROR } from './window-screenshot'

function image(empty: boolean) {
  return { isEmpty: () => empty, toPNG: () => Buffer.from([1, 2, 3]) } as never
}

describe('copyWindowScreenshot', () => {
  it('writes the captured page to the clipboard as PNG', async () => {
    const writePng = vi.fn(async (_png: Buffer) => {})
    await copyWindowScreenshot({ capturePage: async () => image(false) }, writePng)
    expect(writePng).toHaveBeenCalledExactlyOnceWith(Buffer.from([1, 2, 3]))
  })

  it('rejects an empty capture with a typed error and writes nothing', async () => {
    const writePng = vi.fn(async (_png: Buffer) => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(
      copyWindowScreenshot({ capturePage: async () => image(true) }, writePng),
    ).rejects.toMatchObject({ code: 'unknown', message: WINDOW_SCREENSHOT_ERROR })
    expect(writePng).not.toHaveBeenCalled()
    error.mockRestore()
  })

  it('maps capture and clipboard failures to the typed error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const writePng = vi.fn(async (_png: Buffer) => {})
    await expect(
      copyWindowScreenshot(
        {
          capturePage: async () => {
            throw new Error('gpu lost')
          },
        },
        writePng,
      ),
    ).rejects.toMatchObject({ code: 'unknown', message: WINDOW_SCREENSHOT_ERROR })
    expect(writePng).not.toHaveBeenCalled()
    await expect(
      copyWindowScreenshot({ capturePage: async () => image(false) }, async () => {
        throw new Error('clipboard busy')
      }),
    ).rejects.toMatchObject({ code: 'unknown', message: WINDOW_SCREENSHOT_ERROR })
    error.mockRestore()
  })
})
