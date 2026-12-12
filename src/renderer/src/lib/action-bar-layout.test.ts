import { describe, expect, it } from 'vitest'
import {
  ACTION_BAR_LAYOUT_MAX_LENGTH,
  ACTION_BAR_PLACEHOLDERS,
  DEFAULT_ACTION_BAR_LAYOUT,
  invalidStoredActionBarLayout,
  parseActionBarLayout,
  resolveActionBarLayout,
  validateActionBarLayout,
} from './action-bar-layout'

function messageOf(input: string): string {
  const result = validateActionBarLayout(input)
  if (result.ok) throw new Error(`expected ${input} to be rejected`)
  return result.message
}

describe('validateActionBarLayout', () => {
  it('parses the default into today row groups (spec Behaviour 4)', () => {
    expect(parseActionBarLayout(DEFAULT_ACTION_BAR_LAYOUT)).toEqual([
      { kind: 'buttons', buttons: ['newChat'] },
      { kind: 'buttons', buttons: ['handoff', 'resume'] },
      { kind: 'buttons', buttons: ['stop', 'continue'] },
      { kind: 'buttons', buttons: ['copy', 'paste'] },
      { kind: 'spacer' },
      { kind: 'actions' },
    ])
  })

  it('accepts every placeholder once and trims the value', () => {
    const all = ACTION_BAR_PLACEHOLDERS.map((p) => `{${p.name}}`).join(' ')
    const result = validateActionBarLayout(`  ${all}  `)
    expect(result.ok && result.value).toBe(all)
    expect(ACTION_BAR_PLACEHOLDERS).toHaveLength(9)
  })

  it('ignores whitespace around | and splits groups on any whitespace', () => {
    expect(parseActionBarLayout('{stop} |  {continue}\t{actions}   {spacer} {newChat}')).toEqual([
      { kind: 'buttons', buttons: ['stop', 'continue'] },
      { kind: 'actions' },
      { kind: 'spacer' },
      { kind: 'buttons', buttons: ['newChat'] },
    ])
  })

  it('accepts a template with only {actions}', () => {
    expect(parseActionBarLayout('{actions}')).toEqual([{ kind: 'actions' }])
  })

  it('rejects an unknown or differently cased placeholder and names it', () => {
    expect(messageOf('{new}')).toContain('Unknown placeholder {new}')
    expect(messageOf('{NewChat}')).toContain('Unknown placeholder {NewChat}')
  })

  it.each(['{stop', 'stop}', '{{stop}}', '{}'])('rejects an unpaired or empty brace in %s', (t) => {
    expect(validateActionBarLayout(t).ok).toBe(false)
  })

  it('rejects literal text', () => {
    expect(messageOf('{stop} go')).toContain('Text outside placeholders is not allowed: go')
    expect(messageOf('x{stop}')).toContain('Text outside placeholders')
  })

  it.each(['|{stop}', '{stop}|', '{stop}||{continue}', '|'])(
    'rejects an empty | side in %s',
    (t) => {
      expect(messageOf(t)).toBe('Each | must join two placeholders.')
    },
  )

  it('rejects adjacent placeholders without a separator', () => {
    expect(messageOf('{stop}{continue}')).toBe('Separate placeholders with a space or |.')
  })

  it('rejects {actions} or {spacer} joined by |', () => {
    expect(messageOf('{actions}|{stop}')).toBe('{actions} cannot be joined with |.')
    expect(messageOf('{stop}|{spacer}')).toBe('{spacer} cannot be joined with |.')
  })

  it('rejects a duplicate placeholder', () => {
    expect(messageOf('{stop} {continue}|{stop}')).toBe('{stop} appears more than once.')
  })

  it('rejects a newline, a blank template and an over-long template', () => {
    expect(messageOf('{stop}\n{continue}')).toBe('Use a single line.')
    expect(messageOf('   ')).toContain('Add at least one placeholder')
    const long = `{stop}${' '.repeat(ACTION_BAR_LAYOUT_MAX_LENGTH)}{continue}`
    expect(messageOf(long)).toBe(`Use at most ${ACTION_BAR_LAYOUT_MAX_LENGTH} characters.`)
  })

  it('throws when asked to parse an invalid effective template', () => {
    expect(() => parseActionBarLayout('{new}')).toThrow('Invalid action bar layout')
  })
})

describe('stored action bar layout', () => {
  it('resolves missing, blank and invalid values to the default and keeps a valid one', () => {
    expect(resolveActionBarLayout(null)).toBe(DEFAULT_ACTION_BAR_LAYOUT)
    expect(resolveActionBarLayout('  ')).toBe(DEFAULT_ACTION_BAR_LAYOUT)
    expect(resolveActionBarLayout('{bogus}')).toBe(DEFAULT_ACTION_BAR_LAYOUT)
    expect(resolveActionBarLayout(' {actions} ')).toBe('{actions}')
  })

  it('warns only for an invalid stored value', () => {
    expect(invalidStoredActionBarLayout(null)).toBeNull()
    expect(invalidStoredActionBarLayout('')).toBeNull()
    expect(invalidStoredActionBarLayout('{actions}')).toBeNull()
    expect(invalidStoredActionBarLayout('{bogus}')).toContain(
      'The saved action bar layout is invalid (Unknown placeholder {bogus}',
    )
  })
})
