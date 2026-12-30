import { describe, expect, it } from 'vitest'
import { OSC7_MAX_PATH_LENGTH, parseOsc7Cwd } from './osc7-cwd'

// Spec ssh-session-cwd Invariant 5 and AC4.
describe('parseOsc7Cwd', () => {
  it('accepts a plain absolute path and ignores the host', () => {
    expect(parseOsc7Cwd('file://laptop/home/tomek/Workspace')).toBe('/home/tomek/Workspace')
    expect(parseOsc7Cwd('file:///srv')).toBe('/srv')
  })

  it('accepts Windows drive paths in RFC 8089 and hostless forms', () => {
    expect(parseOsc7Cwd('file://DESKTOPV3/C:/Users/tomek/My%20Project')).toBe(
      '/C:/Users/tomek/My Project',
    )
    expect(parseOsc7Cwd('file:///E:/projects/nekode')).toBe('/E:/projects/nekode')
    expect(parseOsc7Cwd('file://DESKTOPV3/C:\\Users\\tomek')).toBe('/C:\\Users\\tomek')
    expect(parseOsc7Cwd('file://C:/Users/tomek/sub%25x')).toBe('/C:/Users/tomek/sub%x')
    expect(parseOsc7Cwd('file://C:\\Users\\tomek')).toBe('/C:\\Users\\tomek')
    expect(parseOsc7Cwd('file://C:')).toBeNull()
  })

  it('decodes percent-encoded paths, including the hook encoding of %', () => {
    expect(parseOsc7Cwd('file://h/home/a%20b/%C3%BC')).toBe('/home/a b/ü')
    expect(parseOsc7Cwd('file://h/home/sub dir%25x')).toBe('/home/sub dir%x')
  })

  it('rejects non-file, host-only, relative and malformed reports', () => {
    expect(parseOsc7Cwd('http://h/home')).toBeNull()
    expect(parseOsc7Cwd('/home/tomek')).toBeNull()
    expect(parseOsc7Cwd('file://laptop')).toBeNull()
    expect(parseOsc7Cwd('file://h/bad%zz')).toBeNull()
    expect(parseOsc7Cwd('')).toBeNull()
    expect(parseOsc7Cwd('file://h/home/a%0Ab')).toBeNull()
    expect(parseOsc7Cwd('file://h/home/a%1Bb')).toBeNull()
  })

  it('accepts C1 characters, because only C0 control characters and DEL are rejected', () => {
    expect(parseOsc7Cwd('file://h/home/a%C2%85b')).toBe('/home/a\u0085b')
  })

  it('rejects a path over the length limit', () => {
    expect(parseOsc7Cwd(`file://h/${'a'.repeat(OSC7_MAX_PATH_LENGTH - 1)}`)).toHaveLength(
      OSC7_MAX_PATH_LENGTH,
    )
    expect(parseOsc7Cwd(`file://h/${'a'.repeat(OSC7_MAX_PATH_LENGTH)}`)).toBeNull()
  })
})
