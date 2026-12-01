import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { registerShutdown } from './shutdown'

it('does not start teardown while quit confirmation is still pending', async () => {
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
  const terminals = vi.fn(async () => undefined)
  let allow = false
  registerShutdown(app, terminals, vi.fn(), vi.fn(), { allowQuit: () => allow })
  const pending = { preventDefault: vi.fn() }
  app.emit('before-quit', pending)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(pending.preventDefault).toHaveBeenCalledOnce()
  expect(terminals).not.toHaveBeenCalled()
  expect(app.quit).not.toHaveBeenCalled()

  allow = true
  app.emit('before-quit', { preventDefault: vi.fn() })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(terminals).toHaveBeenCalledOnce()
  expect(app.quit).toHaveBeenCalledOnce()
})

it('waits for owned Resume source cleanup before quitting', async () => {
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
  let finish!: () => void
  const source = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  registerShutdown(app, async () => undefined, vi.fn(), vi.fn(), { shutdownResumeSources: source })
  app.emit('before-quit', { preventDefault: vi.fn() })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(source).toHaveBeenCalledOnce()
  expect(app.quit).not.toHaveBeenCalled()
  finish()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(app.quit).toHaveBeenCalledOnce()
})

it('waits for plugin stop sequences before quitting and still quits after a plugin failure', async () => {
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
  let finish!: (error?: Error) => void
  const plugins = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        finish = (error) => (error ? reject(error) : resolve())
      }),
  )
  const failed = vi.fn()
  registerShutdown(app, async () => undefined, vi.fn(), failed, { shutdownPlugins: plugins })
  app.emit('before-quit', { preventDefault: vi.fn() })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(plugins).toHaveBeenCalledOnce()
  expect(app.quit).not.toHaveBeenCalled()
  finish(new Error('plugin stop failed'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(failed).toHaveBeenCalledOnce()
  expect(app.quit).toHaveBeenCalledOnce()
})

it('keeps terminal teardown pending when Resume source cleanup fails', async () => {
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
  let finish!: () => void
  const failed = vi.fn()
  const error = new Error('source cleanup failed')
  registerShutdown(
    app,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    vi.fn(),
    failed,
    {
      shutdownResumeSources: async () => {
        throw error
      },
    },
  )
  app.emit('before-quit', { preventDefault: vi.fn() })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(failed).toHaveBeenCalledWith(error)
  const second = { preventDefault: vi.fn() }
  app.emit('before-quit', second)
  expect(second.preventDefault).toHaveBeenCalledOnce()
  finish()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(app.quit).not.toHaveBeenCalled()
  const final = { preventDefault: vi.fn() }
  app.emit('before-quit', final)
  expect(final.preventDefault).not.toHaveBeenCalled()
})

it.each(['reject', 'throw'])(
  'waits for Resume cleanup after terminal shutdown %s',
  async (mode) => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    let finish!: () => void
    const failure = new Error('terminal teardown failed')
    const closeDatabase = vi.fn()
    registerShutdown(
      app,
      () => {
        if (mode === 'throw') throw failure
        return Promise.reject(failure)
      },
      vi.fn(),
      vi.fn(),
      {
        shutdownResumeSources: () =>
          new Promise<void>((resolve) => {
            finish = resolve
          }),
        closeDatabase,
      },
    )
    app.emit('before-quit', { preventDefault: vi.fn() })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const pending = { preventDefault: vi.fn() }
    app.emit('before-quit', pending)
    expect(pending.preventDefault).toHaveBeenCalledOnce()
    finish()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const settled = { preventDefault: vi.fn() }
    app.emit('before-quit', settled)
    expect(settled.preventDefault).not.toHaveBeenCalled()
    expect(closeDatabase).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()
  },
)

it('prevents reentrant quit until terminal shutdown finishes, then quits once', async () => {
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
  let finish!: () => void
  const terminals = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const dictation = vi.fn()
  const failed = vi.fn()
  registerShutdown(app, terminals, dictation, failed)
  const event = { preventDefault: vi.fn() }
  app.emit('before-quit', event)
  app.emit('before-quit', event)
  expect(event.preventDefault).toHaveBeenCalledTimes(2)
  expect(terminals).toHaveBeenCalledOnce()
  expect(dictation).toHaveBeenCalledOnce()
  expect(app.quit).not.toHaveBeenCalled()
  finish()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(app.quit).toHaveBeenCalledOnce()
  event.preventDefault.mockClear()
  app.emit('before-quit', event)
  expect(event.preventDefault).not.toHaveBeenCalled()
  expect(terminals).toHaveBeenCalledOnce()
  expect(failed).not.toHaveBeenCalled()
})

it('quits once after a timeout report when the pending shutdown later resolves', async () => {
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
  let finish!: () => void
  let reportTimeout: ((error: unknown) => void) | undefined
  const terminals = vi.fn((reporter?: (error: unknown) => void) => {
    reportTimeout = reporter
    return new Promise<void>((resolve) => {
      finish = resolve
    })
  })
  const dictation = vi.fn()
  const failed = vi.fn()
  registerShutdown(app, terminals, dictation, failed)
  const event = { preventDefault: vi.fn() }
  app.emit('before-quit', event)
  app.emit('before-quit', event)
  expect(event.preventDefault).toHaveBeenCalledTimes(2)
  expect(terminals).toHaveBeenCalledOnce()
  expect(terminals).toHaveBeenCalledWith(failed)
  expect(dictation).toHaveBeenCalledOnce()
  expect(app.quit).not.toHaveBeenCalled()
  reportTimeout?.(new Error('Terminal shutdown timed out.'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(failed).toHaveBeenCalledOnce()
  expect(app.quit).not.toHaveBeenCalled()
  app.emit('before-quit', event)
  expect(event.preventDefault).toHaveBeenCalledTimes(3)
  expect(terminals).toHaveBeenCalledOnce()
  expect(dictation).toHaveBeenCalledOnce()
  finish()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(app.quit).toHaveBeenCalledOnce()
  expect(failed).toHaveBeenCalledOnce()
  expect(terminals).toHaveBeenCalledOnce()
  expect(dictation).toHaveBeenCalledOnce()
  event.preventDefault.mockClear()
  app.emit('before-quit', event)
  expect(event.preventDefault).not.toHaveBeenCalled()
})

describe('shutdown failures', () => {
  it('reports terminal failure and keeps native teardown ahead of process exit', async () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    const error = new Error('timeout')
    const failed = vi.fn()
    registerShutdown(app, () => Promise.reject(error), vi.fn(), failed)
    app.emit('before-quit', { preventDefault: vi.fn() })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(failed).toHaveBeenCalledWith(error)
    expect(app.quit).not.toHaveBeenCalled()
  })

  it('starts terminal shutdown and reports failure when dictation throws synchronously', async () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    let finish!: () => void
    const terminals = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const dictationError = new Error('dictation crash')
    const dictation = vi.fn(() => {
      throw dictationError
    })
    const failed = vi.fn()
    registerShutdown(app, terminals, dictation, failed)
    const event = { preventDefault: vi.fn() }
    expect(() => app.emit('before-quit', event)).not.toThrow()
    expect(terminals).toHaveBeenCalledOnce()
    expect(failed).toHaveBeenCalledWith(dictationError)
    finish()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(app.quit).toHaveBeenCalledOnce()
  })

  it('permits force quit on subsequent before-quit event after teardown failure', async () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    const error = new Error('teardown failed')
    const failed = vi.fn()
    registerShutdown(app, () => Promise.reject(error), vi.fn(), failed)
    const firstEvent = { preventDefault: vi.fn() }
    app.emit('before-quit', firstEvent)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(failed).toHaveBeenCalledWith(error)
    expect(firstEvent.preventDefault).toHaveBeenCalledOnce()

    const secondEvent = { preventDefault: vi.fn() }
    app.emit('before-quit', secondEvent)
    expect(secondEvent.preventDefault).not.toHaveBeenCalled()
  })

  it('invokes stopActions and closeDatabase hooks around terminal shutdown and app quit', async () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    let finish!: () => void
    const terminals = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const dictation = vi.fn()
    const failed = vi.fn()
    const stopActions = vi.fn()
    const closeDatabase = vi.fn()

    registerShutdown(app, terminals, dictation, failed, { stopActions, closeDatabase })
    app.emit('before-quit', { preventDefault: vi.fn() })

    expect(dictation).toHaveBeenCalledOnce()
    expect(stopActions).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledOnce()
    expect(closeDatabase).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()

    finish()
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(closeDatabase).toHaveBeenCalledOnce()
    expect(app.quit).toHaveBeenCalledOnce()
    expect(closeDatabase.mock.invocationCallOrder[0]).toBeLessThan(
      app.quit.mock.invocationCallOrder[0],
    )
  })

  it('routes stopActions and closeDatabase errors to reportFailure without breaking quit flow', async () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    let finish!: () => void
    const terminals = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const dictation = vi.fn()
    const failed = vi.fn()
    const actionError = new Error('action kill error')
    const dbError = new Error('db close error')
    const stopActions = vi.fn(() => {
      throw actionError
    })
    const closeDatabase = vi.fn(() => {
      throw dbError
    })

    registerShutdown(app, terminals, dictation, failed, { stopActions, closeDatabase })
    app.emit('before-quit', { preventDefault: vi.fn() })

    expect(failed).toHaveBeenCalledWith(actionError)
    expect(terminals).toHaveBeenCalledOnce()

    finish()
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(failed).toHaveBeenCalledWith(dbError)
    expect(app.quit).toHaveBeenCalledOnce()
  })

  it('reports usage and task-progress failures independently and continues cleanup', async () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    let finish!: () => void
    const terminals = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const usageError = new Error('usage shutdown failed')
    const taskProgressError = new Error('task progress shutdown failed')
    const shutdownUsage = vi.fn(() => {
      throw usageError
    })
    const shutdownTaskProgress = vi.fn(() => {
      throw taskProgressError
    })
    const dictation = vi.fn()
    const stopActions = vi.fn()
    const closeDatabase = vi.fn()
    const failed = vi.fn()
    registerShutdown(app, terminals, dictation, failed, {
      shutdownUsage,
      shutdownTaskProgress,
      stopActions,
      closeDatabase,
    })
    const event = { preventDefault: vi.fn() }
    expect(() => app.emit('before-quit', event)).not.toThrow()
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(shutdownUsage).toHaveBeenCalledOnce()
    expect(shutdownTaskProgress).toHaveBeenCalledOnce()
    expect(dictation).toHaveBeenCalledOnce()
    expect(stopActions).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledOnce()
    expect(shutdownUsage.mock.invocationCallOrder[0]).toBeLessThan(
      terminals.mock.invocationCallOrder[0],
    )
    expect(shutdownTaskProgress.mock.invocationCallOrder[0]).toBeLessThan(
      terminals.mock.invocationCallOrder[0],
    )
    expect(failed.mock.calls).toEqual([[usageError], [taskProgressError]])
    expect(closeDatabase).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()

    const again = { preventDefault: vi.fn() }
    app.emit('before-quit', again)
    expect(again.preventDefault).toHaveBeenCalledOnce()
    expect(shutdownUsage).toHaveBeenCalledOnce()
    expect(shutdownTaskProgress).toHaveBeenCalledOnce()
    expect(dictation).toHaveBeenCalledOnce()
    expect(stopActions).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledOnce()

    finish()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(closeDatabase).toHaveBeenCalledOnce()
    expect(app.quit).toHaveBeenCalledOnce()
    expect(closeDatabase.mock.invocationCallOrder[0]).toBeLessThan(
      app.quit.mock.invocationCallOrder[0],
    )
    expect(failed.mock.calls).toEqual([[usageError], [taskProgressError]])
    event.preventDefault.mockClear()
    app.emit('before-quit', event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(shutdownUsage).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledOnce()
    expect(closeDatabase).toHaveBeenCalledOnce()
  })

  it('keeps quit blocked until pending terminal shutdown settles', async () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    let rejectTerminals!: (error: unknown) => void
    let reportTimeout: ((error: unknown) => void) | undefined
    const terminals = vi.fn((reporter?: (error: unknown) => void) => {
      reportTimeout = reporter
      return new Promise<void>((_resolve, reject) => {
        rejectTerminals = reject
      })
    })
    const dictationError = new Error('dictation crash')
    const dictation = vi.fn(() => {
      throw dictationError
    })
    const stopActions = vi.fn()
    const closeDatabase = vi.fn()
    const failed = vi.fn()
    registerShutdown(app, terminals, dictation, failed, { stopActions, closeDatabase })

    const first = { preventDefault: vi.fn() }
    expect(() => app.emit('before-quit', first)).not.toThrow()
    expect(first.preventDefault).toHaveBeenCalledOnce()
    expect(dictation).toHaveBeenCalledOnce()
    expect(stopActions).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledWith(failed)
    expect(failed).toHaveBeenCalledWith(dictationError)
    expect(closeDatabase).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()

    const whilePending = { preventDefault: vi.fn() }
    app.emit('before-quit', whilePending)
    expect(whilePending.preventDefault).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledOnce()
    expect(dictation).toHaveBeenCalledOnce()
    expect(stopActions).toHaveBeenCalledOnce()

    reportTimeout?.(new Error('Terminal shutdown timed out.'))
    const afterTimeout = { preventDefault: vi.fn() }
    app.emit('before-quit', afterTimeout)
    expect(afterTimeout.preventDefault).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledOnce()
    expect(app.quit).not.toHaveBeenCalled()

    const terminalError = new Error('terminal shutdown rejected')
    rejectTerminals(terminalError)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(failed).toHaveBeenCalledWith(terminalError)
    expect(closeDatabase).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()

    const afterSettle = { preventDefault: vi.fn() }
    app.emit('before-quit', afterSettle)
    expect(afterSettle.preventDefault).not.toHaveBeenCalled()
    expect(terminals).toHaveBeenCalledOnce()
    expect(closeDatabase).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()
  })

  it('treats a synchronous terminal shutdown throw as a settled failure', () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    const error = new Error('terminal shutdown threw')
    const failed = vi.fn()
    const closeDatabase = vi.fn()
    const terminals = vi.fn(() => {
      throw error
    })
    registerShutdown(app, terminals, vi.fn(), failed, { closeDatabase })
    const first = { preventDefault: vi.fn() }
    expect(() => app.emit('before-quit', first)).not.toThrow()
    expect(first.preventDefault).toHaveBeenCalledOnce()
    expect(terminals).toHaveBeenCalledOnce()
    expect(failed).toHaveBeenCalledWith(error)
    expect(closeDatabase).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()

    const later = { preventDefault: vi.fn() }
    app.emit('before-quit', later)
    expect(later.preventDefault).not.toHaveBeenCalled()
    expect(terminals).toHaveBeenCalledOnce()
    expect(closeDatabase).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()
  })

  it('continues cleanup when the failure report throws', async () => {
    const app = Object.assign(new EventEmitter(), { quit: vi.fn() })
    let finish!: () => void
    const terminals = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const usageError = new Error('usage shutdown failed')
    const reportError = new Error('report failed')
    const shutdownUsage = vi.fn(() => {
      throw usageError
    })
    const shutdownTaskProgress = vi.fn()
    const stopActions = vi.fn()
    const failed = vi.fn(() => {
      throw reportError
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      registerShutdown(app, terminals, vi.fn(), failed, {
        shutdownUsage,
        shutdownTaskProgress,
        stopActions,
      })
      const event = { preventDefault: vi.fn() }
      expect(() => app.emit('before-quit', event)).not.toThrow()
      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(shutdownUsage).toHaveBeenCalledOnce()
      expect(shutdownTaskProgress).toHaveBeenCalledOnce()
      expect(stopActions).toHaveBeenCalledOnce()
      expect(terminals).toHaveBeenCalledOnce()
      expect(failed).toHaveBeenCalledWith(usageError)
      expect(logged).toHaveBeenCalledWith(
        '[shutdown] failed to report cleanup error',
        usageError,
        reportError,
      )

      const again = { preventDefault: vi.fn() }
      app.emit('before-quit', again)
      expect(again.preventDefault).toHaveBeenCalledOnce()
      expect(terminals).toHaveBeenCalledOnce()
      expect(app.quit).not.toHaveBeenCalled()

      finish()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(app.quit).toHaveBeenCalledOnce()
    } finally {
      logged.mockRestore()
    }
  })
})
