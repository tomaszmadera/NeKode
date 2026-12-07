import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  bundledPluginDirectories,
  configValueProblem,
  discoverPlugins,
  ManifestError,
  parsePluginManifest,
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
    const dir = writeManifest(join(bundled, 'future'), manifest({ id: 'future', apiVersion: 4 }))
    const [plugin] = discoverPlugins(user, [dir])
    expect(plugin.status).toBe('incompatible')
    expect(plugin.error).toBe('Requires plugin API 4; NeKode supports 1, 2, 3')
    expect(plugin.manifest).toBeNull()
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
    expect(bundledPluginDirectories(true, '/app', '/res')).toEqual([
      join('/res', 'plugins', 'docker'),
      join('/res', 'plugins', 'quick-notes'),
    ])
    expect(bundledPluginDirectories(false, '/app', '/res')).toEqual([
      join('/app', 'plugins', 'docker'),
      join('/app', 'plugins', 'quick-notes'),
    ])
  })
})
