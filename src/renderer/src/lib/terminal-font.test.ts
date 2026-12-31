import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TERMINAL_FONT_FAMILIES,
  isTerminalFontSize,
  loadTerminalFonts,
  parseTerminalFontFamilies,
  parseTerminalFontSize,
  terminalFontStack,
} from './terminal-font'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('terminal font loading', () => {
  it('requests both bundled text subsets before the terminal measures letters', async () => {
    const load = vi.fn(async (_font: string, _text: string) => [{}])
    vi.stubGlobal('document', { fonts: { load } })

    await loadTerminalFonts(DEFAULT_TERMINAL_FONT_FAMILIES, 15)

    // The browser fetches a subset only for a character in its unicode-range
    // (index.css): latin U+0000-00FF, latin-ext U+0100-02BA (Polish letters).
    const text = load.mock.calls.find(([font]) => font.includes('Recursive Mono Casual'))?.[1]
    expect(text).toMatch(/[A-Za-z]/)
    expect(text).toMatch(/[\u0100-\u02ba]/)
  })
})

describe('terminal font preferences', () => {
  it.each([
    '',
    'null',
    '{}',
    '{"text":"Bad, serif","icons":"Symbols"}',
    '{"text":"Good","icons":""}',
    '{"text":"x; color:red","icons":"Good"}',
  ])('restores defaults for invalid stored preferences: %s', (saved) => {
    expect(parseTerminalFontFamilies(saved)).toEqual(DEFAULT_TERMINAL_FONT_FAMILIES)
  })
  it('restores custom families and builds a quoted stack with bundled/system fallbacks', () => {
    const families = parseTerminalFontFamilies('{"text":"Cascadia Mono","icons":"Custom Symbols"}')
    expect(families).toEqual({ text: 'Cascadia Mono', icons: 'Custom Symbols' })
    expect(terminalFontStack(families)).toBe(
      '"Cascadia Mono", "Custom Symbols", "Symbols Nerd Font Mono", Consolas, "Courier New", monospace',
    )
  })
  it.each([
    [null, null],
    ['15', 15],
    ['16', 16],
    ['16junk', null],
    ['7', null], // below min (8)
    ['8', 8], // exact min
    ['32', 32], // exact max
    ['33', null], // above max (32)
    ['0', null],
    ['-5', null],
    ['15.5', null],
  ])(
    'preserves valid saved sizes and rejects malformed or clamped boundary values: %s',
    (saved, expected) => {
      expect(parseTerminalFontSize(saved)).toBe(expected)
    },
  )
  it('rejects a non-number size in isTerminalFontSize', () => {
    // Boundary integers are pinned through the parseTerminalFontSize table above.
    expect(isTerminalFontSize('16')).toBe(false)
  })
})
