import type { IBuffer } from '@xterm/xterm'

/** Settings > General > Terminal switch: copy the shell history even in full-screen programs. */
export const TERMINAL_COPY_ALL_NORMAL_BUFFER_STORAGE_KEY =
  'nekode.terminal-copy-all-normal-buffer.v1'

export interface BufferText {
  text: string
  /** Logical lines copied: rows joined across soft wraps, trailing blank lines dropped. */
  lineCount: number
}

/**
 * Whole-buffer text for "Copy all output" (NEKODE-230): scrollback plus screen.
 * Rows that xterm wrapped at the terminal width join back into one line, so the
 * width-padding at a wrap boundary is kept (it is real text) and only each
 * logical line's trailing whitespace is trimmed. Blank lines below the last
 * output (the unused part of the screen) are dropped.
 */
export function bufferText(buffer: IBuffer): BufferText {
  const lines: string[] = []
  for (let index = 0; index < buffer.length; index += 1) {
    const line = buffer.getLine(index)
    if (line === undefined) continue
    const text = line.translateToString(false)
    if (line.isWrapped && lines.length > 0) {
      lines[lines.length - 1] += text
    } else {
      lines.push(text)
    }
  }
  const trimmed = lines.map((line) => line.trimEnd())
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === '') {
    trimmed.pop()
  }
  return { text: trimmed.join('\n'), lineCount: trimmed.length }
}
