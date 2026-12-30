import { isHtmlFile } from '@shared/html-file'
import type { AppApi } from '@shared/ipc-contract'
import {
  type ClassifiedLine,
  type ClassifiedLink,
  findPathSpans,
  parseFileUrl,
  type TerminalOscSpan,
} from '@shared/terminal-file-link'
import type { IBuffer, IBufferCell, IBufferRange, ILink, Terminal } from '@xterm/xterm'
import { errorMessage } from '../../lib/app-error-message'

const CACHE_LIMIT = 128
const CACHE_MS = 3000
const OPEN_ERROR = 'Failed to open the file in a new window.'

function confirmLink(text: string): boolean {
  return window.confirm(
    `Do you want to navigate to ${text}?\n\nWARNING: This link could potentially be dangerous`,
  )
}

interface CellRange {
  start: number
  end: number
  x: number
  endX: number
  y: number
  oscId: number
}

interface TextSpan {
  start: number
  end: number
}

interface XtermOscAttrs {
  urlId: number
  clone(): XtermOscAttrs
  isEmpty(): boolean
}

interface XtermOscInternals {
  _oscLinkService?: { getLinkData(id: number): { uri: string } | undefined }
  _inputHandler?: {
    setHyperlink(data: string): boolean
    getAttrData(): { extended: XtermOscAttrs }
  }
}

function oscInternals(terminal: Terminal): XtermOscInternals | undefined {
  return (terminal as unknown as { _core?: XtermOscInternals })._core
}

// xterm 5.5 exposes cells but has no public OSC link metadata API.
function cellOscId(cell: IBufferCell | undefined): number {
  const attrs = cell as
    | (IBufferCell & { hasExtendedAttrs?(): number; extended?: { urlId: number } })
    | undefined
  return attrs?.hasExtendedAttrs?.() ? (attrs.extended?.urlId ?? 0) : 0
}

function oscUri(terminal: Terminal, id: number): string | undefined {
  return oscInternals(terminal)?._oscLinkService?.getLinkData(id)?.uri
}

/** Preserve the provider's metadata and let it own file-link decoration. */
function hideNativeFileUnderline(attributes: XtermOscAttrs): void {
  const fileId = attributes.urlId
  const clone = attributes.clone.bind(attributes)
  // The attribute class renders its private URL id regardless of link
  // validation. Keep its rendering id zero and expose ours to the cell API.
  attributes.urlId = 0
  Object.defineProperties(attributes, {
    urlId: {
      configurable: true,
      get: () => fileId,
      set: (id: number) => {
        // xterm clones the attributes before replacing or closing a link.
        Reflect.deleteProperty(attributes, 'urlId')
        Reflect.deleteProperty(attributes, 'clone')
        Reflect.deleteProperty(attributes, 'isEmpty')
        attributes.urlId = id
      },
    },
    clone: {
      configurable: true,
      value: () => {
        const copy = clone()
        copy.urlId = fileId
        hideNativeFileUnderline(copy)
        return copy
      },
    },
    isEmpty: { configurable: true, value: () => false },
  })
}

function registerFileOscAttributes(terminal: Terminal): { dispose(): void } | undefined {
  const handler = oscInternals(terminal)?._inputHandler
  if (handler === undefined) return undefined
  return terminal.parser.registerOscHandler(8, (data) => {
    const separator = data.indexOf(';')
    if (separator === -1 || !/^file:/i.test(data.slice(separator + 1))) return false
    if (!handler.setHyperlink(data)) return false
    hideNativeFileUnderline(handler.getAttrData().extended)
    return true
  })
}

function logicalLine(
  buffer: IBuffer,
  cols: number,
  row: number,
): {
  text: string
  cells: CellRange[]
} {
  let first = row - 1
  while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1
  let text = ''
  const cells: CellRange[] = []
  const scratch = buffer.getNullCell()
  for (let index = first; index < buffer.length; index += 1) {
    const line = buffer.getLine(index)
    if (line === undefined || (index !== first && !line.isWrapped)) break
    const next = index + 1 < buffer.length ? buffer.getLine(index + 1) : undefined
    const wraps = next?.isWrapped === true
    // A wide cell moved to the following row can leave one empty cell behind.
    const wrapPadding =
      wraps &&
      next.getCell(0, scratch)?.getWidth() === 2 &&
      line.getCell(cols - 1, scratch)?.getChars() === ''
    let limit = Math.min(line.length, cols - (wrapPadding ? 1 : 0))
    while (!wraps && limit > 0) {
      const last = line.getCell(limit - 1, scratch)
      if (last?.getChars() || last?.getWidth() === 0) break
      limit -= 1
    }
    for (let x = 0; x < limit; x += 1) {
      const cell = line.getCell(x, scratch)
      const width = cell?.getWidth() ?? 1
      if (width === 0) continue
      const chars = cell?.getChars() || ' '
      cells.push({
        start: text.length,
        end: text.length + chars.length,
        x: x + 1,
        endX: x + width,
        y: index + 1,
        oscId: cellOscId(cell),
      })
      text += chars
    }
  }
  return { text, cells }
}

function linkRange(cells: CellRange[], link: TextSpan): IBufferRange | undefined {
  const start = cells.find((cell) => cell.end > link.start)
  const end = cells.find((cell) => cell.end >= link.end)
  if (start === undefined || end === undefined) return undefined
  return {
    start: { x: start.x, y: start.y },
    end: { x: end.endX, y: end.y },
  }
}

function oscSpans(cells: CellRange[]): (TextSpan & { id: number })[] {
  const spans: (TextSpan & { id: number })[] = []
  for (const cell of cells) {
    if (cell.oscId === 0) continue
    const previous = spans.at(-1)
    if (previous?.id === cell.oscId && previous.end === cell.start) previous.end = cell.end
    else spans.push({ id: cell.oscId, start: cell.start, end: cell.end })
  }
  return spans
}

export function confirmOscLink(url: string): void {
  if (!/^(?:https?|file):/i.test(url) || !confirmLink(url)) return
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function registerTerminalFileLinks(
  terminal: Terminal,
  projectId: string,
  files: () => AppApi['files'],
  onError: (message: string) => void,
  openHtmlInWindow: () => boolean = () => false,
): { dispose(): void } {
  let disposed = false
  let latestRequest = 0
  const cache = new Map<string, { expires: number; result: Promise<ClassifiedLine> }>()

  function classify(text: string, osc?: TerminalOscSpan[]): Promise<ClassifiedLine> {
    const key = JSON.stringify([text, osc])
    const now = Date.now()
    const cached = cache.get(key)
    if (cached !== undefined && cached.expires > now) return cached.result
    const result = files().classifyTerminalLine(projectId, text, osc)
    cache.delete(key)
    cache.set(key, { expires: now + CACHE_MS, result })
    if (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next()
      if (!oldest.done) cache.delete(oldest.value)
    }
    return result
  }

  async function open(link: ClassifiedLink): Promise<void> {
    if (disposed) return
    try {
      if (link.disposition === 'inside' && link.relativePath !== null) {
        if (isHtmlFile(link.relativePath) && !openHtmlInWindow()) {
          await files().openHtml(projectId, link.relativePath)
        } else {
          await files().openInWindow(projectId, link.relativePath, link.position ?? undefined)
        }
      } else if (confirmLink(link.text)) {
        await files().openHostPath(projectId, link.canonicalPath)
      }
    } catch (error) {
      if (!disposed) onError(errorMessage(error, OPEN_ERROR))
    }
  }

  // The built-in OSC 8 provider handles web links.
  const fileOscAttributes = registerFileOscAttributes(terminal)
  const provider = terminal.registerLinkProvider({
    provideLinks(row, callback) {
      const request = ++latestRequest
      const buffer = terminal.buffer.active
      const cols = terminal.cols
      const { text, cells } = logicalLine(buffer, cols, row)
      const osc = oscSpans(cells)
      const fallbackLinks: ILink[] = []
      const ranges = osc.map(({ start, end, id }): TerminalOscSpan => {
        const span = { start, end }
        const url = oscUri(terminal, id)
        if (url === undefined || !/^file:/i.test(url)) return span
        if (parseFileUrl(url).kind === 'malformed') {
          const range = linkRange(cells, span)
          if (range !== undefined && range.start.y <= row && row <= range.end.y) {
            fallbackLinks.push({
              text: text.slice(start, end),
              range,
              activate: () => confirmOscLink(url),
            })
          }
          return span
        }
        return { ...span, url }
      })
      let offset = 0
      const hasLinkCandidate = ranges.some(({ start, end, url }) => {
        const plain = text.slice(offset, start)
        offset = end
        return url !== undefined || findPathSpans(plain).length !== 0
      })
      if (!hasLinkCandidate && findPathSpans(text.slice(offset)).length === 0) {
        callback(fallbackLinks.length === 0 ? undefined : fallbackLinks)
        return
      }
      void classify(text, ranges.length === 0 ? undefined : ranges).then(
        ({ links: matches }) => {
          if (disposed || request !== latestRequest) return
          if (terminal.cols !== cols || terminal.buffer.active !== buffer) {
            callback(undefined)
            return
          }
          const current = logicalLine(buffer, cols, row)
          if (
            current.text !== text ||
            current.cells.length !== cells.length ||
            current.cells.some((cell, index) => {
              const previous = cells[index]
              return cell.oscId !== previous.oscId || cell.x !== previous.x || cell.y !== previous.y
            })
          ) {
            callback(undefined)
            return
          }
          const links = fallbackLinks
          for (const link of matches) {
            const range = linkRange(cells, link)
            if (range === undefined || row < range.start.y || row > range.end.y) continue
            links.push({ text: link.text, range, activate: () => void open(link) })
          }
          callback(links)
        },
        () => {
          if (!disposed && request === latestRequest) callback(undefined)
        },
      )
    },
  })

  return {
    dispose() {
      disposed = true
      cache.clear()
      provider.dispose()
      fileOscAttributes?.dispose()
    },
  }
}
