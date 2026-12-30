import { describe, expect, it } from 'vitest'
import { findPathSpans, parseFileUrl, splitPositionSuffix } from './terminal-file-link'

describe('splitPositionSuffix', () => {
  it('reads a line and a line:column of at least 1', () => {
    expect(splitPositionSuffix('E:\\a.md:12')).toEqual({
      path: 'E:\\a.md',
      position: { line: 12, column: 1 },
    })
    expect(splitPositionSuffix('/mnt/e/a.md:12:3')).toEqual({
      path: '/mnt/e/a.md',
      position: { line: 12, column: 3 },
    })
  })

  it('keeps :0 in the text', () => {
    expect(splitPositionSuffix('E:\\a.md:0')).toEqual({ path: 'E:\\a.md:0', position: null })
    expect(splitPositionSuffix('E:\\a.md:12:0')).toEqual({ path: 'E:\\a.md:12:0', position: null })
  })
})

describe('parseFileUrl', () => {
  it('decodes a file URL once and drops the Windows leading slash', () => {
    expect(parseFileUrl('file:///E:/My%20file.md')).toEqual({ kind: 'ok', path: 'E:/My file.md' })
    expect(parseFileUrl('file:///E:/a%2520b.md')).toEqual({ kind: 'ok', path: 'E:/a%20b.md' })
  })

  it('ignores the host', () => {
    expect(parseFileUrl('file://ignored/mnt/e/a.md')).toEqual({ kind: 'ok', path: '/mnt/e/a.md' })
  })

  it('rejects a malformed percent sequence', () => {
    expect(parseFileUrl('file:///E:/a%2.md')).toEqual({ kind: 'malformed' })
    expect(parseFileUrl('file:///E:/a%ZZ.md')).toEqual({ kind: 'malformed' })
  })

  it('rejects a non-file URL', () => {
    expect(parseFileUrl('https://example.com/a.md')).toEqual({ kind: 'not-file' })
  })
})

describe('findPathSpans', () => {
  it('excludes a matching quote pair and stops at an unmatched quote', () => {
    const quoted = findPathSpans('see "E:\\My file.md" now')
    expect(quoted).toEqual([{ start: 5, scanEnd: 18 }])
    expect('see "E:\\My file.md" now'.slice(quoted[0].start, quoted[0].scanEnd)).toBe(
      'E:\\My file.md',
    )

    const unmatched = findPathSpans('E:\\a.md"rest')
    expect(unmatched[0]?.scanEnd).toBe('E:\\a.md'.length)
  })

  it('does not treat a backtick as a quote', () => {
    const spans = findPathSpans('`E:\\a.md`')
    expect(spans[0]?.start).toBe(1)
    expect('`E:\\a.md`'.slice(spans[0].start, spans[0].scanEnd)).toContain('E:\\a.md')
  })

  it('finds a drive, a single slash, a UNC path and a file URL', () => {
    expect(findPathSpans('E:/a.md').map((span) => span.start)).toEqual([0])
    expect(findPathSpans('/mnt/e/a.md').map((span) => span.start)).toEqual([0])
    expect(findPathSpans('\\\\wsl$\\Ubuntu\\home\\a.md').map((span) => span.start)).toEqual([0])
    expect(findPathSpans('//wsl.localhost/Ubuntu/home/a.md').map((span) => span.start)).toEqual([0])
    expect(findPathSpans('file:///E:/a.md').map((span) => span.start)).toEqual([0])
  })
})
