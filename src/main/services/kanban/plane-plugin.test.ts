import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppError } from '@shared/ipc-error'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PluginService } from '../plugins/plugin-service'
import { APP_ROOT, realPluginService } from '../task-progress/task-progress-test-support'
import { KanbanPluginClient, type KanbanPluginRequest } from './plugin-client'

// The bundled Plane plugin (`plugins/plane/plane_adapter.py`) run as a real
// Python process by a real PluginService over JSON-RPC (spec
// kanban-adapter-interface NEKODE-210 rule 13, Required verification). A
// loopback HTTP server stands in for Plane, so the test needs no network.

const PROJECT = '11111111-2222-3333-4444-555555555555'

let root: string
let plugins: PluginService
let spawned: ReturnType<typeof realPluginService>['spawned']
let client: KanbanPluginClient
let server: Server
let baseUrl: string
/** Responses held back until the test releases them. */
const held: Array<() => void> = []

function json(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}

function plane(request: IncomingMessage, response: ServerResponse): void {
  const path = request.url ?? ''
  if (path.startsWith('/api/v1/users/me/')) {
    // `kanban/test` waits here until the test releases it.
    held.push(() => json(response, { display_name: 'Ada' }))
    return
  }
  if (path.startsWith(`/api/v1/workspaces/ws/projects/${PROJECT}/states/`)) {
    json(response, {
      results: [
        { id: 's2', name: 'Doing', group: 'started', sequence: 2 },
        { id: 's1', name: 'Backlog', group: 'backlog', sequence: 1 },
      ],
    })
    return
  }
  response.writeHead(401)
  response.end()
}

function request(config: Record<string, string>): KanbanPluginRequest {
  return {
    config: {
      PLANE_API_KEY: 'key',
      PLANE_WORKSPACE_SLUG: 'ws',
      PLANE_BASE_URL: baseUrl,
      PLANE_PROJECT_ID: PROJECT,
      ...config,
    },
    project: { root: '/code/demo' },
    params: {},
  }
}

beforeAll(async () => {
  server = createServer(plane)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  root = mkdtempSync(join(tmpdir(), 'nekode-plane-plugin-'))
  const host = realPluginService({
    root,
    bundledDirectories: [join(APP_ROOT, 'plugins', 'plane')],
  })
  plugins = host.plugins
  spawned = host.spawned
  plugins.startAll()
  await plugins.setEnabled('plane', true)
  client = new KanbanPluginClient({ plugins, userDataPath: host.userDataPath, log: vi.fn() })
  await vi.waitFor(() => expect(client.find('plane')?.info.running).toBe(true), {
    timeout: 15_000,
  })
}, 30_000)

afterAll(async () => {
  for (const release of held.splice(0)) release()
  await plugins?.shutdown()
  await new Promise<void>((resolve) => server?.close(() => resolve()))
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('bundled Plane plugin (real Python process)', () => {
  it('initializes with API 3 and lists the kanban section of its manifest', () => {
    expect(client.list().map((source) => source.info)).toEqual([
      expect.objectContaining({
        id: 'plane',
        name: 'Plane (CE)',
        bundled: true,
        enabled: true,
        running: true,
        configSchema: [
          expect.objectContaining({ key: 'PLANE_API_KEY', type: 'secret', required: true }),
          expect.objectContaining({ key: 'PLANE_WORKSPACE_SLUG', required: true }),
          expect.objectContaining({ key: 'PLANE_BASE_URL', default: 'http://localhost' }),
          expect.objectContaining({ key: 'PLANE_PROJECT_ID', required: true }),
        ],
      }),
    ])
  })

  it('answers a later request while an earlier one is still running', async () => {
    const test = client.invoke('plane', 'test', request({}))
    await vi.waitFor(() => expect(held).toHaveLength(1), { timeout: 10_000 })
    await expect(client.invoke('plane', 'listStates', request({}))).resolves.toEqual([
      { id: 's1', name: 'Backlog', group: 'backlog', order: 0 },
      { id: 's2', name: 'Doing', group: 'started', order: 1 },
    ])
    held.shift()?.()
    await expect(test).resolves.toMatchObject({ connected: true, user: 'Ada', stateCount: 2 })
  }, 20_000)

  it('answers a concurrent pair by id and reports data.code errors with their code', async () => {
    const [items, comments] = await Promise.allSettled([
      client.invoke('plane', 'listItems', request({ PLANE_WORKSPACE_SLUG: '' })),
      client.invoke('plane', 'listComments', request({ PLANE_API_KEY: '' })),
    ])
    expect(items).toEqual({
      status: 'rejected',
      reason: new AppError(
        'config',
        'Kanban plugin "plane" (listItems): missing required config: PLANE_WORKSPACE_SLUG',
        'kanban:listItems',
      ),
    })
    expect(comments).toEqual({
      status: 'rejected',
      reason: new AppError(
        'config',
        'Kanban plugin "plane" (listComments): missing required config: PLANE_API_KEY',
        'kanban:listComments',
      ),
    })
    // The stub answers 401 for any other project: Plane's auth failure.
    await expect(
      client.invoke('plane', 'listStates', request({ PLANE_PROJECT_ID: 'other' })),
    ).rejects.toMatchObject({
      code: 'auth',
      message: expect.stringContaining('Kanban plugin "plane" (listStates): '),
    })
  }, 20_000)

  it('stops on shutdown and exit with code 0', async () => {
    const child = spawned.at(-1)?.child
    expect(child?.exitCode).toBeNull()
    const exited = new Promise<number | null>((resolve) => child?.once('exit', resolve))
    await plugins.setEnabled('plane', false)
    await expect(exited).resolves.toBe(0)
  }, 20_000)
})
