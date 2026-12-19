import type { AgentProfile } from '@shared/ipc-contract'
import { AI_HEADLESS_ERROR, IPC_CHANNEL } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { describe, expect, it, vi } from 'vitest'
import { AI_HEADLESS_TEST_PROMPT, AiHeadlessService } from './ai-headless-service'
import type { HeadlessRunRequest } from './headless-runner'

const headless: AgentProfile = {
  id: 'h',
  name: 'Headless',
  executable: 'claude',
  args: ['{prompt}'],
  headlessArgs: ['-p', '{prompt}'],
}

function harness(profiles: AgentProfile[] = [headless]) {
  const run = vi.fn(async (_request: HeadlessRunRequest) => 'OK\n')
  const libraryGet = vi.fn(() => ({ version: 1 as const, profiles }))
  const service = new AiHeadlessService({
    profiles: { libraryGet },
    projects: { get: (id) => (id === 'p1' ? { path: '/work/p1' } : null) },
    runner: { run },
    homeDir: '/home/me',
  })
  return { service, run, libraryGet }
}

describe('AI profile headless test and runs', () => {
  it('tests the current saved definition locally in the home directory with the fixed prompt', async () => {
    const { service, run, libraryGet } = harness()
    await expect(service.test('h')).resolves.toEqual({ text: 'OK\n' })
    expect(libraryGet).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: headless,
        prompt: AI_HEADLESS_TEST_PROMPT,
        cwd: '/home/me',
        channel: IPC_CHANNEL.agentProfilesTestHeadless,
      }),
    )
  })

  it('refuses an unknown profile with a typed error and runs nothing', async () => {
    const { service, run } = harness()
    const error = await service.test('missing').catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).detail).toBe(AI_HEADLESS_ERROR.profileNotFound)
    expect(run).not.toHaveBeenCalled()
  })

  it('runs in the project directory and refuses a missing project', async () => {
    const { service, run } = harness()
    await service.run('p1', headless, 'prompt', 'test:channel')
    expect(run.mock.calls[0][0].cwd).toBe('/work/p1')
    const error = await service.run('gone', headless, 'prompt', 'test:channel').catch((e) => e)
    expect((error as AppError).detail).toBe(AI_HEADLESS_ERROR.projectNotFound)
    expect(run).toHaveBeenCalledOnce()
  })

  it('shutdown aborts every run in flight; a caller signal also reaches the runner', async () => {
    const { service, run } = harness()
    const seen: AbortSignal[] = []
    run.mockImplementation(
      (request) =>
        new Promise((_resolve, reject) => {
          seen.push(request.signal as AbortSignal)
          request.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    const caller = new AbortController()
    const first = service.run(null, headless, 'a', 'c').catch(() => 'stopped')
    const second = service.run(null, headless, 'b', 'c', caller.signal).catch(() => 'stopped')
    caller.abort()
    expect(seen[1].aborted).toBe(true)
    expect(seen[0].aborted).toBe(false)
    service.shutdown()
    expect(seen[0].aborted).toBe(true)
    await expect(Promise.all([first, second])).resolves.toEqual(['stopped', 'stopped'])
  })
})
