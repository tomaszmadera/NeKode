import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ACTION_FILE_DEBOUNCE_MS,
  ACTION_FILE_POLL_MS,
  type ActionFileProject,
  ActionFileWatcher,
  type ActionFileWatchFactory,
} from './action-file-watcher'

// project-actions-file spec Behaviour 18-21: debounce, polling for WSL and
// watch failure, start and stop with projects.

interface FakeWatch {
  path: string
  onChange: (filename: string | null) => void
  onError: (error: Error) => void
  closed: boolean
}

function enoent(): Error {
  return Object.assign(new Error('no such directory'), { code: 'ENOENT' })
}

function harness(initial: ActionFileProject[], options: { missing?: Set<string> } = {}) {
  let projects = initial
  const watches: FakeWatch[] = []
  const failing = new Set<string>()
  const missing = options.missing ?? new Set<string>()
  const watch: ActionFileWatchFactory = (path, onChange, onError) => {
    if (failing.has(path)) throw new Error(`watch refused: ${path}`)
    if (missing.has(path)) throw enoent()
    const entry: FakeWatch = { path, onChange, onError, closed: false }
    watches.push(entry)
    return {
      close: () => {
        entry.closed = true
      },
    }
  }
  const signatures = new Map<string, string>()
  const signature = vi.fn(async (path: string) => signatures.get(path) ?? 'absent')
  const emit = vi.fn()
  const log = vi.fn()
  const watcher = new ActionFileWatcher({
    projects: () => projects,
    emit,
    watch,
    signature,
    log,
  })
  const open = (path: string) => watches.filter((entry) => entry.path === path && !entry.closed)
  return {
    watcher,
    emit,
    log,
    signature,
    signatures,
    failing,
    missing,
    watches,
    open,
    setProjects: (next: ActionFileProject[]) => {
      projects = next
    },
  }
}

const local: ActionFileProject = { id: 'p1', root: '/repo/one', environment: 'local' }
const wsl: ActionFileProject = {
  id: 'p2',
  root: '\\\\wsl.localhost\\Ubuntu\\home\\me\\two',
  environment: 'wsl',
}
const wslFile = '//wsl.localhost/Ubuntu/home/me/two/.nekode/actions.json'

describe('ActionFileWatcher', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('debounces bursts of file events into one actions:changed after 300 ms', () => {
    const h = harness([local])
    h.watcher.start()
    const [dir] = h.open('/repo/one/.nekode')
    dir.onChange('actions.json.123.tmp')
    dir.onChange('actions.json')
    vi.advanceTimersByTime(ACTION_FILE_DEBOUNCE_MS - 1)
    dir.onChange('actions.json')
    vi.advanceTimersByTime(ACTION_FILE_DEBOUNCE_MS - 1)
    expect(h.emit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(h.emit).toHaveBeenCalledExactlyOnceWith('p1')
  })

  it('ignores other entries of .nekode and of the project root', () => {
    const h = harness([local])
    h.watcher.start()
    h.open('/repo/one/.nekode')[0].onChange('tasks.json')
    h.open('/repo/one')[0].onChange('README.md')
    vi.advanceTimersByTime(ACTION_FILE_DEBOUNCE_MS * 2)
    expect(h.emit).not.toHaveBeenCalled()
  })

  it('starts watching .nekode when it appears in the root and announces it', () => {
    const missing = new Set(['/repo/one/.nekode'])
    const h = harness([local], { missing })
    h.watcher.start()
    expect(h.open('/repo/one/.nekode')).toHaveLength(0)
    expect(h.log).not.toHaveBeenCalled()
    missing.clear()
    h.open('/repo/one')[0].onChange('.nekode')
    vi.advanceTimersByTime(ACTION_FILE_DEBOUNCE_MS)
    expect(h.emit).toHaveBeenCalledExactlyOnceWith('p1')
    h.open('/repo/one/.nekode')[0].onChange('actions.json')
    vi.advanceTimersByTime(ACTION_FILE_DEBOUNCE_MS)
    expect(h.emit).toHaveBeenCalledTimes(2)
    // Local projects that watch do not poll.
    expect(h.signature).not.toHaveBeenCalled()
  })

  it('never watches a WSL project and polls mtime and size every 10 s', async () => {
    const h = harness([wsl])
    h.signatures.set(wslFile, '100:20')
    h.watcher.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.watches).toHaveLength(0)
    expect(h.signature).toHaveBeenCalledWith(wslFile)
    // The first signature is the baseline: nothing is announced.
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS)
    expect(h.emit).not.toHaveBeenCalled()
    h.signatures.set(wslFile, '200:21')
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS - 1)
    expect(h.emit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(h.emit).toHaveBeenCalledExactlyOnceWith('p2')
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS)
    expect(h.emit).toHaveBeenCalledTimes(1)
    h.signatures.delete(wslFile)
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS)
    expect(h.emit).toHaveBeenCalledTimes(2)
  })

  it('polls a local project whose watch cannot start and logs it once', async () => {
    const h = harness([local])
    h.failing.add('/repo/one')
    h.watcher.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.log).toHaveBeenCalledTimes(1)
    expect(h.log.mock.calls[0][0]).toContain('polling every 10 s')
    h.signatures.set('/repo/one/.nekode/actions.json', '1:2')
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS)
    expect(h.emit).toHaveBeenCalledExactlyOnceWith('p1')
    // Removed and added again, the failure is not logged a second time.
    h.setProjects([])
    h.watcher.sync()
    h.setProjects([local])
    h.watcher.sync()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.log).toHaveBeenCalledTimes(1)
  })

  it('switches to polling when the root watch reports an error', async () => {
    const h = harness([local])
    h.watcher.start()
    h.open('/repo/one')[0].onError(new Error('EPERM'))
    await vi.advanceTimersByTimeAsync(0)
    expect(h.open('/repo/one')).toHaveLength(0)
    expect(h.open('/repo/one/.nekode')).toHaveLength(0)
    expect(h.log).toHaveBeenCalledTimes(1)
  })

  it('switches to polling when the .nekode watch reports an error while the folder exists', async () => {
    const h = harness([local])
    h.signatures.set('/repo/one/.nekode', '1:0')
    h.watcher.start()
    const dir = h.open('/repo/one/.nekode')[0]
    dir.onError(new Error('EPERM'))
    await vi.advanceTimersByTimeAsync(0)
    expect(h.open('/repo/one')).toHaveLength(0)
    expect(h.open('/repo/one/.nekode')).toHaveLength(0)
    expect(h.log).toHaveBeenCalledTimes(1)
    h.signatures.set('/repo/one/.nekode/actions.json', '5:6')
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS)
    expect(h.emit).toHaveBeenCalledExactlyOnceWith('p1')
  })

  // Review R3-3: on Windows, deleting a watched folder makes its watch report
  // EPERM. A deleted `.nekode` is no watch failure: the root watch reopens it.
  it('closes the .nekode watch and keeps the root watch when the folder was deleted', async () => {
    const h = harness([local])
    h.watcher.start()
    const dir = h.open('/repo/one/.nekode')[0]
    dir.onError(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(dir.closed).toBe(true)
    expect(h.open('/repo/one')).toHaveLength(1)
    expect(h.log).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(ACTION_FILE_DEBOUNCE_MS)
    expect(h.emit).toHaveBeenCalledExactlyOnceWith('p1')
    // No polling: a changed file signature is not read every 10 s.
    h.signature.mockClear()
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS)
    expect(h.signature).not.toHaveBeenCalled()
    // The folder comes back: the root watch reopens its watcher.
    h.open('/repo/one')[0].onChange('.nekode')
    expect(h.open('/repo/one/.nekode')).toHaveLength(1)
  })

  it('starts for projects added at runtime and announces them once', () => {
    const h = harness([])
    h.watcher.start()
    h.setProjects([local])
    h.watcher.sync()
    expect(h.open('/repo/one')).toHaveLength(1)
    expect(h.emit).toHaveBeenCalledExactlyOnceWith('p1')
    h.watcher.sync()
    expect(h.emit).toHaveBeenCalledTimes(1)
  })

  it('stops for removed projects: watchers closed, pending debounce dropped, polling ended', async () => {
    const h = harness([local, wsl])
    h.watcher.start()
    await vi.advanceTimersByTimeAsync(0)
    h.open('/repo/one/.nekode')[0].onChange('actions.json')
    h.watcher.remove('p1')
    h.setProjects([])
    h.watcher.sync()
    expect(h.open('/repo/one')).toHaveLength(0)
    expect(h.open('/repo/one/.nekode')).toHaveLength(0)
    const polls = h.signature.mock.calls.length
    h.signatures.set(wslFile, 'changed')
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS * 2)
    expect(h.emit).not.toHaveBeenCalled()
    expect(h.signature.mock.calls.length).toBe(polls)
  })

  it('stops everything on shutdown and ignores later syncs', async () => {
    const h = harness([local, wsl])
    h.watcher.start()
    await vi.advanceTimersByTimeAsync(0)
    h.watcher.shutdown()
    expect(h.watches.every((entry) => entry.closed)).toBe(true)
    h.watcher.sync()
    expect(h.watches.filter((entry) => !entry.closed)).toHaveLength(0)
    const polls = h.signature.mock.calls.length
    await vi.advanceTimersByTimeAsync(ACTION_FILE_POLL_MS * 2)
    expect(h.signature.mock.calls.length).toBe(polls)
    expect(h.emit).not.toHaveBeenCalled()
  })
})
