import { join } from 'node:path'
import type { UsageAdapter, UsageAdapterAction } from '@shared/contracts/usage-contract'
import { AppError } from '@shared/ipc-error'
import { expect, vi } from 'vitest'
import { APP_ROOT, realPluginService } from '../task-progress/task-progress-test-support'
import {
  type UsageAdapterResult,
  UsagePluginClient,
  type UsageReadOptions,
  type UsageSources,
} from './plugin-client'

// Usage service tests replace the plugin client (src/main/services/usage/plugin-client.ts) with
// this fake: a registry of usage plugin entries as `UsagePluginClient.list` returns them, and a
// `read` that each test scripts with `vi.spyOn`. Client behaviour itself is covered by
// plugin-client.test.ts and the real-process tests of the bundled plugins.

/** One enabled, running usage plugin entry; `entry` overrides any field. */
export function usagePlugin(entry: Partial<UsageAdapter> & { id: string }): UsageAdapter {
  return {
    name: entry.id,
    protocolVersion: 3,
    invocation: { command: 'node', args: ['index.cjs'] },
    sourceKind: 'api',
    capabilities: ['window'],
    minimumRefreshSeconds: 60,
    configSchema: [],
    enabled: true,
    running: true,
    ...entry,
  }
}

/** The plugin list shared by every fake of one fixture, so a restarted service sees it too. */
export class UsagePluginRegistry {
  readonly entries: UsageAdapter[] = []

  /** Adds an entry or replaces the one with the same id. */
  register(entry: UsageAdapter): void {
    const index = this.entries.findIndex((known) => known.id === entry.id)
    if (index < 0) this.entries.push(entry)
    else this.entries[index] = entry
  }

  remove(id: string): void {
    const index = this.entries.findIndex((known) => known.id === id)
    if (index >= 0) this.entries.splice(index, 1)
  }
}

export class FakeUsageSources implements UsageSources {
  constructor(readonly registry: UsagePluginRegistry) {}

  list(): UsageAdapter[] {
    return structuredClone(this.registry.entries)
  }

  missingError(adapterId: string): AppError {
    return new AppError('config', `Usage plugin "${adapterId}" is not installed.`)
  }

  read(
    _adapter: UsageAdapter,
    _config: Record<string, string | boolean>,
    _connectionId: string,
    _signal: AbortSignal,
    _action?: UsageAdapterAction,
    _options?: UsageReadOptions,
  ): Promise<UsageAdapterResult> {
    return Promise.reject(new Error('FakeUsageSources.read is not scripted in this test.'))
  }
}

/** The checked-in bundled usage plugins, run from source as packaging copies them. */
export const BUNDLED_USAGE_PLUGIN_DIRECTORIES = ['usage-claude', 'usage-codex', 'usage-quota'].map(
  (name) => join(APP_ROOT, 'plugins', name),
)

/**
 * A real PluginService over the bundled usage plugins with `enable` enabled and running, and a
 * real UsagePluginClient over it. The plugin processes inherit this process's environment when
 * they start, so set any test seam (for example NEKODE_USAGE_TEST_BASE_URL) before calling this.
 */
export async function realUsagePlugins(root: string, enable: string[]) {
  const host = realPluginService({ root, bundledDirectories: BUNDLED_USAGE_PLUGIN_DIRECTORIES })
  host.plugins.startAll()
  const client = new UsagePluginClient({ plugins: host.plugins, userDataPath: host.userDataPath })
  for (const id of enable) await host.plugins.setEnabled(id, true)
  await vi.waitFor(
    () =>
      expect(
        client
          .list()
          .filter((entry) => entry.running)
          .map((entry) => entry.id)
          .sort(),
      ).toEqual([...enable].sort()),
    { timeout: 15_000 },
  )
  const adapter = (id: string): UsageAdapter => {
    const found = client.list().find((entry) => entry.id === id)
    if (found === undefined) throw new Error(`no usage plugin ${id}`)
    return found
  }
  return { ...host, client, adapter }
}
