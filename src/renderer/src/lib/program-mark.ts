export type ProgramMarkName = 'claude' | 'codex' | 'grok' | 'antigravity' | 'hermes' | 'robot'

const MARKS: ReadonlyMap<string, ProgramMarkName> = new Map([
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['grok', 'grok'],
  ['agy', 'antigravity'],
  ['hermes', 'hermes'],
])

/** Mark of the program a profile starts (spec new-chat-agent-menu Behaviour 8). */
export function programMark(executable: string): ProgramMarkName {
  const separator = Math.max(executable.lastIndexOf('\\'), executable.lastIndexOf('/'))
  const program = executable
    .slice(separator + 1)
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|com)$/u, '')
  return MARKS.get(program) ?? 'robot'
}
