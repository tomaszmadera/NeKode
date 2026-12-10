import type { IBuffer } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { MockBuffer } from '../test/xterm-mock'
import { bufferText } from './terminal-copy-all'

function buffer(rows: string[], wrapped: number[] = []): IBuffer {
  const mock = new MockBuffer()
  mock.rows = rows
  for (const row of wrapped) mock.wrappedRows.add(row)
  return mock as unknown as IBuffer
}

describe('bufferText (NEKODE-230 Copy all output)', () => {
  it('copies every row, scrollback included, trimming trailing spaces', () => {
    expect(bufferText(buffer(['first   ', '  second  ', 'third']))).toEqual({
      text: 'first\n  second\nthird',
      lineCount: 3,
    })
  })

  it('joins soft-wrapped rows into one line and keeps spaces at the wrap boundary', () => {
    expect(bufferText(buffer(['abc def ', 'ghi    ', 'next'], [1]))).toEqual({
      text: 'abc def ghi\nnext',
      lineCount: 2,
    })
  })

  it('keeps blank lines between output and drops blank rows below the last output', () => {
    expect(bufferText(buffer(['one', '', 'two', '   ', '', '']))).toEqual({
      text: 'one\n\ntwo',
      lineCount: 3,
    })
  })

  it('reports zero lines for an empty buffer', () => {
    expect(bufferText(buffer(['', '  ']))).toEqual({ text: '', lineCount: 0 })
  })
})
