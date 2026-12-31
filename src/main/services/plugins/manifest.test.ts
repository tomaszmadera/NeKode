import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUNDLED_PLUGINS,
  bundledPluginDirectories,
  configValueProblem,
  discoverPlugins,
  ManifestError,
  parsePluginManifest,
  readPluginDirectory,
} from './manifest'
import { manifest, writeManifest } from './plugin-test-support'

const parse = (overrides: Record<string, unknown>) =>
  parsePluginManifest(JSON.stringify(manifest(overrides)))
const reason = (overrides: Record<string, unknown>) => {
  try {
    parse(overrides)
  } catch (error) {
    expect(error).toBeInstanceOf(ManifestError)
    return (error as Error).message
  }
  throw new Error('manifest was accepted')
}

describe('parsePluginManifest', () => {
  it('accepts a full manifest with every field type', () => {
    const parsed = parse({
      description: 'Shows things.',
      projectScoped: true,
      configSchema: [
        { key: 'name', label: 'Name', type: 'text', maxLength: 20, default: 'x' },
        { key: 'token', label: 'Token', type: 'secret', required: true },
        { key: 'on', label: 'On', type: 'boolean', default: true, projectOverridable: true },
        { key: 'every', label: 'Every', type: 'number', min: 2, max: 300, step: 1, default: 5 },
        { key: 'mode', label: 'Mode', type: 'choice', choices: ['a', 'b'], default: 'b' },
        { key: 'source', label: 'Source', type: 'environment', default: 'local' },
      ],
    })
    expect(parsed.configSchema.map((f) => f.type)).toEqual([
      'text',
      'secret',
      'boolean',
      'number',
      'choice',
      'environment',
    ])
    expect(parsed.projectScoped).toBe(true)
    expect(parsed.description).toBe('Shows things.')
  })

  it('names the failing field', () => {
    expect(reason({ id: 'Bad' })).toContain('id must match')
    expect(reason({ name: '' })).toContain('name must be')
    expect(reason({ version: '1.0' })).toContain('version must be a semantic version')
    expect(reason({ apiVersion: 1.5 })).toContain('apiVersion must be an integer')
    expect(reason({ description: 'x'.repeat(501) })).toContain('description')
    expect(reason({ slots: [] })).toContain('slots must be a non-empty')
    expect(reason({ slots: ['titleBar', 'nowhere'] })).toContain('unknown slot')
    expect(reason({ defaultSlots: ['rightPanel'] })).toContain('defaultSlots must be a subset')
    expect(reason({ invocation: { command: 'node', args: [1] } })).toContain('invocation.args')
    expect(reason({ extra: true })).toContain('unknown field "extra"')
    expect(
      reason({ configSchema: [{ key: 'a', label: 'A', type: 'text', choices: ['x'] }] }),
    ).toContain('unknown field "choices"')
    expect(reason({ configSchema: [{ key: '1a', label: 'A', type: 'text' }] })).toContain(
      'key must match',
    )
    expect(reason({ configSchema: [{ key: 'a', label: 'A', type: 'date' }] })).toContain(
      'type must be',
    )
    expect(
      reason({ configSchema: [{ key: 'a', label: 'A', type: 'number', min: 5, max: 1 }] }),
    ).toContain('min must not exceed max')
    expect(
      reason({ configSchema: [{ key: 'a', label: 'A', type: 'choice', choices: [] }] }),
    ).toContain('choices')
    expect(
      reason({ configSchema: [{ key: 'a', label: 'A', type: 'secret', default: 'x' }] }),
    ).toContain('default is not allowed')
    expect(
      reason({
        configSchema: [{ key: 'a', label: 'A', type: 'number', min: 1, max: 3, default: 9 }],
      }),
    ).toContain('default must be from 1 to 3')
    expect(
      reason({
        configSchema: [
          { key: 'a', label: 'A', type: 'text' },
          { key: 'a', label: 'B', type: 'text' },
        ],
      }),
    ).toContain('duplicate key')
    expect(
      reason({ configSchema: [{ key: 'a', label: 'A', type: 'text', projectOverridable: true }] }),
    ).toContain('requires a projectScoped manifest')
  })

  it('validates config values per type', () => {
    const number = { key: 'n', label: 'N', type: 'number' as const, min: 2, max: 10, step: 2 }
    expect(configValueProblem(number, 4)).toBeNull()
    expect(configValueProblem(number, 5)).toContain('multiple of 2')
    expect(configValueProblem(number, 12)).toContain('from 2 to 10')
    expect(
      configValueProblem({ key: 'e', label: 'E', type: 'environment' }, 'wsl:Ubuntu-24.04'),
    ).toBeNull()
    expect(
      configValueProblem({ key: 'e', label: 'E', type: 'environment' }, 'wsl:../x'),
    ).not.toBeNull()
    expect(
      configValueProblem({ key: 't', label: 'T', type: 'text', maxLength: 3 }, 'abcd'),
    ).toContain('at most 3')
    expect(configValueProblem({ key: 'f', label: 'F', type: 'file' }, '/tmp/data.json')).toBeNull()
    expect(configValueProblem({ key: 'f', label: 'F', type: 'file' }, 'bad\0path')).toContain(
      'file path',
    )
    expect(configValueProblem({ key: 'f', label: 'F', type: 'file' }, 'a'.repeat(4097))).toContain(
      '4096',
    )
  })

  it('supports API 3 headless domain manifests and file config fields while rejecting them on API 1 and 2', () => {
    const headless = parsePluginManifest(
      JSON.stringify({
        id: 'tp-domain',
        name: 'Task Progress Domain',
        version: '1.0.0',
        apiVersion: 3,
        invocation: { command: 'node', args: ['index.cjs'] },
        capabilities: ['task-progress'],
        configSchema: [{ key: 'sourceFile', label: 'Source file', type: 'file', default: '/a/b' }],
      }),
    )
    expect(headless.capabilities).toEqual(['task-progress'])
    expect(headless.slots).toEqual([])
    expect(headless.defaultSlots).toEqual([])
    expect(headless.configSchema[0].type).toBe('file')

    const hybrid = parse({
      apiVersion: 3,
      capabilities: ['usage', 'kanban'],
      slots: ['titleBar'],
      defaultSlots: ['titleBar'],
      usage: { sourceKind: 'api', capabilities: ['window'], minimumRefreshSeconds: 60 },
    })
    expect(hybrid.capabilities).toEqual(['usage', 'kanban'])
    expect(hybrid.slots).toEqual(['titleBar'])

    // API 3 still rejects empty slots when no capabilities are declared.
    expect(reason({ apiVersion: 3, slots: [] })).toContain('slots must be a non-empty')
    expect(reason({ apiVersion: 3, capabilities: ['unknown'] })).toContain('unknown capability')
    expect(reason({ apiVersion: 3, capabilities: ['usage', 'usage'] })).toContain(
      'duplicate capability',
    )

    // API 1 and 2 continue to reject API 3 additions.
    expect(reason({ apiVersion: 1, capabilities: ['usage'] })).toContain(
      'unknown field "capabilities"',
    )
    expect(reason({ apiVersion: 2, capabilities: ['kanban'] })).toContain(
      'unknown field "capabilities"',
    )
    expect(
      reason({
        apiVersion: 2,
        configSchema: [{ key: 'f', label: 'File', type: 'file' }],
      }),
    ).toContain('type must be one of')
  })

  it('accepts API 4 with every API 3 addition (notifications spec rule 14)', () => {
    const headless = parse({
      apiVersion: 4,
      capabilities: ['usage'],
      slots: [],
      defaultSlots: [],
      usage: { sourceKind: 'api', capabilities: ['window'], minimumRefreshSeconds: 60 },
      configSchema: [{ key: 'sourceFile', label: 'Source file', type: 'file' }],
    })
    expect(headless).toMatchObject({ apiVersion: 4, capabilities: ['usage'], slots: [] })
    expect(headless.configSchema[0].type).toBe('file')
    expect(reason({ apiVersion: 4, slots: [] })).toContain('slots must be a non-empty')
  })
})

// ai-profiles spec rule 19: host API 5 adds the `aiProfile` config field type.
describe('aiProfile config field (host API 5)', () => {
  const field = (extra: Record<string, unknown> = {}) => ({
    key: 'ai',
    label: 'AI profile',
    type: 'aiProfile',
    ...extra,
  })

  it('accepts one aiProfile field in API 5, project-overridable in a projectScoped manifest', () => {
    const parsed = parse({
      apiVersion: 5,
      projectScoped: true,
      capabilities: ['usage'],
      usage: { sourceKind: 'api', capabilities: ['window'], minimumRefreshSeconds: 60 },
      configSchema: [field({ projectOverridable: true, description: 'Answers questions.' })],
    })
    expect(parsed.configSchema).toEqual([
      {
        key: 'ai',
        label: 'AI profile',
        type: 'aiProfile',
        description: 'Answers questions.',
        projectOverridable: true,
      },
    ])
    expect(
      parse({ apiVersion: 5, configSchema: [{ key: 'f', label: 'F', type: 'file' }] }),
    ).toBeTruthy()
  })

  it.each([1, 2, 3, 4])('is Invalid in an API %i manifest', (apiVersion) => {
    expect(reason({ apiVersion, configSchema: [field()] })).toContain(
      'configSchema.ai.type must be one of',
    )
  })

  it('allows at most one aiProfile field and no default, required or type options', () => {
    expect(reason({ apiVersion: 5, configSchema: [field(), field({ key: 'second' })] })).toBe(
      'configSchema may declare at most one aiProfile field',
    )
    expect(reason({ apiVersion: 5, configSchema: [field({ default: 'p1' })] })).toBe(
      'configSchema.ai.default is not allowed for aiProfile fields',
    )
    expect(reason({ apiVersion: 5, configSchema: [field({ required: true })] })).toBe(
      'configSchema.ai.required is not allowed for aiProfile fields',
    )
    expect(reason({ apiVersion: 5, configSchema: [field({ maxLength: 5 })] })).toBe(
      'configSchema.ai has unknown field "maxLength"',
    )
    expect(reason({ apiVersion: 5, configSchema: [field({ projectOverridable: true })] })).toBe(
      'configSchema.ai.projectOverridable requires a projectScoped manifest',
    )
  })

  it('accepts a non-empty profile id as a value', () => {
    const ai = { key: 'ai', label: 'AI profile', type: 'aiProfile' as const }
    expect(configValueProblem(ai, 'profile-1')).toBeNull()
    for (const value of ['', 'a\0b', 'x'.repeat(201), 3, null])
      expect(configValueProblem(ai, value)).toBe('must be an AI profile')
  })
})

// task-progress-adapters spec Behaviour 2, Required tests "Manifest".
describe('taskProgress manifest section', () => {
  const domain = (taskProgress: unknown, extra: Record<string, unknown> = {}) =>
    manifest({
      apiVersion: 3,
      capabilities: ['task-progress'],
      slots: [],
      defaultSlots: [],
      taskProgress,
      ...extra,
    })
  const parseSection = (taskProgress: unknown) =>
    parsePluginManifest(JSON.stringify(domain(taskProgress))).taskProgress
  const sectionReason = (taskProgress: unknown, extra: Record<string, unknown> = {}) => {
    try {
      parsePluginManifest(JSON.stringify(domain(taskProgress, extra)))
    } catch (error) {
      expect(error).toBeInstanceOf(ManifestError)
      return (error as Error).message
    }
    throw new Error('manifest was accepted')
  }

  it('parses every field type with defaults and environments', () => {
    expect(
      parseSection({
        environments: ['local', 'wsl'],
        configSchema: [
          { key: 'path', label: 'File', type: 'string', required: true, default: 'a.json' },
          { key: 'mode', label: 'Mode', type: 'select', options: ['a', 'b'], default: 'b' },
          { key: 'verbose', label: 'Verbose', type: 'boolean', default: false },
        ],
      }),
    ).toEqual({
      environments: ['local', 'wsl'],
      configSchema: [
        { key: 'path', label: 'File', type: 'string', required: true, default: 'a.json' },
        {
          key: 'mode',
          label: 'Mode',
          type: 'select',
          required: false,
          options: ['a', 'b'],
          default: 'b',
        },
        { key: 'verbose', label: 'Verbose', type: 'boolean', required: false, default: false },
      ],
    })
  })

  it('defaults environments to local and configSchema to empty; no section stays absent', () => {
    expect(parseSection({})).toEqual({ environments: ['local'], configSchema: [] })
    const without = parsePluginManifest(JSON.stringify(domain(undefined)))
    expect(without.taskProgress).toBeUndefined()
  })

  it('requires the task-progress capability and API 3', () => {
    expect(sectionReason({}, { capabilities: ['usage'] })).toBe(
      'taskProgress requires the "task-progress" capability',
    )
    expect(reason({ apiVersion: 2, taskProgress: {} })).toBe(
      'plugin.json has unknown field "taskProgress"',
    )
    expect(reason({ apiVersion: 1, taskProgress: {} })).toBe(
      'plugin.json has unknown field "taskProgress"',
    )
  })

  it.each([
    [{ extra: true }, 'taskProgress has unknown field "extra"'],
    [[], 'taskProgress must be an object'],
    [{ environments: [] }, 'taskProgress.environments must be a non-empty list'],
    [{ environments: ['ssh'] }, 'taskProgress.environments must be a non-empty list'],
    [{ environments: ['local', 'local'] }, 'taskProgress.environments must be a non-empty list'],
    [{ configSchema: {} }, 'taskProgress.configSchema must be an array'],
    [
      { configSchema: [{ key: 'dir', label: 'Dir', type: 'directory' }] },
      'taskProgress.configSchema[0].type must be one of string|select|boolean',
    ],
    [
      { configSchema: [{ key: 'token', label: 'Token', type: 'secret' }] },
      'taskProgress.configSchema[0].type must be one of string|select|boolean',
    ],
    [
      { configSchema: [{ key: 'mode', label: 'Mode', type: 'select' }] },
      'taskProgress.configSchema[0].options must be a non-empty array of strings',
    ],
    [
      { configSchema: [{ key: 'p', label: 'P', type: 'string', options: ['a'] }] },
      'taskProgress.configSchema[0].options is only valid for select fields',
    ],
    [
      {
        configSchema: [
          { key: 'p', label: 'P', type: 'string' },
          { key: 'p', label: 'Q', type: 'string' },
        ],
      },
      'taskProgress.configSchema[1].key duplicates "p"',
    ],
    [
      { configSchema: [{ key: 'bad key', label: 'P', type: 'string' }] },
      'taskProgress.configSchema[0].key must be a non-empty alphanumeric/underscore string',
    ],
    [
      { configSchema: [{ key: 'p', label: ' ', type: 'string' }] },
      'taskProgress.configSchema[0].label must be a non-empty string',
    ],
    [
      { configSchema: [{ key: 'p', label: 'P', type: 'string', required: 'yes' }] },
      'taskProgress.configSchema[0].required must be a boolean',
    ],
    [
      { configSchema: [{ key: 'on', label: 'On', type: 'boolean', default: 'true' }] },
      'taskProgress.configSchema[0].default must be a boolean',
    ],
    [
      { configSchema: [{ key: 'p', label: 'P', type: 'string', default: 1 }] },
      'taskProgress.configSchema[0].default must be a string',
    ],
    [
      { configSchema: [{ key: 'm', label: 'M', type: 'select', options: ['a'], default: 'b' }] },
      'taskProgress.configSchema[0].default must be one of the options',
    ],
    [
      { configSchema: [{ key: 'p', label: 'P', type: 'string', placeholder: 'x' }] },
      'taskProgress.configSchema[0] has unknown field "placeholder"',
    ],
  ])('rejects %j naming the field', (taskProgress, message) => {
    expect(sectionReason(taskProgress)).toContain(message)
  })

  it('lists an invalid section as Invalid with its declared capability', () => {
    const root = mkdtempSync(join(tmpdir(), 'nekode-tp-section-'))
    try {
      const dir = writeManifest(join(root, 'bundled', 'tp'), domain({ extra: 1 }))
      const [plugin] = discoverPlugins(join(root, 'user'), [dir])
      expect(plugin).toMatchObject({
        status: 'invalid',
        error: 'Invalid plugin.json: taskProgress has unknown field "extra"',
        declaredCapabilities: ['task-progress'],
        manifest: null,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('kanban manifest section (NEKODE-210)', () => {
  const domain = (kanban: unknown, extra: Record<string, unknown> = {}) =>
    manifest({
      apiVersion: 3,
      capabilities: ['kanban'],
      slots: [],
      defaultSlots: [],
      kanban,
      ...extra,
    })
  const parseSection = (kanban: unknown) =>
    parsePluginManifest(JSON.stringify(domain(kanban))).kanban
  const sectionReason = (kanban: unknown, extra: Record<string, unknown> = {}) => {
    try {
      parsePluginManifest(JSON.stringify(domain(kanban, extra)))
    } catch (error) {
      expect(error).toBeInstanceOf(ManifestError)
      return (error as Error).message
    }
    throw new Error('manifest was accepted')
  }

  it('parses every field type, agentSkill, requiresProjectDirectory and subtasks', () => {
    expect(
      parseSection({
        configSchema: [
          { key: 'PLANE_API_KEY', label: 'API key', type: 'secret', required: true },
          { key: 'base', label: 'Base', type: 'string', default: 'http://localhost' },
          { key: 'mode', label: 'Mode', type: 'select', options: ['a', 'b'], default: 'b' },
          { key: 'flag', label: 'Flag', type: 'boolean', default: true },
        ],
        agentSkill: 'skills/SKILL.md',
        requiresProjectDirectory: true,
        subtasks: true,
      }),
    ).toEqual({
      configSchema: [
        { key: 'PLANE_API_KEY', label: 'API key', type: 'secret', required: true },
        {
          key: 'base',
          label: 'Base',
          type: 'string',
          required: false,
          default: 'http://localhost',
        },
        {
          key: 'mode',
          label: 'Mode',
          type: 'select',
          required: false,
          options: ['a', 'b'],
          default: 'b',
        },
        { key: 'flag', label: 'Flag', type: 'boolean', required: false, default: true },
      ],
      agentSkill: 'skills/SKILL.md',
      requiresProjectDirectory: true,
      subtasks: true,
    })
  })

  it('defaults configSchema to empty and keeps requiresProjectDirectory and subtasks false absent', () => {
    expect(parseSection({})).toEqual({ configSchema: [] })
    expect(parseSection({ requiresProjectDirectory: false })).toEqual({ configSchema: [] })
    expect(parseSection({ subtasks: false })).toEqual({ configSchema: [] })
    const without = parsePluginManifest(JSON.stringify(domain(undefined)))
    expect(without.kanban).toBeUndefined()
  })

  it('requires the kanban capability and API 3', () => {
    expect(sectionReason({}, { capabilities: ['task-progress'] })).toBe(
      'kanban requires the "kanban" capability',
    )
    expect(reason({ apiVersion: 2, kanban: {} })).toBe('plugin.json has unknown field "kanban"')
    expect(reason({ apiVersion: 1, kanban: {} })).toBe('plugin.json has unknown field "kanban"')
  })

  it.each([
    [{ extra: true }, 'kanban has unknown field "extra"'],
    [[], 'kanban must be an object'],
    [{ configSchema: {} }, 'kanban.configSchema must be an array'],
    [
      { configSchema: [{ key: 'p', label: 'P', type: 'number' }] },
      'kanban.configSchema[0].type must be one of string|secret|select|boolean',
    ],
    [
      { configSchema: [{ key: 'p', label: 'P', type: 'string', hint: 'x' }] },
      'kanban.configSchema[0] has unknown field "hint"',
    ],
    [
      {
        configSchema: [
          { key: 'p', label: 'P', type: 'string' },
          { key: 'p', label: 'Q', type: 'secret' },
        ],
      },
      'kanban.configSchema[1].key duplicates "p"',
    ],
    [
      { configSchema: [{ key: 'p', label: 'P', type: 'string', options: ['a'] }] },
      'kanban.configSchema[0].options is only valid for select fields',
    ],
    [
      { configSchema: [{ key: 'p', label: 'P', type: 'secret', default: 1 }] },
      'kanban.configSchema[0].default must be a string',
    ],
    [{ agentSkill: '../SKILL.md' }, 'kanban.agentSkill must be a relative path'],
    [{ agentSkill: '/abs/SKILL.md' }, 'kanban.agentSkill must be a relative path'],
    [{ agentSkill: 'C:/SKILL.md' }, 'kanban.agentSkill must be a relative path'],
    [{ agentSkill: 'a\\b.md' }, 'kanban.agentSkill must be a relative path'],
    [{ agentSkill: '' }, 'kanban.agentSkill must be a relative path'],
    [{ requiresProjectDirectory: 'yes' }, 'kanban.requiresProjectDirectory must be a boolean'],
    [{ subtasks: 'yes' }, 'kanban.subtasks must be a boolean'],
    [{ subtasks: 1 }, 'kanban.subtasks must be a boolean'],
  ])('rejects %j naming the field', (kanban, message) => {
    expect(sectionReason(kanban)).toContain(message)
  })

  it('lists an invalid section as Invalid with its declared capability', () => {
    const root = mkdtempSync(join(tmpdir(), 'nekode-kanban-section-'))
    try {
      const dir = writeManifest(join(root, 'bundled', 'kb'), domain({ extra: 1 }))
      const [plugin] = discoverPlugins(join(root, 'user'), [dir])
      expect(plugin).toMatchObject({
        status: 'invalid',
        error: 'Invalid plugin.json: kanban has unknown field "extra"',
        declaredCapabilities: ['kanban'],
        manifest: null,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

// usage-quota spec, "Usage adapters as plugins (NEKODE-211)" P1, Required verification "Manifest".
describe('usage manifest section (NEKODE-211)', () => {
  const MINIMAL = { sourceKind: 'api', capabilities: ['window'], minimumRefreshSeconds: 60 }
  const domain = (usage: unknown, extra: Record<string, unknown> = {}) =>
    manifest({
      apiVersion: 3,
      capabilities: ['usage'],
      slots: [],
      defaultSlots: [],
      usage,
      ...extra,
    })
  const parseSection = (usage: unknown) => parsePluginManifest(JSON.stringify(domain(usage))).usage
  const sectionReason = (usage: unknown, extra: Record<string, unknown> = {}) => {
    try {
      parsePluginManifest(JSON.stringify(domain(usage, extra)))
    } catch (error) {
      expect(error).toBeInstanceOf(ManifestError)
      return (error as Error).message
    }
    throw new Error('manifest was accepted')
  }

  it('parses every key with its former bounds and defaults configSchema to empty', () => {
    expect(parseSection(MINIMAL)).toEqual({ ...MINIMAL, configSchema: [] })
    const full = {
      sourceKind: 'cli',
      capabilities: ['window', 'credits', 'balance'],
      minimumRefreshSeconds: 86_400,
      configSchema: [
        { key: 'url', label: 'URL', type: 'text', required: true, description: 'x'.repeat(512) },
        { key: 'token', label: 'Token', type: 'secret' },
        { key: 'on', label: 'On', type: 'boolean' },
        { key: 'mode', label: 'Mode', type: 'choice', choices: ['a', 'b'] },
        { key: 'input', label: 'Input', type: 'file' },
      ],
      serviceId: 'personal-data-hub',
      summary: 'x'.repeat(160),
      experimental: true,
      refreshOptions: ['subscriptions'],
      errorActions: { auth: 'Sign in again.', config: 'x'.repeat(256) },
      errorReasons: { 'catalog-empty': { code: 'config', message: 'Assign sources in the Hub.' } },
    }
    expect(parseSection(full)).toEqual(full)
    expect(parseSection({ ...MINIMAL, minimumRefreshSeconds: 1 })?.minimumRefreshSeconds).toBe(1)
    expect(
      parseSection({
        ...MINIMAL,
        errorReasons: Object.fromEntries(
          Array.from({ length: 50 }, (_, i) => [`r-${i}`, { code: 'auth', message: 'M.' }]),
        ),
      })?.errorReasons,
    ).toBeDefined()
  })

  it('pairs the section with the capability and rejects it before API 3', () => {
    expect(sectionReason(MINIMAL, { capabilities: ['kanban'] })).toBe(
      'usage requires the "usage" capability',
    )
    expect(sectionReason(undefined)).toBe('the "usage" capability requires a usage section')
    expect(reason({ apiVersion: 2, usage: MINIMAL })).toBe('plugin.json has unknown field "usage"')
    expect(reason({ apiVersion: 1, usage: MINIMAL })).toBe('plugin.json has unknown field "usage"')
  })

  it.each([
    [{ ...MINIMAL, providerId: 'claude' }, 'usage has unknown field "providerId"'],
    [{ ...MINIMAL, description: 'Moved to the plugin.' }, 'usage has unknown field "description"'],
    [{ ...MINIMAL, protocolVersion: 3 }, 'usage has unknown field "protocolVersion"'],
    [[], 'usage must be an object'],
    [{ ...MINIMAL, sourceKind: 'file' }, 'usage.sourceKind must be "api" or "cli"'],
    [{ ...MINIMAL, capabilities: ['window', 'quota'] }, 'usage.capabilities must list'],
    [
      { ...MINIMAL, capabilities: ['window', 'window', 'credits', 'balance'] },
      'usage.capabilities must list',
    ],
    [{ ...MINIMAL, capabilities: 'window' }, 'usage.capabilities must list'],
    [{ ...MINIMAL, minimumRefreshSeconds: 0 }, 'usage.minimumRefreshSeconds must be a number'],
    [{ ...MINIMAL, minimumRefreshSeconds: 86_401 }, 'usage.minimumRefreshSeconds must be'],
    [{ ...MINIMAL, minimumRefreshSeconds: '60' }, 'usage.minimumRefreshSeconds must be'],
    [{ ...MINIMAL, configSchema: {} }, 'usage.configSchema must be an array'],
    [
      {
        ...MINIMAL,
        configSchema: Array.from({ length: 51 }, (_, i) => ({
          key: `k${i}`,
          label: 'K',
          type: 'text',
        })),
      },
      'usage.configSchema must be an array of at most 50 fields',
    ],
    [
      { ...MINIMAL, configSchema: [{ key: '1bad', label: 'K', type: 'text' }] },
      'usage.configSchema[0].key must match',
    ],
    [
      { ...MINIMAL, configSchema: [{ key: 'k', label: 'K', type: 'number' }] },
      'usage.configSchema[0].type must be one of text|secret|boolean|choice|file',
    ],
    [
      {
        ...MINIMAL,
        configSchema: [
          { key: 'k', label: 'K', type: 'text' },
          { key: 'k', label: 'L', type: 'secret' },
        ],
      },
      'usage.configSchema[1].key duplicates "k"',
    ],
    [
      { ...MINIMAL, configSchema: [{ key: 'k', label: 'x'.repeat(257), type: 'text' }] },
      'usage.configSchema[0].label must be a string',
    ],
    [
      { ...MINIMAL, configSchema: [{ key: 'k', label: 'K', type: 'text', required: 'yes' }] },
      'usage.configSchema[0].required must be a boolean',
    ],
    [
      {
        ...MINIMAL,
        configSchema: [{ key: 'k', label: 'K', type: 'text', description: 'x'.repeat(513) }],
      },
      'usage.configSchema[0].description must be non-blank text',
    ],
    [
      { ...MINIMAL, configSchema: [{ key: 'k', label: 'K', type: 'choice' }] },
      'usage.configSchema[0].choices must be',
    ],
    [
      { ...MINIMAL, configSchema: [{ key: 'k', label: 'K', type: 'text', default: 'x' }] },
      'usage.configSchema[0] has unknown field "default"',
    ],
    [
      { ...MINIMAL, configSchema: [{ key: 'k', label: 'K', type: 'text', placeholder: 'x' }] },
      'usage.configSchema[0] has unknown field "placeholder"',
    ],
    [{ ...MINIMAL, serviceId: 'Not Valid' }, 'usage.serviceId must match'],
    [{ ...MINIMAL, summary: 'x'.repeat(161) }, 'usage.summary must be non-blank text'],
    [{ ...MINIMAL, summary: ' ' }, 'usage.summary must be non-blank text'],
    [{ ...MINIMAL, experimental: 'yes' }, 'usage.experimental must be a boolean'],
    [{ ...MINIMAL, refreshOptions: ['providers'] }, 'usage.refreshOptions must be'],
    [{ ...MINIMAL, refreshOptions: ['subscriptions', 'subscriptions'] }, 'usage.refreshOptions'],
    [{ ...MINIMAL, refreshOptions: 'subscriptions' }, 'usage.refreshOptions must be'],
    [{ ...MINIMAL, errorActions: { teapot: 'No.' } }, 'usage.errorActions has unknown error code'],
    [{ ...MINIMAL, errorActions: { auth: 'x'.repeat(257) } }, 'usage.errorActions.auth must be'],
    [
      { ...MINIMAL, errorReasons: { 'secret token': { code: 'config', message: 'No.' } } },
      'usage.errorReasons.secret token id must match',
    ],
    [
      { ...MINIMAL, errorReasons: { empty: { code: 'secret', message: 'No.' } } },
      'usage.errorReasons.empty.code must be a usage error code',
    ],
    [
      { ...MINIMAL, errorReasons: { empty: { code: 'config', message: 'No.', action: 'x' } } },
      'usage.errorReasons.empty has unknown field "action"',
    ],
    [
      { ...MINIMAL, errorReasons: { empty: { code: 'config' } } },
      'usage.errorReasons.empty.message must be',
    ],
    [
      { ...MINIMAL, errorReasons: { empty: { code: 'config', message: 'x'.repeat(257) } } },
      'usage.errorReasons.empty.message must be',
    ],
    [
      {
        ...MINIMAL,
        errorReasons: Object.fromEntries(
          Array.from({ length: 51 }, (_, i) => [`r-${i}`, { code: 'auth', message: 'M.' }]),
        ),
      },
      'usage.errorReasons must have at most 50 reasons',
    ],
  ])('rejects %j naming the field', (usage, message) => {
    expect(sectionReason(usage)).toContain(message)
  })

  it('lists an invalid section as Invalid with its declared capability', () => {
    const root = mkdtempSync(join(tmpdir(), 'nekode-usage-section-'))
    try {
      const dir = writeManifest(
        join(root, 'bundled', 'usage'),
        domain({ ...MINIMAL, providerId: 'claude' }),
      )
      const [plugin] = discoverPlugins(join(root, 'user'), [dir])
      expect(plugin).toMatchObject({
        status: 'invalid',
        error: 'Invalid plugin.json: usage has unknown field "providerId"',
        declaredCapabilities: ['usage'],
        manifest: null,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('discoverPlugins', () => {
  let root: string
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const setup = () => {
    root = mkdtempSync(join(tmpdir(), 'nekode-plugins-'))
    return { bundled: join(root, 'bundled'), user: join(root, 'user') }
  }

  it('resolves bundled `node` to the NeKode executable and relative args to the plugin directory', () => {
    const { bundled, user } = setup()
    const dir = writeManifest(join(bundled, 'sample'), manifest())
    writeFileSync(join(dir, 'index.cjs'), '')
    const [plugin] = discoverPlugins(user, [dir])
    expect(plugin).toMatchObject({
      id: 'sample',
      source: 'bundled',
      status: 'ok',
      command: process.execPath,
      args: [join(dir, 'index.cjs')],
    })
  })

  it('lists an unsupported apiVersion as Incompatible with the required version', () => {
    const { bundled, user } = setup()
    const dir = writeManifest(join(bundled, 'future'), manifest({ id: 'future', apiVersion: 6 }))
    const [plugin] = discoverPlugins(user, [dir])
    expect(plugin.status).toBe('incompatible')
    expect(plugin.error).toBe('Requires plugin API 6; NeKode supports 1, 2, 3, 4, 5')
    expect(plugin.manifest).toBeNull()
    const current = writeManifest(
      join(bundled, 'current'),
      manifest({ id: 'current', apiVersion: 5 }),
    )
    expect(discoverPlugins(user, [current])[0]).toMatchObject({
      status: 'ok',
      manifest: { apiVersion: 5 },
    })
  })

  it('flags legacy user adapters inside the plugins directory with an explicit migration message', () => {
    const { bundled, user } = setup()
    const legacyDir = join(user, 'old-usage')
    writeManifest(join(bundled, 'sample'), manifest())
    writeFileSync(join(writeManifest(legacyDir, {}), 'usage-adapter.json'), '{}')
    rmSync(join(legacyDir, 'plugin.json'))
    const list = discoverPlugins(user, [join(bundled, 'sample')])
    const legacy = list.find((p) => p.id === 'user:old-usage')
    expect(legacy).toMatchObject({
      status: 'incompatible',
      manifest: null,
    })
    expect(legacy?.error).toContain('usage-adapter.json')
    expect(legacy?.error).toContain('plugin.json')
  })

  it('lets a valid user plugin replace the bundled one, never an invalid one', () => {
    const { bundled, user } = setup()
    const bundledDir = writeManifest(join(bundled, 'sample'), manifest())
    writeManifest(join(user, 'mine'), manifest({ name: 'Mine' }))
    let list = discoverPlugins(user, [bundledDir])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ name: 'Mine', source: 'overridesBundled', bundled: false })
    expect(list[0].command).toBe('node')

    rmSync(join(user, 'mine'), { recursive: true })
    writeManifest(join(user, 'broken'), { ...manifest(), slots: [] })
    list = discoverPlugins(user, [bundledDir])
    expect(list.map((p) => [p.id, p.status])).toEqual([
      ['sample', 'ok'],
      ['user:broken', 'invalid'],
    ])
    expect(list[1].error).toContain('slots')
  })

  it('marks two user plugins with one id as duplicates and keeps the bundled one', () => {
    const { bundled, user } = setup()
    const bundledDir = writeManifest(join(bundled, 'sample'), manifest())
    writeManifest(join(user, 'a'), manifest())
    writeManifest(join(user, 'b'), manifest())
    const list = discoverPlugins(user, [bundledDir])
    expect(list.map((p) => [p.id, p.status])).toEqual([
      ['sample', 'ok'],
      ['user:a', 'duplicate'],
      ['user:b', 'duplicate'],
    ])
  })

  it('skips dot directories, where an install is staged', () => {
    const { bundled, user } = setup()
    writeManifest(join(user, '.install-token'), manifest({ id: 'staged' }))
    writeManifest(join(user, 'mine'), manifest({ id: 'mine' }))
    expect(discoverPlugins(user, [join(bundled, 'none')]).map((p) => p.id)).toEqual(['mine'])
  })

  it('reports invalid JSON', () => {
    const { bundled, user } = setup()
    const dir = join(bundled, 'bad')
    writeManifest(dir, {})
    writeFileSync(join(dir, 'plugin.json'), '{')
    expect(discoverPlugins(user, [dir])[0].error).toBe(
      'Invalid plugin.json: plugin.json is not valid JSON',
    )
  })

  it('maps bundled directories for packaged and unpackaged apps', () => {
    const names = [
      'docker',
      'quick-notes',
      'task-progress-nekode-work-record',
      'task-progress-agent-harness',
      'plane',
      'usage-claude',
      'usage-codex',
      'usage-quota',
    ]
    expect(bundledPluginDirectories(true, '/app', '/res')).toEqual(
      names.map((name) => join('/res', 'plugins', name)),
    )
    expect(bundledPluginDirectories(false, '/app', '/res')).toEqual(
      names.map((name) => join('/app', 'plugins', name)),
    )
  })

  it('packages exactly the bundled plugins, each with a valid manifest', () => {
    const repo = resolve(__dirname, '../../../..')
    const packaging = readFileSync(join(repo, 'electron-builder.yml'), 'utf8')
    const copied = [
      ...packaging.matchAll(
        /- from: plugins\/([\w-]+)\r?\n\s+to: plugins\/\1\r?\n\s+filter:\r?\n((?:\s+- [\w./-]+\r?\n)+)/g,
      ),
    ].map((match) => ({
      name: match[1],
      files: [...(match[2] ?? '').matchAll(/- ([\w./-]+)/g)].map((file) => file[1]),
    }))
    expect(copied.map((entry) => entry.name)).toEqual(BUNDLED_PLUGINS)
    // The Python Plane plugin and the usage plugins ship their source; the other node plugins
    // ship the built file.
    const source: Record<string, string[]> = {
      plane: ['plugin.json', 'plane_adapter.py'],
      'usage-claude': ['plugin.json', 'index.cjs'],
      'usage-codex': ['plugin.json', 'index.cjs'],
      'usage-quota': ['plugin.json', 'index.cjs'],
    }
    for (const { name, files } of copied) {
      expect(files).toEqual(source[name] ?? ['plugin.json', 'dist/index.cjs'])
    }
    // The usage plugins require the shared runtime from the sibling `shared` folder.
    expect(packaging).toMatch(
      /- from: plugins\/shared\/usage-plugin\.cjs\r?\n\s+to: plugins\/shared\/usage-plugin\.cjs/,
    )
    expect(packaging).not.toMatch(/to: task-progress-adapters\//)
    expect(packaging).not.toMatch(/adapters\/plane/)
    expect(packaging).not.toMatch(/usage-adapters/)
    for (const directory of bundledPluginDirectories(false, repo, 'unused')) {
      expect(readPluginDirectory(directory, 'bundled', true)).toMatchObject({ status: 'ok' })
    }
  })
})
