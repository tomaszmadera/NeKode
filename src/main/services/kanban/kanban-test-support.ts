import { AppError } from '@shared/ipc-error'
import { vi } from 'vitest'
import type {
  KanbanAction,
  KanbanPluginRequest,
  KanbanPluginSource,
  KanbanSources,
} from './plugin-client'

// In-memory Kanban plugin sources for KanbanService tests. `invoke` is a spy
// standing in for the plugin request; KanbanPluginClient has its own tests
// over a real PluginService.

export type InvokeSpy = ReturnType<
  typeof vi.fn<
    (adapterId: string, action: KanbanAction, request: KanbanPluginRequest) => Promise<unknown>
  >
>

export interface FakeKanbanSources extends KanbanSources {
  list: ReturnType<typeof vi.fn<() => KanbanPluginSource[]>>
  invoke: InvokeSpy
}

export function fakeKanbanSources(
  sources: KanbanPluginSource[] = [],
  invoke: (
    adapterId: string,
    action: KanbanAction,
    request: KanbanPluginRequest,
  ) => Promise<unknown> = async () => {
    throw new Error('the Kanban plugin must not be invoked')
  },
): FakeKanbanSources {
  return {
    list: vi.fn(() => sources),
    find: (adapterId) => sources.find((source) => source.info.id === adapterId) ?? null,
    missingError: (adapterId, channel) =>
      new AppError('not_found', `Kanban plugin "${adapterId}" is not installed.`, channel),
    invoke: vi.fn(invoke),
  }
}

/** An enabled, running plugin source with the given fields. */
export function pluginSource(
  id: string,
  name: string,
  options: Partial<Omit<KanbanPluginSource, 'info'>> & {
    configSchema?: KanbanPluginSource['info']['configSchema']
  } = {},
): KanbanPluginSource {
  const { configSchema = [], directory = `plugins/${id}`, ...rest } = options
  return {
    info: { id, name, configSchema, enabled: true, running: true },
    directory,
    ...rest,
  }
}
