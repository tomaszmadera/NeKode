import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { parseAgentCommand } from '@shared/agent-command'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentArgs } from '../agent-chat-launch-service'
import { agentProfileTemplates } from './agent-profile-templates'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'nekode-template-test-'))
  roots.push(root)
  return root
}

describe('agent CLI command templates', () => {
  it.each(['linux', 'win32'])(
    'offers four canonical proposals without model, sandbox or approval flags on %s',
    (platform) => {
      vi.stubGlobal('process', { ...process, platform })
      vi.stubEnv('PATH', '')
      const proposals = agentProfileTemplates()
      expect(proposals.map((p) => p.name)).toEqual([
        'Codex CLI',
        'Claude Code',
        'OpenCode',
        'Gemini CLI',
      ])
      expect(proposals.map((p) => parseAgentCommand(p.command))).toEqual([
        { executable: 'codex', args: ['{prompt}'] },
        { executable: 'claude', args: ['{prompt}'] },
        { executable: 'opencode', args: ['--prompt', '{prompt}'] },
        { executable: 'gemini', args: ['{prompt}'] },
      ])
    },
  )

  it('starts OpenCode New Chat without the --prompt flag and keeps it for task prompts', () => {
    const templates = agentProfileTemplates()
    const openCode = templates.find((p) => p.id === 'opencode')
    expect(openCode?.interactiveArgs).toEqual([])
    expect(parseAgentCommand(openCode?.command ?? '').args).toEqual(['--prompt', '{prompt}'])
    expect(
      agentArgs(parseAgentCommand(openCode?.command ?? '').args, openCode?.interactiveArgs),
    ).toEqual([])
    expect(templates.filter((p) => p.interactiveArgs !== undefined).map((p) => p.id)).toEqual([
      'opencode',
    ])
  })

  // Spec ai-profiles rule 5: only CLIs verified against the real binary propose headless argv.
  it('proposes verified no-tools or read-only headless argv for Claude Code and OpenCode only', () => {
    const templates = agentProfileTemplates()
    expect(Object.fromEntries(templates.map((p) => [p.id, p.headlessArgs ?? null]))).toEqual({
      codex: null,
      claude: ['-p', '--tools', '', '--', '{prompt}'],
      opencode: ['run', '--agent', 'plan', '--', '{prompt}'],
      gemini: null,
    })
    const flags = templates.flatMap((p) => p.headlessArgs ?? [])
    expect(
      flags.some((flag) => /dangerous|bypass|skip-permissions|--auto|--yolo/i.test(flag)),
    ).toBe(false)
  })

  it('proposes bare names on Windows even with native executables and shell shims on PATH', () => {
    const first = scratch()
    const second = scratch()
    writeFileSync(join(first, 'codex.cmd'), 'throw')
    writeFileSync(join(first, 'claude.ps1'), 'throw')
    writeFileSync(join(first, 'claude.exe'), '')
    writeFileSync(join(second, 'claude.exe'), '')
    writeFileSync(join(second, 'codex.exe'), '')
    writeFileSync(join(second, 'opencode.exe'), '')
    writeFileSync(join(second, 'gemini.exe'), '')
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    vi.stubEnv('PATH', `"${first}"${delimiter}${second}`)
    expect(agentProfileTemplates().map((p) => parseAgentCommand(p.command))).toEqual([
      { executable: 'codex', args: ['{prompt}'] },
      { executable: 'claude', args: ['{prompt}'] },
      { executable: 'opencode', args: ['--prompt', '{prompt}'] },
      { executable: 'gemini', args: ['{prompt}'] },
    ])
  })

  it('keeps portable proposals when Windows npm package layouts are present', () => {
    const root = scratch()
    const openCode = join(root, 'node_modules', 'opencode-ai', 'bin')
    const gemini = join(root, 'node_modules', '@google', 'gemini-cli')
    mkdirSync(openCode, { recursive: true })
    mkdirSync(join(gemini, 'bundle'), { recursive: true })
    writeFileSync(join(openCode, 'opencode.exe'), '')
    writeFileSync(join(root, 'node.exe'), '')
    writeFileSync(join(gemini, 'bundle', 'gemini.js'), '')
    writeFileSync(
      join(gemini, 'package.json'),
      JSON.stringify({ bin: { gemini: 'bundle/gemini.js' } }),
    )
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    vi.stubEnv('PATH', root)
    const templates = agentProfileTemplates()
    expect(parseAgentCommand(templates[2].command)).toEqual({
      executable: 'opencode',
      args: ['--prompt', '{prompt}'],
    })
    expect(parseAgentCommand(templates[3].command)).toEqual({
      executable: 'gemini',
      args: ['{prompt}'],
    })
  })
})
