import { describe, expect, it } from 'vitest'
import { getSessionAppName } from './agent-colors'

describe('session app names', () => {
  it.each([
    ['Claude Code', 'Claude'],
    ['AntiGravity', 'AGY'],
    ['Codex', 'Codex'],
    [undefined, 'Terminal'],
  ])('shortens %s to %s', (agentName, expected) => {
    expect(getSessionAppName(agentName)).toBe(expected)
  })
})
