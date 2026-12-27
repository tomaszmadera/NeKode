import type { IBuffer, IBufferCell } from '@xterm/xterm'

// The command line as the user sees it when Enter is pressed
// (bottom-auxiliary-terminal spec Behaviour 20).

/**
 * Suggestions that shells draw after the cursor: dim or italic (PSReadLine),
 * bright black (zsh-autosuggestions, fish) or the grey ramp (older PSReadLine).
 */
function isSuggestion(cell: IBufferCell): boolean {
  if (cell.isDim() !== 0 || cell.isItalic() !== 0) return true
  if (!cell.isFgPalette()) return false
  const color = cell.getFgColor()
  return color === 8 || (color >= 232 && color <= 250)
}

/** Widest gap that shells leave between a prompt at the right edge and the edge. */
const RIGHT_EDGE_GAP = 2

/** Whether xterm left the row's last cell empty because a wide character moved to the next row. */
function endsWithFiller(buffer: IBuffer, row: number): boolean {
  const next = buffer.getLine(row + 1)
  if (!next?.isWrapped || next.getCell(0)?.getWidth() !== 2) return false
  const line = buffer.getLine(row)
  return line?.getCell(line.length - 1)?.getChars() === ''
}

/**
 * Text from the cursor on, without a prompt at the right edge and a suggestion.
 * Only a grey end of the line is a suggestion: Windows PowerShell also draws
 * the parameters of a typed command in grey.
 */
function textAfterCursor(buffer: IBuffer, cursorRow: number): string {
  let text = ''
  const typed: boolean[] = []
  for (let row = cursorRow; row === cursorRow || buffer.getLine(row)?.isWrapped; row++) {
    const line = buffer.getLine(row)
    if (line === undefined) break
    const end = line.length - (endsWithFiller(buffer, row) ? 1 : 0)
    for (let x = row === cursorRow ? buffer.cursorX : 0; x < end; x++) {
      const cell = line.getCell(x)
      if (cell === undefined || cell.getWidth() === 0) continue
      const chars = cell.getChars() || ' '
      const isTyped = chars.trim().length > 0 && !isSuggestion(cell)
      for (let i = 0; i < chars.length; i++) typed.push(isTyped)
      text += chars
    }
  }
  const reachesEdge = text.length - text.trimEnd().length <= RIGHT_EDGE_GAP
  const line = reachesEdge ? text.replace(/ {3,}(?!.* {3}).*$/, '') : text
  return line.slice(0, typed.lastIndexOf(true, line.length - 1) + 1)
}

/**
 * The typed command. Null when nothing was typed, or when the line does not
 * start with the prompt or the prompt is unknown: typed before the shell drew it.
 */
export function readSubmittedLine(buffer: IBuffer, prompt: string): string | null {
  if (prompt.trim().length === 0) return null
  const cursorRow = buffer.baseY + buffer.cursorY
  let first = cursorRow
  while (buffer.getLine(first)?.isWrapped) first--
  let before = ''
  for (let row = first; row < cursorRow; row++) {
    const line = buffer.getLine(row)
    const end = endsWithFiller(buffer, row) ? line && line.length - 1 : undefined
    before += line?.translateToString(false, 0, end) ?? ''
  }
  before += buffer.getLine(cursorRow)?.translateToString(false, 0, buffer.cursorX) ?? ''
  if (!before.startsWith(prompt)) return null
  const command = (before.slice(prompt.length) + textAfterCursor(buffer, cursorRow)).trim()
  return command.length > 0 ? command : null
}
