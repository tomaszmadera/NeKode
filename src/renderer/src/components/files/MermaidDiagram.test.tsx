import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { MermaidDiagram } from './MermaidDiagram'

// The library is mocked here on purpose: jsdom cannot lay out SVG, so a real
// render would fail for reasons this component does not own. The drawing
// itself is verified in the application (spec Required tests).
const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }))

vi.mock('mermaid', () => ({ default: mermaid }))

// The pan-zoom helper is mocked for the same reason: jsdom has no layout, and
// what this component owns is the wiring (which gesture calls which method),
// not the library's own transform math. The interaction options are asserted
// key by key against a literal so loosening them fails a named test.
const panzoom = vi.hoisted(() => {
  const instance = {
    zoomWithWheel: vi.fn(),
    zoom: vi.fn(),
    pan: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    reset: vi.fn(),
    setOptions: vi.fn(),
    destroy: vi.fn(),
    resetStyle: vi.fn(),
  }
  return { Panzoom: vi.fn(() => instance), instance }
})

vi.mock('@panzoom/panzoom', () => ({ default: panzoom.Panzoom }))

function diagram(source: string): React.JSX.Element {
  return (
    <MermaidDiagram source={source}>
      <pre>
        <code className="language-mermaid">{source}</code>
      </pre>
    </MermaidDiagram>
  )
}

/** Renders one diagram through to its ready state and the helper attached. */
async function renderReady(source: string) {
  mermaid.render.mockResolvedValue({ svg: '<svg data-diagram="ok"></svg>' })
  const result = render(diagram(source))
  const ready = await screen.findByTestId(TEST_ID.fileMarkdownDiagram)
  // The single-instance call count keeps a call that never reached the mock
  // from passing silently (spec Required tests).
  await waitFor(() => {
    expect(panzoom.Panzoom).toHaveBeenCalledTimes(1)
  })
  return { ...result, ready }
}

describe('MermaidDiagram', () => {
  afterEach(() => {
    cleanup()
    mermaid.initialize.mockReset()
    mermaid.render.mockReset()
    panzoom.Panzoom.mockClear()
    panzoom.instance.zoomWithWheel.mockReset()
    panzoom.instance.zoom.mockReset()
    panzoom.instance.pan.mockReset()
    panzoom.instance.zoomIn.mockReset()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    panzoom.instance.zoomOut.mockReset()
    panzoom.instance.reset.mockReset()
    panzoom.instance.setOptions.mockReset()
    panzoom.instance.destroy.mockReset()
    panzoom.instance.resetStyle.mockReset()
  })

  it('inserts the rendered svg, in the id it asked for, and drops the code block', async () => {
    mermaid.render.mockImplementation((id: string) =>
      Promise.resolve({ svg: `<svg id="${String(id)}" data-diagram="ok"></svg>` }),
    )

    const { container } = render(diagram('flowchart LR\n  A --> B'))

    await waitFor(() => {
      expect(screen.getByTestId(TEST_ID.fileMarkdownDiagram)).toBeTruthy()
    })
    const svg = container.querySelector('svg')
    expect(svg?.getAttribute('data-diagram')).toBe('ok')
    expect(svg?.getAttribute('id')?.startsWith('nekode-mermaid-diagram-')).toBe(true)
    expect(screen.queryByText(/flowchart LR/)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.fileMarkdownDiagramError)).toBeNull()
    expect(mermaid.render).toHaveBeenCalledWith(svg?.getAttribute('id'), 'flowchart LR\n  A --> B')
  })

  it('mounts two diagrams at once, each in its own id', async () => {
    mermaid.render.mockImplementation((id: string) =>
      Promise.resolve({ svg: `<svg id="${String(id)}"></svg>` }),
    )

    render(
      <>
        <MermaidDiagram source="flowchart LR">first</MermaidDiagram>
        <MermaidDiagram source="sequenceDiagram">second</MermaidDiagram>
      </>,
    )

    await waitFor(() => {
      expect(screen.getAllByTestId(TEST_ID.fileMarkdownDiagram).length).toBe(2)
    })
    const ids = screen
      .getAllByTestId(TEST_ID.fileMarkdownDiagram)
      .map((container) => container.querySelector('svg')?.getAttribute('id') ?? '')
    expect(new Set(ids).size).toBe(2)
    expect(ids.every((id) => id.startsWith('nekode-mermaid-diagram-'))).toBe(true)
  })

  it('never loosens the security configuration', async () => {
    mermaid.render.mockResolvedValue({ svg: '<svg></svg>' })

    render(diagram('flowchart LR'))

    await waitFor(() => {
      expect(mermaid.initialize).toHaveBeenCalledTimes(1)
    })
    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: 'base',
        darkMode: true,
      }),
    )
  })

  it('keeps the code block and names the failure when the render rejects', async () => {
    mermaid.render.mockRejectedValue(new Error('Parse error on line 2\nmore detail'))

    render(diagram('flowchart LR\n  A -->'))

    const error = await screen.findByTestId(TEST_ID.fileMarkdownDiagramError)
    expect(error.textContent).toContain('Parse error on line 2')
    expect(error.textContent).not.toContain('more detail')
    expect(screen.queryByTestId(TEST_ID.fileMarkdownDiagram)).toBeNull()
    const source = document.querySelector('pre code')
    expect(source?.textContent).toContain('A -->')
  })

  it('creates the pan-zoom helper on its own svg with the interaction options pinned', async () => {
    const { container, ready } = await renderReady('flowchart LR')

    expect(ready.querySelector('svg')).toBeTruthy()
    expect(panzoom.Panzoom).toHaveBeenCalledWith(container.querySelector('svg'), {
      startScale: 1,
      minScale: 1,
      maxScale: 10,
      cursor: 'move',
    })
  })

  it('zooms on Ctrl+wheel and consumes the gesture', async () => {
    const { ready } = await renderReady('flowchart LR')

    const wheel = new WheelEvent('wheel', { ctrlKey: true, cancelable: true, bubbles: true })
    fireEvent(ready, wheel)

    expect(panzoom.instance.zoomWithWheel).toHaveBeenCalledWith(wheel)
    expect(wheel.defaultPrevented).toBe(true)
  })

  it('keeps the preview scrolling on a plain wheel', async () => {
    const { ready } = await renderReady('flowchart LR')

    const wheel = new WheelEvent('wheel', { cancelable: true, bubbles: true })
    fireEvent(ready, wheel)

    expect(panzoom.instance.zoomWithWheel).not.toHaveBeenCalled()
    expect(wheel.defaultPrevented).toBe(false)
  })

  it('restores the fit view on a double click', async () => {
    const { ready } = await renderReady('flowchart LR')

    const svg = ready.querySelector('svg')
    expect(svg).not.toBeNull()
    // fireEvent has no dblclick helper (same as auxclick); the component binds
    // a native listener, so a dispatched MouseEvent reaches it.
    fireEvent(svg as SVGElement, new MouseEvent('dblclick', { bubbles: true, cancelable: true }))

    expect(panzoom.instance.reset).toHaveBeenCalledTimes(1)
  })

  it('destroys the helper when the diagram goes away', async () => {
    const { unmount } = await renderReady('flowchart LR')

    unmount()

    expect(panzoom.instance.destroy).toHaveBeenCalledTimes(1)
    expect(panzoom.instance.resetStyle).toHaveBeenCalledTimes(1)
  })

  it('keeps the diagram in its fit view with no control bar when the helper fails', async () => {
    panzoom.Panzoom.mockImplementationOnce(() => {
      throw new Error('helper unavailable')
    })
    mermaid.render.mockResolvedValue({ svg: '<svg data-diagram="ok"></svg>' })

    render(diagram('flowchart LR'))

    const ready = await screen.findByTestId(TEST_ID.fileMarkdownDiagram)
    await waitFor(() => {
      expect(panzoom.Panzoom).toHaveBeenCalledTimes(1)
    })

    // The failure is the helper's own: the diagram stays drawn and readable,
    // and it gains no dead controls (spec Errors).
    expect(ready.querySelector('svg')).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.fileMarkdownDiagramControls)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.fileMarkdownDiagramError)).toBeNull()
  })

  it('zooms in and out from the control bar through the helper', async () => {
    const { ready } = await renderReady('flowchart LR')
    const svg = ready.querySelector('svg')

    fireEvent.click(screen.getByTestId(TEST_ID.fileMarkdownDiagramZoomIn))
    expect(panzoom.instance.zoomIn).toHaveBeenCalledWith({ animate: false })

    // Zoom out is inactive at the fit view, so the helper has to report a
    // magnification before it can be pressed.
    act(() => {
      svg?.dispatchEvent(new CustomEvent('panzoomchange', { detail: { scale: 1.3498 } }))
    })
    fireEvent.click(screen.getByTestId(TEST_ID.fileMarkdownDiagramZoomOut))

    expect(panzoom.instance.zoomOut).toHaveBeenCalledWith({ animate: false })
  })

  it('inactivates zoom out at the fit view and reports the magnification', async () => {
    const { ready } = await renderReady('flowchart LR')
    const svg = ready.querySelector('svg')
    const zoomOut = screen.getByTestId(TEST_ID.fileMarkdownDiagramZoomOut) as HTMLButtonElement

    // The fit view is the smallest scale (spec Behaviour 13).
    expect(zoomOut.disabled).toBe(true)
    expect(screen.getByTestId(TEST_ID.fileMarkdownDiagramZoomLevel).textContent).toBe('100%')

    act(() => {
      svg?.dispatchEvent(new CustomEvent('panzoomchange', { detail: { scale: 1.5 } }))
    })

    expect(screen.getByTestId(TEST_ID.fileMarkdownDiagramZoomLevel).textContent).toBe('150%')
    expect(zoomOut.disabled).toBe(false)
  })

  it('restores the fit view from the control bar', async () => {
    await renderReady('flowchart LR')

    fireEvent.click(screen.getByTestId(TEST_ID.fileMarkdownDiagramFit))

    expect(panzoom.instance.reset).toHaveBeenCalledTimes(1)
  })

  it('switches the diagram between panning and text selection', async () => {
    const { ready } = await renderReady('flowchart LR')
    const canvas = ready.firstElementChild as HTMLElement
    const svg = ready.querySelector('svg')
    const toggle = screen.getByTestId(TEST_ID.fileMarkdownDiagramMode)

    // Panning is the mode a diagram starts in, applied when the helper binds.
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(svg?.style.userSelect).toBe('none')
    expect(panzoom.instance.setOptions).toHaveBeenCalledTimes(1)

    fireEvent.click(toggle)

    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(panzoom.instance.setOptions).toHaveBeenLastCalledWith({
      disablePan: true,
      cursor: 'text',
      handleStartEvent: expect.any(Function),
    })
    expect(canvas.style.userSelect).toBe('text')
    expect(svg?.style.userSelect).toBe('text')

    fireEvent.click(toggle)

    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(panzoom.instance.setOptions).toHaveBeenLastCalledWith({
      disablePan: false,
      cursor: 'move',
      handleStartEvent: expect.any(Function),
    })
    expect(canvas.style.userSelect).toBe('none')
    expect(svg?.style.userSelect).toBe('none')
  })

  it('leaves the double click to the text selection while that mode is on', async () => {
    const { ready } = await renderReady('flowchart LR')
    const svg = ready.querySelector('svg') as SVGElement

    fireEvent.click(screen.getByTestId(TEST_ID.fileMarkdownDiagramMode))
    fireEvent(svg, new MouseEvent('dblclick', { bubbles: true, cancelable: true }))

    expect(panzoom.instance.reset).not.toHaveBeenCalled()
  })

  describe('start view (spec Behaviour 15)', () => {
    // A drawing 1000 units wide with 16 px labels; jsdom has no layout, so its
    // shown size is given.
    const SVG =
      '<svg viewBox="0 0 1000 400"><text style="font-size: 16px">Title</text>' +
      '<foreignObject><div style="font-size: 16px"><p>Label</p></div></foreignObject></svg>'

    function showAt(width: () => number): void {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
        () => ({ width: width(), height: width() * 0.4 }) as DOMRect,
      )
      Object.defineProperty(SVGElement.prototype, 'viewBox', {
        configurable: true,
        get: () => ({ baseVal: { width: 1000 } }),
      })
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
        () => width() * 0.4 + 24,
      )
      mermaid.render.mockResolvedValue({ svg: SVG })
    }

    afterEach(() => {
      Reflect.deleteProperty(SVGElement.prototype, 'viewBox')
    })

    async function renderShown() {
      render(diagram('flowchart LR'))
      await screen.findByTestId(TEST_ID.fileMarkdownDiagramControls)
      // The start view follows the helper's own start timer.
      await act(() => new Promise((resolve) => setTimeout(resolve)))
      const canvas = screen.getByTestId(TEST_ID.fileMarkdownDiagram).firstElementChild
      return canvas as HTMLElement
    }

    it('magnifies text under 10 px to 12 px from the left edge, in a taller frame', async () => {
      // 16 px labels at 500 of 1000 units are 8 px, so the scale is 1.5.
      showAt(() => 500)
      const canvas = await renderShown()
      expect(panzoom.instance.zoom).toHaveBeenCalledWith(1.5, { animate: false })
      const [x, y, options] = panzoom.instance.pan.mock.calls[0] ?? []
      // scale(1.5) around the middle after this pan keeps the left and top edge.
      expect(250 + 1.5 * (0 - 250 + x)).toBeCloseTo(0)
      expect(100 + 1.5 * (0 - 100 + y)).toBeCloseTo(0)
      expect(options).toEqual({ animate: false, force: true })
      expect(canvas.style.height).toBe('324px')
    })

    it('stops at the ten-times ceiling', async () => {
      showAt(() => 50)
      await renderShown()
      expect(panzoom.instance.zoom).toHaveBeenCalledWith(10, { animate: false })
    })

    it('keeps the fit view when the text is at least 10 px', async () => {
      showAt(() => 625)
      const canvas = await renderShown()
      expect(panzoom.instance.zoom).not.toHaveBeenCalled()
      expect(canvas.style.height).toBe('')
    })

    it('waits for the size of a diagram in a hidden tab', async () => {
      let width = 0
      let resize: () => void = () => undefined
      const disconnect = vi.fn()
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resize = callback
          }
          observe(): void {}
          disconnect = disconnect
        },
      )
      showAt(() => width)
      await renderShown()
      resize()
      expect(panzoom.instance.zoom).not.toHaveBeenCalled()
      width = 500
      resize()
      expect(panzoom.instance.zoom).toHaveBeenCalledTimes(1)
      expect(disconnect).toHaveBeenCalled()
    })
  })
})
