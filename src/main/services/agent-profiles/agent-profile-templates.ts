import { serializeAgentCommand } from '@shared/agent-command'
import type { AgentProfileTemplate } from '@shared/ipc-contract'

interface Preset {
  id: string
  name: string
  args: string[]
  interactiveArgs?: string[]
  headlessArgs?: string[]
}

// OpenCode requires a value for --prompt, so New Chat starts it without arguments.
// Headless argv is proposed only where it was verified against the real CLI with
// plain-text stdout (spec ai-profiles rule 5, NEKODE-241 stage 1: Claude Code
// 2.1.353 and OpenCode 2.4.3 printed exactly the reply). Both use a no-tools or
// read-only mode and `--` so a prompt starting with `-` stays the prompt. Codex
// CLI and Gemini CLI were not verified, so their headless field stays manual.
const PRESETS: Preset[] = [
  { id: 'codex', name: 'Codex CLI', args: ['{prompt}'] },
  {
    id: 'claude',
    name: 'Claude Code',
    args: ['{prompt}'],
    headlessArgs: ['-p', '--tools', '', '--', '{prompt}'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    args: ['--prompt', '{prompt}'],
    interactiveArgs: [],
    headlessArgs: ['run', '--agent', 'plan', '--', '{prompt}'],
  },
  { id: 'gemini', name: 'Gemini CLI', args: ['{prompt}'] },
]

/** Editable, portable proposals. The terminal resolves executable names at launch. */
export function agentProfileTemplates(): AgentProfileTemplate[] {
  return PRESETS.map((preset) => ({
    id: preset.id,
    name: preset.name,
    command: serializeAgentCommand({ executable: preset.id, args: preset.args }),
    ...(preset.interactiveArgs === undefined
      ? {}
      : { interactiveArgs: [...preset.interactiveArgs] }),
    ...(preset.headlessArgs === undefined ? {} : { headlessArgs: [...preset.headlessArgs] }),
  }))
}
