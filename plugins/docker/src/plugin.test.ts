import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HostError } from '../../shared/rpc'
import { PS_FORMAT, type View } from './docker'
import { DockerPlugin, type ExecResult } from './plugin'

const PS = (state = 'running') =>
  `${JSON.stringify({ id: 'c1', names: 'web', image: 'nginx', state, status: 'Up', ports: '', project: 'app' })}\n`

interface Call {
  args: string[]
  environment: string
  resolve(result: ExecResult): void
  reject(error: Error): void
}

function setup(config: Record<string, unknown> = {}, visible = true) {
  const calls: Call[] = []
  const views: View[] = []
  const errors: Array<string | null> = []
  const plugin = new DockerPlugin({
    exec: (request) =>
      new Promise((resolve, reject) =>
        calls.push({ args: request.args, environment: request.environment, resolve, reject }),
      ),
    publish: (view) => views.push(view),
    statusError: (message) => errors.push(message),
  })
  plugin.initialize({ refreshSeconds: 5, ...config }, visible)
  return { plugin, calls, views, errors }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('DockerPlugin reading', () => {
  it('reads only after initialized, then every refreshSeconds, one read at a time', async () => {
    const { plugin, calls, views } = setup({ source: 'wsl:Ubuntu' })
    expect(calls).toHaveLength(0)
    plugin.start()
    expect(calls).toHaveLength(1)
    expect(calls[0].environment).toBe('wsl:Ubuntu')
    expect(calls[0].args).toEqual(['ps', '--all', '--no-trunc', '--format', PS_FORMAT])
    // No new read while one runs.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(calls).toHaveLength(1)
    calls[0].resolve({ exitCode: 0, stdout: PS(), stderr: '' })
    await settle()
    expect(views.at(-1)?.summary).toEqual({
      text: 'Docker 1/1',
      tone: 'ok',
      short: '1/1 running',
    })
    await vi.advanceTimersByTimeAsync(4999)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(2)
  })

  it('stops reading while hidden and reads at once when visible again', async () => {
    const { plugin, calls } = setup()
    plugin.start()
    calls[0].resolve({ exitCode: 0, stdout: PS(), stderr: '' })
    await settle()
    plugin.setVisible(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(1)
    plugin.setVisible(true)
    expect(calls).toHaveLength(2)
  })

  it('reports context with host as a configuration error and reads nothing', async () => {
    const { plugin, calls, views, errors } = setup({ context: 'a', host: 'tcp://b:2375' })
    plugin.start()
    expect(calls).toHaveLength(0)
    expect(errors.at(-1)).toBe('Set either Docker context or Docker host, not both.')
    expect(views.at(-1)).toEqual({
      summary: { text: 'Docker unavailable', tone: 'error', short: 'Unavailable' },
      notice: { text: 'Set either Docker context or Docker host, not both.', tone: 'error' },
      sections: [],
      emptyText: 'Change it in App Settings, Plugins.',
    })
    plugin.setConfig({ context: 'a' })
    expect(errors.at(-1)).toBeNull()
    expect(calls[0].args.slice(0, 2)).toEqual(['--context', 'a'])
  })

  it('shows Docker unavailable with the reason and recovers on the next read', async () => {
    const { plugin, calls, views } = setup()
    plugin.start()
    calls[0].resolve({
      exitCode: 1,
      stdout: '',
      stderr: 'Cannot connect to the Docker daemon at unix:///x. Is the docker daemon running?',
    })
    await settle()
    expect(views.at(-1)).toEqual({
      summary: { text: 'Docker unavailable', tone: 'neutral', short: 'Unavailable' },
      notice: { text: 'Docker daemon is not running', tone: 'neutral' },
      sections: [],
      emptyText: 'Start Docker. The list loads by itself.',
    })
    await vi.advanceTimersByTimeAsync(5000)
    calls[1].resolve({ exitCode: 0, stdout: PS(), stderr: '' })
    await settle()
    expect(views.at(-1)?.sections).toHaveLength(1)
  })

  it('reports a missing CLI from the host error reason', async () => {
    const { plugin, calls, views } = setup()
    plugin.start()
    calls[0].reject(
      new HostError('Command not found: docker', -32000, {
        code: 'exec_failed',
        reason: 'not_found',
      }),
    )
    await settle()
    expect(views.at(-1)?.notice?.text).toBe('Docker CLI not found')
  })

  it('keeps the last list with a warning notice on other failures', async () => {
    const { plugin, calls, views } = setup()
    plugin.start()
    calls[0].resolve({ exitCode: 0, stdout: PS(), stderr: '' })
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    calls[1].reject(new HostError('timed out', -32001, { code: 'timeout' }))
    await settle()
    expect(views.at(-1)?.sections).toHaveLength(1)
    expect(views.at(-1)?.notice).toEqual({ text: 'Last refresh failed: timeout', tone: 'warning' })
  })
})

describe('DockerPlugin actions', () => {
  async function running() {
    const context = setup()
    context.plugin.start()
    context.calls[0].resolve({ exitCode: 0, stdout: PS(), stderr: '' })
    await settle()
    return context
  }

  it('runs the action and reads at once after success', async () => {
    const { plugin, calls } = await running()
    const done = plugin.invoke('stop', 'c1')
    expect(calls[1].args).toEqual(['stop', 'c1'])
    calls[1].resolve({ exitCode: 0, stdout: '', stderr: '' })
    await done
    expect(calls[2].args[0]).toBe('ps')
  })

  it('returns the Docker error text shortened to 200 characters', async () => {
    const { plugin, calls } = await running()
    const done = plugin.invoke('restart-all', 'project:app')
    expect(calls[1].args).toEqual(['restart', 'c1'])
    calls[1].resolve({ exitCode: 1, stdout: '', stderr: `Error: ${'x'.repeat(400)}` })
    const error = (await done.catch((e: unknown) => e)) as Error
    expect(error.message.length).toBe(200)
    expect(error.message.startsWith('Error: xxx')).toBe(true)
  })
})
