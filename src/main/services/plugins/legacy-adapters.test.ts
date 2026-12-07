import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  detectLegacyAdapterManifest,
  legacyAdapterMigrationMessage,
  scanLegacyUserAdapters,
} from './legacy-adapters'

describe('legacy-adapters', () => {
  let root: string | null = null
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = null
  })

  it('detects legacy manifest files in a directory', () => {
    root = mkdtempSync(join(tmpdir(), 'nekode-legacy-'))
    const usageDir = join(root, 'u')
    const kanbanDir = join(root, 'k')
    const emptyDir = join(root, 'e')
    mkdirSync(usageDir, { recursive: true })
    mkdirSync(kanbanDir, { recursive: true })
    mkdirSync(emptyDir, { recursive: true })
    writeFileSync(join(usageDir, 'usage-adapter.json'), '{}')
    writeFileSync(join(kanbanDir, 'adapter.json'), '{}')

    expect(detectLegacyAdapterManifest(usageDir)).toBe('usage-adapter.json')
    expect(detectLegacyAdapterManifest(kanbanDir)).toBe('adapter.json')
    expect(detectLegacyAdapterManifest(emptyDir)).toBeNull()
  })

  it('scans usage, kanban and task-progress user directories and skips dot folders', () => {
    root = mkdtempSync(join(tmpdir(), 'nekode-legacy-scan-'))
    const usageDir = join(root, 'usage-adapters', 'custom-usage')
    const kanbanDir = join(root, 'kanban-adapters', 'plane-custom')
    const tpDir = join(root, 'task-progress-adapters', 'broken-json')
    const hiddenDir = join(root, 'usage-adapters', '.staging')
    for (const dir of [usageDir, kanbanDir, tpDir, hiddenDir]) mkdirSync(dir, { recursive: true })

    writeFileSync(
      join(usageDir, 'usage-adapter.json'),
      JSON.stringify({ id: 'my-usage', name: 'My Usage' }),
    )
    writeFileSync(join(kanbanDir, 'adapter.json'), JSON.stringify({ id: 'my-plane' }))
    writeFileSync(join(tpDir, 'adapter.json'), '{not-json')
    writeFileSync(join(hiddenDir, 'usage-adapter.json'), '{}')

    const notices = scanLegacyUserAdapters(root)
    expect(notices).toHaveLength(3)
    expect(notices[0]).toEqual({
      domain: 'usage',
      id: 'my-usage',
      name: 'My Usage',
      directory: usageDir,
      manifestFile: 'usage-adapter.json',
      message: legacyAdapterMigrationMessage('usage-adapter.json', 'usage'),
    })
    expect(notices[1]).toMatchObject({
      domain: 'kanban',
      id: 'my-plane',
      name: 'my-plane',
      manifestFile: 'adapter.json',
    })
    expect(notices[2]).toMatchObject({
      domain: 'task-progress',
      id: 'broken-json',
      name: 'broken-json',
      manifestFile: 'adapter.json',
    })
    expect(notices[0].message).toContain('plugin.json')
    expect(notices[0].message).toContain('authoring.md')
  })
})
