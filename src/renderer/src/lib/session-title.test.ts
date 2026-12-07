import { describe, expect, it } from 'vitest'
import { cleanTerminalTitle, resolveChatLabel, TERMINAL_TITLE_MAX_LENGTH } from './session-title'

// Expected results come from docs/features/session-titles/spec.md
// Behaviour 1-2 (priority, hover parts) and Behaviour 4 (cleaning).

describe('cleanTerminalTitle', () => {
  it.each([
    ['⠂ Fix login bug', 'Fix login bug'],
    ['⠐ Fix login bug', 'Fix login bug'],
    ['⣾ Building', 'Building'],
    ['✳ Claude Code', 'Claude Code'],
    ['✶ ✻ Thinking', 'Thinking'],
    ['· Waiting', 'Waiting'],
    ['* Working', 'Working'],
    ['  user@host: ~/src  ', 'user@host: ~/src'],
    ['tab\there', 'tabhere'],
    ['bell\u0007 title\u009b', 'bell title'],
    ['vim notes.md', 'vim notes.md'],
    ['*important* draft', '*important* draft'],
  ])('cleans %j to %j', (raw, expected) => {
    expect(cleanTerminalTitle(raw)).toBe(expected)
  })

  it.each([
    'C:\\Windows\\System32\\cmd.exe',
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'c:/tools/bash.exe',
    '\\\\server\\share\\tool.exe',
    '/usr/bin/zsh',
    '/bin/bash',
    '/',
    '',
    '   ',
    '⠂',
    '✳ ',
    '\u0007',
  ])('discards path-only or empty title %j', (raw) => {
    expect(cleanTerminalTitle(raw)).toBe('')
  })

  it('keeps titles that only contain a path after other text', () => {
    expect(cleanTerminalTitle('tomek@box: /home/tomek')).toBe('tomek@box: /home/tomek')
    expect(cleanTerminalTitle('Administrator: C:\\Windows\\system32\\cmd.exe')).toBe(
      'Administrator: C:\\Windows\\system32\\cmd.exe',
    )
  })

  it('keeps titles that start with a Windows path but add program text', () => {
    expect(cleanTerminalTitle('C:\\WINDOWS\\system32\\cmd.exe - claude')).toBe(
      'C:\\WINDOWS\\system32\\cmd.exe - claude',
    )
    expect(cleanTerminalTitle('C:\\src\\app - nvim')).toBe('C:\\src\\app - nvim')
    expect(cleanTerminalTitle('\\\\server\\share - explorer')).toBe('\\\\server\\share - explorer')
  })

  it('truncates to the character limit', () => {
    const cleaned = cleanTerminalTitle('a'.repeat(TERMINAL_TITLE_MAX_LENGTH + 30))
    expect(cleaned).toHaveLength(TERMINAL_TITLE_MAX_LENGTH)
  })
})

describe('resolveChatLabel', () => {
  const shell = { name: '[bash]' }
  const agent = { name: '[bash] Claude' }

  it('falls back to the session-name rule without other sources', () => {
    expect(resolveChatLabel(shell)).toEqual({ label: 'Terminal', source: 'session' })
    expect(resolveChatLabel(agent)).toEqual({ label: 'Claude', source: 'session' })
  })

  it('uses the terminal title above the session name', () => {
    expect(resolveChatLabel(shell, 'user@host: ~/src')).toEqual({
      label: 'user@host: ~/src',
      source: 'terminal',
    })
  })

  it('keeps the Kanban ref above the terminal title and hints the title', () => {
    expect(resolveChatLabel({ ...agent, taskRef: 'NEKODE-42' }, 'Fix login bug')).toEqual({
      label: 'NEKODE-42',
      source: 'task',
      terminalHint: 'Terminal title: Fix login bug',
    })
  })

  it('puts the manual name above everything and hints the ref and title', () => {
    expect(
      resolveChatLabel(
        { ...agent, taskRef: 'NEKODE-42', customName: 'Login work' },
        'Fix login bug',
      ),
    ).toEqual({
      label: 'Login work',
      source: 'custom',
      taskHint: 'Task NEKODE-42',
      terminalHint: 'Terminal title: Fix login bug',
    })
    expect(resolveChatLabel({ ...shell, customName: 'Build' })).toEqual({
      label: 'Build',
      source: 'custom',
    })
  })

  it('ignores blank sources', () => {
    expect(resolveChatLabel({ ...shell, customName: ' ', taskRef: ' ' }, ' ')).toEqual({
      label: 'Terminal',
      source: 'session',
    })
  })
})
