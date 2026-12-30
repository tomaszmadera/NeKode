import { vi } from 'vitest'

// Module-boundary mock for the Monaco bootstrap (jsdom cannot host a real
// editor). Tests assert NeKode's own wiring — createModel/create options,
// the context-menu commands (hasSelection/copy/selectAll) — not Monaco
// internals. Import this module in tests to inspect the instances the code
// under test constructed.

/** Standalone selection; mirrors the used fields of monaco.Selection. */
export class MockSelection {
  constructor(
    readonly startLineNumber: number,
    readonly startColumn: number,
    readonly endLineNumber: number,
    readonly endColumn: number,
  ) {}

  isEmpty(): boolean {
    return this.startLineNumber === this.endLineNumber && this.startColumn === this.endColumn
  }
}

export class MockModel {
  value: string
  disposed = false

  constructor(value: string) {
    this.value = value
  }

  getValue(): string {
    return this.value
  }

  getLineCount(): number {
    return this.value.split(/\r\n|\n|\r/).length
  }

  getLineMaxColumn(line: number): number {
    return (this.value.split(/\r\n|\n|\r/)[line - 1] ?? '').length + 1
  }

  setValue(value: string): void {
    this.value = value
  }

  getValueInRange(range: MockSelection): string {
    const lines = this.value.split('\n')
    if (range.startLineNumber === range.endLineNumber) {
      const line = lines[range.startLineNumber - 1] ?? ''
      return line.slice(range.startColumn - 1, range.endColumn - 1)
    }
    const first = (lines[range.startLineNumber - 1] ?? '').slice(range.startColumn - 1)
    const middle = lines.slice(range.startLineNumber, range.endLineNumber - 1)
    const last = (lines[range.endLineNumber - 1] ?? '').slice(0, range.endColumn - 1)
    return [first, ...middle, last].join('\n')
  }

  getFullModelRange(): MockSelection {
    const lines = this.value.split('\n')
    const lastColumn = (lines[lines.length - 1] ?? '').length + 1
    return new MockSelection(1, 1, lines.length, lastColumn)
  }

  dispose(): void {
    this.disposed = true
  }
}

/** A decoration as the code under test passes it. */
export interface MockDecoration {
  range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }
  options: Record<string, unknown>
}

/** Height of one row of the mocked editor. */
export const ROW_HEIGHT = 20

export class MockEditor {
  options: unknown
  model: MockModel | null
  /** The selection the test put into the editor (null = collapsed cursor). */
  selection: MockSelection | null = null
  disposed = false

  readonly host: HTMLElement | null

  constructor(model: MockModel | null, options?: unknown, host: HTMLElement | null = null) {
    this.model = model
    this.options = options
    this.host = host
  }

  getModel(): MockModel | null {
    return this.model
  }

  getSelection(): MockSelection | null {
    return this.selection
  }

  setSelection(selection: MockSelection): void {
    this.selection = selection
  }

  /** Scroll offset standing in for Monaco's view state. */
  scrollTop = 0
  restoredViewStates: unknown[] = []

  saveViewState(): { scrollTop: number } {
    return { scrollTop: this.scrollTop }
  }

  restoreViewState(state: { scrollTop: number }): void {
    this.restoredViewStates.push(state)
    this.scrollTop = state.scrollTop
  }

  /** Decorations of the last `set`, with the text they were set on. */
  decorations: MockDecoration[] = []
  decoratedText: string | null = null
  createDecorationsCollection(): { set: (decorations: MockDecoration[]) => void } {
    return {
      set: (decorations) => {
        this.decorations = decorations
        this.decoratedText = this.model?.value ?? null
      },
    }
  }

  /** Every option change after the creation, merged. */
  updatedOptions: Record<string, unknown> = {}
  updateOptions(options: Record<string, unknown>): void {
    Object.assign(this.updatedOptions, options)
    if (options.wordWrap === 'on') this.lineHeights = this.wrappedLineHeights
    if (options.wordWrap === 'off') this.lineHeights = {}
  }

  /** Heights that differ from ROW_HEIGHT, by line, now and while wrapped. */
  lineHeights: Record<number, number> = {}
  wrappedLineHeights: Record<number, number> = {}
  getTopForLineNumber(line: number): number {
    let top = 0
    for (let above = 1; above < line; above += 1) top += this.lineHeights[above] ?? ROW_HEIGHT
    return top
  }
  getBottomForLineNumber(line: number): number {
    return this.getTopForLineNumber(line + 1)
  }
  getVisibleRanges(): { startLineNumber: number }[] {
    let line = 1
    while (this.getBottomForLineNumber(line) <= this.scrollTop) line += 1
    return [{ startLineNumber: line }]
  }
  getScrollTop(): number {
    return this.scrollTop
  }
  setScrollTop(top: number): void {
    this.scrollTop = top
  }
  getLayoutInfo(): { height: number; contentLeft: number } {
    return { height: 400, contentLeft: 64 }
  }
  onDidLayoutChange(): { dispose: () => void } {
    return { dispose: () => undefined }
  }
  layout(): void {}

  position: { lineNumber: number; column: number } | null = null
  revealedLine: number | null = null
  focused = false
  setPosition(position: { lineNumber: number; column: number }): void {
    this.position = position
  }
  revealLineInCenter(line: number): void {
    this.revealedLine = line
  }
  revealPositionInCenter(position: { lineNumber: number; column: number }): void {
    this.revealedLine = position.lineNumber
  }
  focus(): void {
    this.focused = true
  }

  hiddenLines: [first: number, last: number][] = []
  setHiddenAreas(ranges: { startLineNumber: number; endLineNumber: number }[]): void {
    this.hiddenLines = ranges.map((range) => [range.startLineNumber, range.endLineNumber])
  }

  /** Overlay widgets stand in the host in their order, as in the editor. */
  addOverlayWidget(widget: { getDomNode: () => HTMLElement }): void {
    this.host?.append(widget.getDomNode())
  }
  removeOverlayWidget(widget: { getDomNode: () => HTMLElement }): void {
    widget.getDomNode().remove()
  }
  /** Lines that have a free row below them, by zone id. */
  zones = new Map<string, number>()
  private nextZone = 0
  changeViewZones(
    change: (zones: {
      addZone: (zone: { afterLineNumber: number; onDomNodeTop?: (top: number) => void }) => string
      removeZone: (id: string) => void
    }) => void,
  ): void {
    change({
      addZone: (zone) => {
        this.nextZone += 1
        const id = String(this.nextZone)
        this.zones.set(id, zone.afterLineNumber)
        zone.onDomNodeTop?.(this.getBottomForLineNumber(zone.afterLineNumber))
        return id
      },
      removeZone: (id) => this.zones.delete(id),
    })
  }

  private mouseDown: ((event: unknown) => void) | null = null
  onMouseDown(listener: (event: unknown) => void): void {
    this.mouseDown = listener
  }
  /** A left click in the gutter; 4 is Monaco's line decorations target. */
  clickGutter(lineNumber: number, element: Element | null = null): void {
    this.mouseDown?.({
      event: { leftButton: true },
      target: { type: 4, position: { lineNumber, column: 1 }, element },
    })
  }

  dispose(): void {
    this.disposed = true
  }
}

export interface MockMonacoInstance {
  editor: {
    createModel: (value: string, language?: string) => MockModel
    create: (host: HTMLElement, options: unknown) => MockEditor
  }
}

export const mockModels: MockModel[] = []
export const mockEditors: MockEditor[] = []
export const mockOptions: unknown[] = []

export const monaco: MockMonacoInstance = {
  editor: {
    createModel: vi.fn((value: string, _language?: string) => {
      const model = new MockModel(value)
      mockModels.push(model)
      return model
    }),
    create: vi.fn((host: HTMLElement, options: unknown) => {
      const opts = options as { model?: MockModel | null; value?: string } | undefined
      let model: MockModel | null = null
      if (opts?.model !== undefined) {
        model = opts.model
      } else if (typeof opts?.value === 'string') {
        model = monaco.editor.createModel(opts.value)
      }
      const editor = new MockEditor(model, options, host)
      mockEditors.push(editor)
      mockOptions.push(options)
      return editor
    }),
  },
}

/** Reset captured instances between tests (call in beforeEach). */
export function resetMockMonaco(): void {
  mockModels.length = 0
  mockEditors.length = 0
  mockOptions.length = 0
}
