import { describe, expect, it } from 'vitest'
import { programMark } from './program-mark'

describe('programMark', () => {
  it.each([
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['grok', 'grok'],
    ['agy', 'antigravity'],
    ['hermes', 'hermes'],
    ['/home/user/.local/bin/claude', 'claude'],
    ['C:\\Program Files\\Codex\\CODEX.EXE', 'codex'],
    ['C:/npm/grok.cmd', 'grok'],
    ['agy.bat', 'antigravity'],
    ['hermes.com', 'hermes'],
    ['opencode', 'robot'],
    ['gemini', 'robot'],
    ['claude-wrapper', 'robot'],
    ['/opt/claude/run', 'robot'],
    ['constructor', 'robot'],
  ])('%s has the mark %s', (executable, mark) => {
    expect(programMark(executable)).toBe(mark)
  })
})
