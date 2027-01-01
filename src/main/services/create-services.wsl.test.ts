import { accessSync, statSync } from 'node:fs'
import { APP_STATE_KEY, projectShellKey, projectWslShellsKey } from '@shared/ipc-contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isWindowsHost } from '../test-support/host-path'
import { createServices } from './create-services'
import { KanbanService } from './kanban/kanban-service'
import { WSL_DEFAULT_SHELL_SCRIPT, WSL_EXPLICIT_SHELL_SCRIPT } from './ssh/ssh-shell-integration'
import { createNodePty } from './terminal/node-pty-factory'
import { listWslDirectoriesAsync, listWslDistributionsAsync, runWsl } from './terminal/wsl'
import { runWslAsync } from './terminal/wsl-async'

/**
 * Answers each WSL probe dialect: the /etc/shells listing, shell validation and
 * the executable probe behind its `nekode-executable:` marker. An unknown
 * command fails loudly so a changed probe cannot pass unnoticed.
 */
const wslProbeOutput = vi.hoisted(() => (args: readonly string[]): string => {
  if (args[0] === '/bin/cat') return '/bin/bash\n'
  if (args[0] === '/bin/sh') return 'usable'
  if (args[0] === 'bash') return 'nekode-executable:/usr/bin/codex'
  throw new Error(`Unexpected WSL command: ${args[0]}`)
})

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: vi.fn((_file: string, args: string[]) => wslProbeOutput(args.slice(4))),
}))

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  accessSync: vi.fn(),
  statSync: vi.fn(() => ({ isDirectory: () => true })),
}))
vi.mock('./terminal/node-pty-factory', () => ({
  createNodePty: vi.fn(() => ({
    pid: 1,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    onData: () => ({ dispose: vi.fn() }),
    onExit: () => ({ dispose: vi.fn() }),
  })),
}))
vi.mock('./terminal/wsl', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./terminal/wsl')>()),
  listWslDistributionsAsync: vi.fn(async () => ['Ubuntu']),
  listWslDirectoriesAsync: vi.fn(async () => ['/home/user/Project']),
  runWsl: vi.fn((_distribution: string, args: string[]) => wslProbeOutput(args)),
}))
vi.mock('./terminal/wsl-async', () => ({
  runWslAsync: vi.fn(async (_distribution: string, args: string[]) => wslProbeOutput(args)),
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(runWslAsync).mockImplementation(async (_distribution, args) => wslProbeOutput(args))
  vi.mocked(runWsl).mockImplementation((_distribution, args) => wslProbeOutput(args))
})

function setup(path = '\\\\wsl.localhost\\Ubuntu\\home\\user\\Project') {
  const services = createServices({
    dbPath: ':memory:',
    userDataPath: 'D:/scratch',
    openHtmlInBrowser: async () => undefined,
    openExternal: async () => '',
    showInFolder: () => undefined,
    trashItem: async () => undefined,
    pickDirectory: async () => null,
  })
  const project = services.projects.add(path)
  return { services, project }
}

// WSL integration is Windows-only: projects live on \\wsl.localhost UNC paths
// and wsl.exe is the launcher, so this suite runs only on a Windows host.
describe.skipIf(!isWindowsHost)('WSL service wiring', () => {
  it('rolls back a Local agent chat when its selected WSL cannot resolve the project path', async () => {
    const { services, project } = setup('D:/Project')
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      services.state.set(projectShellKey(project.id), 'wsl:Removed')
      const profile = services.agentProfiles.put({
        id: null,
        name: 'Codex',
        command: 'codex "{prompt}"',
      }).profiles[0]
      services.agentProfiles.selectionSet(project.id, {
        selectedIds: [profile.id],
        defaultId: null,
      })
      vi.mocked(runWslAsync).mockRejectedValueOnce(new Error('unavailable'))
      await expect(services.chats.createWithAgent(project.id, profile.id)).rejects.toThrow(
        'Unable to resolve the project directory in WSL distribution "Removed".',
      )
      expect(services.chats.list(project.id)).toEqual([])
      expect(createNodePty).not.toHaveBeenCalled()
    } finally {
      errorLog.mockRestore()
      services.terminals.terminateAll()
      services.closeDatabase?.()
    }
  })

  it('launches a Local agent chat on the host when detection no longer lists its WSL choice', async () => {
    const { services, project } = setup('D:/My Project')
    try {
      services.state.set(projectShellKey(project.id), 'wsl:Removed')
      const profile = services.agentProfiles.put({
        id: null,
        name: 'Codex',
        command: 'codex --flag "{prompt}"',
      }).profiles[0]
      services.agentProfiles.selectionSet(project.id, {
        selectedIds: [profile.id],
        defaultId: null,
      })
      // Detection lists Ubuntu only, so the stored distribution is a stale id.
      await services.terminals.shellDetect(project.id)
      const chat = await services.chats.createWithAgent(project.id, profile.id)
      // Chat name, Environment text and the spawn all read the same fallback.
      expect(chat).toMatchObject({ name: '[PS5] Codex', agentName: 'Codex' })
      expect(createNodePty).toHaveBeenCalledTimes(1)
      expect(vi.mocked(createNodePty).mock.calls[0][0].file).not.toBe('wsl.exe')
      expect(vi.mocked(runWslAsync)).not.toHaveBeenCalled()
    } finally {
      services.terminals.terminateAll()
      services.closeDatabase?.()
    }
  })

  it.each(['new-chat', 'start', 'resume'] as const)(
    'runs a Local project profile in its selected WSL distribution for %s',
    async (mode) => {
      const { services, project } = setup('D:/My Project')
      const readItem = mode === 'start' ? 'getLaunchItem' : 'getItem'
      const item = vi.spyOn(KanbanService.prototype, readItem).mockResolvedValue({
        id: 'item-1',
        ref: 'DEMO-1',
        title: 'Keep argv literal',
        description: 'Line one\n$(literal) & | ; "quotes"',
        stateId: 'started',
        stateName: 'Started',
        stateGroup: 'started',
        priority: 'high',
        assignee: null,
        url: 'https://example.test/DEMO-1',
        updatedAt: null,
      })
      vi.mocked(runWslAsync).mockImplementation(async (_distribution, args) =>
        args[0] === 'wslpath' ? '/mnt/d/My Project\n' : wslProbeOutput(args),
      )
      try {
        services.state.set(projectShellKey(project.id), 'wsl:Ubuntu')
        const profile = services.agentProfiles.put({
          id: null,
          name: 'Codex',
          command: 'codex --flag "{prompt}"',
        }).profiles[0]
        services.agentProfiles.selectionSet(project.id, {
          selectedIds: [profile.id],
          defaultId: null,
        })
        const input = {
          projectId: project.id,
          itemId: 'item-1',
          ref: 'DEMO-1',
          profileId: profile.id,
          attemptId: 'attempt-1',
        }
        const chat =
          mode === 'new-chat'
            ? await services.chats.createWithAgent(project.id, profile.id)
            : (
                await services.kanban.launchTask(
                  mode === 'start'
                    ? { ...input, mode }
                    : { ...input, mode, prompt: 'Resume from demo-1.md\n$(literal)' },
                )
              ).chat
        expect(chat).toMatchObject({ name: '[WSL] Codex', agentName: 'Codex' })
        expect(createNodePty).toHaveBeenCalledTimes(1)
        const { file, args, cwd } = vi.mocked(createNodePty).mock.calls[0][0]
        expect({ file, args, cwd }).toEqual({
          file: 'wsl.exe',
          cwd: project.path,
          args: [
            '--distribution',
            'Ubuntu',
            '--cd',
            '/mnt/d/My Project',
            '--exec',
            'bash',
            '-lc',
            'exec "$@"',
            'bash',
            'codex',
            '--flag',
            ...(mode === 'new-chat' ? [] : [expect.stringContaining('$(literal)')]),
          ],
        })
        // Reattaching after a settings change keeps the original agent process.
        services.state.set(projectShellKey(project.id), 'powershell')
        await services.terminals.create(chat.id, project.path)
        expect(createNodePty).toHaveBeenCalledTimes(1)
      } finally {
        item.mockRestore()
        services.terminals.terminateAll()
        services.closeDatabase?.()
      }
    },
  )

  it('persists the launched agent identity through profile edits and deletion', async () => {
    const { services, project } = setup()
    try {
      const profile = services.agentProfiles.put({
        id: null,
        name: 'Code analysis',
        command: 'claude "{prompt}"',
      }).profiles[0]
      services.agentProfiles.selectionSet(project.id, {
        selectedIds: [profile.id],
        defaultId: null,
      })
      const chat = await services.chats.createWithAgent(project.id, profile.id)
      expect(chat).toMatchObject({ name: '[WSL] Code analysis', agentName: 'Claude' })
      services.agentProfiles.put({
        id: profile.id,
        name: 'New profile name',
        command: 'codex "{prompt}"',
      })
      expect(services.chats.list(project.id)).toEqual([chat])
      services.agentProfiles.selectionSet(project.id, { selectedIds: [], defaultId: null })
      services.agentProfiles.delete(profile.id)
      expect(services.chats.list(project.id)).toEqual([chat])
    } finally {
      services.terminals.terminateAll()
      services.closeDatabase?.()
    }
  })

  it('rejects a terminal whose cwd names another WSL distribution', () => {
    const { services, project } = setup()
    try {
      const chat = services.chats.create(project.id)
      expect(() =>
        services.terminals.create(chat.id, '\\\\wsl.localhost\\Debian\\home\\user\\Project'),
      ).toThrow('A WSL terminal must use its project distribution.')
      expect(createNodePty).not.toHaveBeenCalled()
    } finally {
      services.terminals.terminateAll()
      services.closeDatabase?.()
    }
  })

  it('keeps a WSL project usable for a transport-only call that supplies no cwd', async () => {
    const { services, project } = setup()
    try {
      // R3: a null cwd has no distribution to compare; the guard must not invent one.
      await expect(services.actions.execute('missing-action', project.id, true)).rejects.toThrow(
        'Action not found.',
      )
      expect(createNodePty).not.toHaveBeenCalled()
    } finally {
      services.terminals.terminateAll()
      services.closeDatabase?.()
    }
  })

  it('keeps the WSL parser error for a malformed cwd instead of the distribution message', () => {
    const { services, project } = setup()
    const malformed = '\\\\wsl.localhost\\Ubuntu'
    const parserError =
      'Use an absolute Linux project directory without traversal or empty components.'
    try {
      const chat = services.chats.create(project.id)
      expect(() => services.terminals.create(chat.id, malformed)).toThrow(parserError)
      expect(createNodePty).not.toHaveBeenCalled()
    } finally {
      services.terminals.terminateAll()
      services.closeDatabase?.()
    }
  })

  it('keeps the WSL parser error for a malformed cwd on a Local project', () => {
    const { services, project } = setup('D:/Project')
    const parserError =
      'Use an absolute Linux project directory without traversal or empty components.'
    try {
      const chat = services.chats.create(project.id)
      expect(() => services.terminals.create(chat.id, '\\\\wsl.localhost\\Ubuntu')).toThrow(
        parserError,
      )
      expect(createNodePty).not.toHaveBeenCalled()
    } finally {
      services.terminals.terminateAll()
      services.closeDatabase?.()
    }
  })

  it('lists directories through the asynchronous WSL helper without registering a project', async () => {
    const { services, project } = setup()
    const before = services.projects.list()
    expect(await services.projects.wslDirectories('Ubuntu', '/home/user/')).toEqual([
      '/home/user/Project',
    ])
    expect(listWslDirectoriesAsync).toHaveBeenCalledExactlyOnceWith('Ubuntu', '/home/user/')
    expect(services.projects.list()).toEqual(before)
    expect(before.map((entry) => entry.id)).toEqual([project.id])
  })
  it.each(['chat', 'bottom'] as const)(
    'reattaches a live %s PTY after its saved Linux shell becomes unavailable',
    async (kind) => {
      const { services, project } = setup()
      services.state.set(projectShellKey(project.id), 'custom:/bin/fish')
      const sessionId =
        kind === 'chat' ? services.chats.create(project.id).id : `bottom:${project.id}:tab1`
      try {
        expect(await services.terminals.create(sessionId, project.path)).toBe(sessionId)
        expect(createNodePty).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            file: 'wsl.exe',
            args:
              kind === 'chat'
                ? [
                    '--distribution',
                    'Ubuntu',
                    '--cd',
                    '/home/user/Project',
                    '--exec',
                    'bash',
                    '-lc',
                    WSL_EXPLICIT_SHELL_SCRIPT,
                    'bash',
                    '/bin/fish',
                  ]
                : [
                    '--distribution',
                    'Ubuntu',
                    '--cd',
                    '/home/user/Project',
                    '--exec',
                    'bash',
                    '-lc',
                    'exec "$@"',
                    'bash',
                    '/bin/fish',
                  ],
          }),
        )
        expect(runWslAsync).toHaveBeenCalledWith('Ubuntu', expect.arrayContaining(['/bin/fish']))

        // Models a removed executable or lost execute permission after the PTY started.
        vi.mocked(runWslAsync).mockResolvedValue('')
        vi.mocked(runWslAsync).mockClear()
        expect(await services.terminals.create(sessionId, project.path)).toBe(sessionId)
        expect(runWslAsync).not.toHaveBeenCalled()
        expect(createNodePty).toHaveBeenCalledTimes(1)

        // Existing sessions still enforce their persisted project's distribution.
        expect(() => services.terminals.create(sessionId, 'D:/host')).toThrow(
          /project distribution/,
        )
        expect(() => services.terminals.create(sessionId, '\\\\wsl$\\Debian\\home\\user')).toThrow(
          /project distribution/,
        )
        expect(runWslAsync).not.toHaveBeenCalled()

        const newSessionId =
          kind === 'chat' ? services.chats.create(project.id).id : `bottom:${project.id}:tab2`
        await expect(services.terminals.create(newSessionId, project.path)).rejects.toThrow(
          /Linux shell is unavailable or not executable/,
        )
        expect(runWslAsync).toHaveBeenCalledWith('Ubuntu', expect.arrayContaining(['/bin/fish']))
        expect(createNodePty).toHaveBeenCalledTimes(1)
      } finally {
        services.terminals.terminateAll()
      }
    },
  )

  it('uses project Linux shell settings without reading, probing or pruning host custom shells', async () => {
    const { services, project } = setup()
    services.state.set(APP_STATE_KEY.customShells, JSON.stringify(['D:/removed.exe']))
    services.state.set(projectWslShellsKey(project.id), JSON.stringify(['/bin/fish']))
    vi.mocked(accessSync).mockClear()
    vi.mocked(statSync).mockClear()
    expect((await services.terminals.shellDetect(project.id)).map((entry) => entry.id)).toEqual([
      'default',
      'custom:/bin/bash',
      'custom:/bin/fish',
    ])
    await services.terminals.shellAddCustom('/bin/zsh', project.id)
    expect(services.state.get(APP_STATE_KEY.customShells)).toBe('["D:/removed.exe"]')
    expect(JSON.parse(services.state.get(projectWslShellsKey(project.id)) ?? '[]')).toEqual([
      '/bin/fish',
      '/bin/zsh',
    ])
    expect(accessSync).not.toHaveBeenCalled()
    expect(statSync).not.toHaveBeenCalled()
    expect(listWslDistributionsAsync).not.toHaveBeenCalled()
    expect(
      vi.mocked(runWslAsync).mock.calls.every(([distribution]) => distribution === 'Ubuntu'),
    ).toBe(true)
  })

  it('routes chat and bottom terminals to the persisted distribution and rejects host or other-distro cwd', async () => {
    const { services, project } = setup()
    const chat = services.chats.create(project.id)
    await services.terminals.create(chat.id, project.path)
    await services.terminals.create(`bottom:${project.id}:tab1`, project.path)
    const calls = vi
      .mocked(createNodePty)
      .mock.calls.map(([options]) => ({ file: options.file, args: options.args, cwd: options.cwd }))
    expect(calls).toEqual([
      {
        file: 'wsl.exe',
        args: [
          '--distribution',
          'Ubuntu',
          '--cd',
          '/home/user/Project',
          '--exec',
          '/bin/sh',
          '-c',
          WSL_DEFAULT_SHELL_SCRIPT,
          'nekode',
        ],
        cwd: process.cwd(),
      },
      {
        file: 'wsl.exe',
        args: ['--distribution', 'Ubuntu', '--cd', '/home/user/Project'],
        cwd: process.cwd(),
      },
    ])
    expect(() => services.terminals.create(`bottom:${project.id}:tab2`, 'D:/host')).toThrow(
      /project distribution/,
    )
    expect(() =>
      services.terminals.create(`bottom:${project.id}:tab3`, '\\\\wsl$\\Debian\\home\\user'),
    ).toThrow(/project distribution/)
    expect(createNodePty).toHaveBeenCalledTimes(2)
    services.terminals.terminateAll()
  })
})
