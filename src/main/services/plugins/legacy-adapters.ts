import { type Dirent, existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LegacyUserAdapterNotice, PluginCapability } from '@shared/contracts/plugins-contract'

export type LegacyAdapterManifestFile = 'usage-adapter.json' | 'adapter.json'

const LEGACY_MANIFEST_FILES: readonly LegacyAdapterManifestFile[] = [
  'usage-adapter.json',
  'adapter.json',
]

const LEGACY_DOMAIN_DIRS: ReadonlyArray<{
  domain: PluginCapability
  dirName: string
  manifestFile: LegacyAdapterManifestFile
}> = [
  { domain: 'usage', dirName: 'usage-adapters', manifestFile: 'usage-adapter.json' },
  { domain: 'kanban', dirName: 'kanban-adapters', manifestFile: 'adapter.json' },
  { domain: 'task-progress', dirName: 'task-progress-adapters', manifestFile: 'adapter.json' },
]

const MAX_SCAN_ENTRIES = 100
const MAX_LEGACY_MANIFEST_BYTES = 64 * 1024

/** Returns the legacy manifest filename in `directory`, or null when absent. */
export function detectLegacyAdapterManifest(directory: string): LegacyAdapterManifestFile | null {
  for (const filename of LEGACY_MANIFEST_FILES) {
    if (existsSync(join(directory, filename))) return filename
  }
  return null
}

/** Explicit migration message shown when a legacy one-shot adapter is detected (NEKODE-208). */
export function legacyAdapterMigrationMessage(
  manifestFile: LegacyAdapterManifestFile,
  domain?: PluginCapability,
): string {
  const domainHint = domain ? ` (${domain})` : ''
  return `Legacy adapter manifest "${manifestFile}"${domainHint} is not supported by the plugin system. Migrate it to a plugin.json manifest using JSON-RPC 2.0 over stdio (see docs/features/plugin-system/authoring.md).`
}

function readLegacyIdentity(filePath: string, fallback: string): { id: string; name: string } {
  try {
    const raw = readFileSync(filePath)
    if (raw.length > MAX_LEGACY_MANIFEST_BYTES) return { id: fallback, name: fallback }
    const parsed: unknown = JSON.parse(raw.toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return { id: fallback, name: fallback }
    const record = parsed as Record<string, unknown>
    const id =
      typeof record.id === 'string' && record.id.trim().length > 0
        ? record.id.trim().slice(0, 80)
        : fallback
    const name =
      typeof record.name === 'string' && record.name.trim().length > 0
        ? record.name.trim().slice(0, 80)
        : id
    return { id, name }
  } catch {
    return { id: fallback, name: fallback }
  }
}

/**
 * Scans `<userData>/{usage,kanban,task-progress}-adapters` one level deep for
 * user-installed legacy adapters so Settings can surface explicit migration notices.
 */
export function scanLegacyUserAdapters(userDataPath: string): LegacyUserAdapterNotice[] {
  const notices: LegacyUserAdapterNotice[] = []
  for (const { domain, dirName, manifestFile } of LEGACY_DOMAIN_DIRS) {
    const root = join(userDataPath, dirName)
    if (!existsSync(root)) continue
    let entries: Dirent[]
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    const dirs = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, MAX_SCAN_ENTRIES)
    for (const entry of dirs) {
      const directory = join(root, entry.name)
      const manifestPath = join(directory, manifestFile)
      if (!existsSync(manifestPath)) continue
      const { id, name } = readLegacyIdentity(manifestPath, entry.name)
      notices.push({
        domain,
        id,
        name,
        directory,
        manifestFile,
        message: legacyAdapterMigrationMessage(manifestFile, domain),
      })
    }
  }
  return notices
}
