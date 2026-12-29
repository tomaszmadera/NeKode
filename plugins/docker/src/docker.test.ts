import { describe, expect, it } from 'vitest'
import {
  actionCommand,
  type Container,
  containerStatus,
  containersView,
  dockerArgs,
  filterContainers,
  groupContainers,
  PS_FORMAT,
  parseConfig,
  parsePorts,
  parsePs,
  REASON_CLI_MISSING,
  REASON_DAEMON_DOWN,
  REASON_PERMISSION,
  sectionId,
  summary,
  unavailableReason,
  unavailableView,
} from './docker'

const line = (overrides: Record<string, string>) =>
  JSON.stringify({
    id: 'a'.repeat(64),
    names: 'web-1',
    image: 'nginx',
    state: 'running',
    status: 'Up 2 hours',
    ports: '',
    project: '',
    ...overrides,
  })

const container = (overrides: Partial<Container>): Container => ({
  id: 'c1',
  name: 'web',
  image: 'nginx',
  state: 'running',
  status: 'Up',
  ports: [],
  project: null,
  ...overrides,
})

const config = parseConfig({})

describe('docker ps parsing', () => {
  it('reads one JSON object per line with the compose project from its own field', () => {
    const [parsed] = parsePs(
      `${line({ project: 'csk', ports: '0.0.0.0:6603->3306/tcp, [::]:6603->3306/tcp' })}\n`,
    )
    expect(parsed).toEqual({
      id: 'a'.repeat(64),
      name: 'web-1',
      image: 'nginx',
      state: 'running',
      status: 'Up 2 hours',
      ports: [6603],
      project: 'csk',
    })
  })

  it('falls back to the short id without a name and rejects malformed lines', () => {
    expect(parsePs(line({ names: '' }))[0].name).toBe('a'.repeat(12))
    expect(() => parsePs('{oops')).toThrow()
    expect(() => parsePs(line({ id: '' }))).toThrow('without an id')
  })

  it('asks Docker for the compose label as a template field, not the joined Labels string', () => {
    expect(PS_FORMAT).toContain('{{json (.Label "com.docker.compose.project")}}')
    expect(PS_FORMAT).not.toContain('.Labels')
  })
})

describe('ports', () => {
  it('keeps published TCP host ports once, skipping exposed-only and UDP ports', () => {
    expect(parsePorts('9000/tcp, 9010/tcp')).toEqual([])
    expect(parsePorts('0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 127.0.0.1:5173->5173/tcp')).toEqual(
      [5173, 8080],
    )
    expect(parsePorts('0.0.0.0:53->53/udp')).toEqual([])
    expect(parsePorts('0.0.0.0:8000-8002->8000-8002/tcp')).toEqual([8000, 8001, 8002])
  })
})

describe('grouping, filter, summary, status', () => {
  const list = [
    container({ id: 's1', name: 'solo', project: null, state: 'exited' }),
    container({ id: 'b1', name: 'db', project: 'beta' }),
    container({ id: 'a2', name: 'web', project: 'alpha' }),
    container({ id: 'a1', name: 'api', project: 'alpha', image: 'node' }),
  ]

  it('groups by compose project sorted by name with Standalone last', () => {
    expect(groupContainers(list).map((g) => [g.project, g.containers.map((c) => c.name)])).toEqual([
      ['alpha', ['api', 'web']],
      ['beta', ['db']],
      [null, ['solo']],
    ])
  })

  it('filters by name, image or project ignoring case', () => {
    expect(filterContainers(list, 'NODE').map((c) => c.id)).toEqual(['a1'])
    expect(filterContainers(list, 'alp').map((c) => c.id)).toEqual(['a2', 'a1'])
    expect(filterContainers(list, 'solo').map((c) => c.id)).toEqual(['s1'])
  })

  it('summarizes running over total and flags unhealthy containers (plugin-docker.unhealthy, plugin-docker.window)', () => {
    expect(summary(list)).toEqual({
      text: 'Docker 3/4',
      tone: 'neutral',
      short: '3/4 running',
    })
    expect(summary(list.slice(1))).toEqual({
      text: 'Docker 3/3',
      tone: 'ok',
      short: '3/3 running',
    })
    expect(summary([])).toEqual({
      text: 'Docker 0',
      tone: 'neutral',
      short: '0 containers',
    })
    expect(
      summary([
        ...list.slice(1, 3),
        container({ id: 'u1', name: 'bad', status: 'Up 5 minutes (unhealthy)' }),
      ]),
    ).toEqual({
      text: 'Docker 3/3',
      tone: 'warning',
      tooltip: '1 unhealthy',
      short: '3/3 running',
    })
  })

  it('maps states to tones', () => {
    expect(containerStatus(container({ status: 'Up 1 hour (healthy)' }))).toEqual({
      label: 'running (healthy)',
      tone: 'ok',
    })
    expect(containerStatus(container({ status: 'Up (unhealthy)' })).tone).toBe('warning')
    expect(containerStatus(container({ state: 'restarting' })).tone).toBe('warning')
    expect(containerStatus(container({ state: 'paused' })).tone).toBe('warning')
    expect(containerStatus(container({ state: 'exited' })).tone).toBe('neutral')
  })

  it('builds sections with item and group actions and port badges', () => {
    const view = containersView(
      [...list, container({ id: 'p1', name: 'proxy', project: 'beta', ports: [8080] })],
      { ...config, filter: '' },
    )
    expect(view.sections.map((s) => [s.id, s.title])).toEqual([
      ['project:alpha', 'alpha'],
      ['project:beta', 'beta'],
      ['standalone', 'Standalone'],
    ])
    expect(view.sections[0].actions?.map((a) => a.label)).toEqual([
      'Start all',
      'Stop all',
      'Restart all',
    ])
    expect(view.sections[2].actions).toBeUndefined()
    const proxy = view.sections[1].items.find((i) => i.id === 'p1')
    expect(proxy?.badges).toEqual([{ label: '8080', href: 'http://localhost:8080' }])
    expect(proxy?.actions?.map((a) => a.id)).toEqual(['stop', 'restart'])
    expect(view.sections[2].items[0].actions?.map((a) => a.id)).toEqual(['start'])
    expect(view.sections[2].items[0].subtitle).toBe('nginx - Up')
  })
})

describe('unavailable reasons', () => {
  it('recognizes missing CLI, stopped daemon and socket permission', () => {
    expect(
      unavailableReason(
        'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
      ),
    ).toBe(REASON_DAEMON_DOWN)
    expect(
      unavailableReason(
        'failed to connect to the docker API at unix:///x; check if the daemon is running',
      ),
    ).toBe(REASON_DAEMON_DOWN)
    expect(
      unavailableReason(
        'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock',
      ),
    ).toBe(REASON_PERMISSION)
    expect(unavailableReason('execvpe(docker) failed: No such file or directory')).toBe(
      REASON_CLI_MISSING,
    )
    expect(unavailableReason('Error response from daemon: something else')).toBeNull()
  })

  it('includes an actionable recovery sentence in unavailable views (plugin-docker.unavailable)', () => {
    expect(unavailableView(REASON_CLI_MISSING)).toEqual({
      summary: { text: 'Docker unavailable', tone: 'neutral', short: 'Unavailable' },
      notice: { text: REASON_CLI_MISSING, tone: 'neutral' },
      sections: [],
      emptyText: 'Install Docker or add it to PATH. The list loads by itself.',
    })
    expect(unavailableView(REASON_DAEMON_DOWN).emptyText).toBe(
      'Start Docker. The list loads by itself.',
    )
    expect(unavailableView(REASON_PERMISSION).emptyText).toBe(
      'Add your user to the docker group and sign in again.',
    )
  })
})

describe('actions', () => {
  const list = [
    container({ id: 'a1', name: 'api', project: 'alpha' }),
    container({ id: 'a2', name: 'web', project: 'alpha' }),
    container({ id: 's1', name: 'solo' }),
  ]

  it('maps item and group actions to docker commands over filtered containers', () => {
    expect(actionCommand('stop', 'a1', list, config)).toEqual(['stop', 'a1'])
    expect(actionCommand('restart-all', 'project:alpha', list, config)).toEqual([
      'restart',
      'a1',
      'a2',
    ])
    expect(actionCommand('stop-all', 'project:alpha', list, { ...config, filter: 'web' })).toEqual([
      'stop',
      'a2',
    ])
    expect(() => actionCommand('stop', 'gone', list, config)).toThrow('no longer listed')
    expect(() => actionCommand('rm', 'a1', list, config)).toThrow('Unknown action')
  })

  it('derives a valid unique section id from any compose project name', () => {
    const names = ['my app', 'a:b', 'x'.repeat(200), 'zażółć', 'my-app']
    const odd = names.map((name, i) => container({ id: `o${i}`, name: `c${i}`, project: name }))
    const ids = containersView(odd, { ...config, filter: '' }).sections.map((s) => s.id)
    expect(new Set(ids).size).toBe(names.length)
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9._:-]{1,128}$/)
    expect(sectionId('my-app')).toBe('project:my-app')
    expect(sectionId('my app')).toMatch(/^project-hash:[0-9a-f]{32}$/)
    expect(actionCommand('stop-all', sectionId('my app'), odd, config)).toEqual(['stop', 'o0'])
  })

  it('adds the context or host flag', () => {
    expect(dockerArgs({ ...config, context: 'remote' }, ['ps'])).toEqual([
      '--context',
      'remote',
      'ps',
    ])
    expect(dockerArgs({ ...config, host: 'tcp://h:2375' }, ['ps'])).toEqual([
      '--host',
      'tcp://h:2375',
      'ps',
    ])
  })
})
