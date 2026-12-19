interface QuitApp {
  on(event: 'before-quit', listener: (event: { preventDefault(): void }) => void): unknown
  quit(): void
}

export interface ShutdownHooks {
  shutdownAppUpdate?: () => void
  shutdownUsage?: () => void
  shutdownTaskProgress?: () => void
  shutdownResumeSources?: () => Promise<void>
  /** Stops every plugin in parallel within its bounded stop sequence; never rejects. */
  shutdownPlugins?: () => Promise<void>
  stopActions?: () => void
  /** Cancels headless AI runs, which kills their process trees. */
  stopHeadlessRuns?: () => void
  closeDatabase?: () => void
  /**
   * When this returns false, teardown does not start. The quit confirmation
   * uses that to keep live terminals running until the person confirms.
   */
  allowQuit?: () => boolean
}

/** Keep Electron alive until terminal shutdown settles. A cleanup failure cannot skip the rest. */
export function registerShutdown(
  app: QuitApp,
  shutdownTerminals: (reportTimeout?: (error: unknown) => void) => Promise<void>,
  shutdownDictation: () => void,
  reportFailure: (error: unknown) => void,
  hooks?: ShutdownHooks,
): void {
  let started = false
  let complete = false
  let teardownFailed = false
  let terminalSettled = false
  let sourceSettled = true

  const reportCleanupFailure = (error: unknown): void => {
    teardownFailed = true
    try {
      reportFailure(error)
    } catch (reportError) {
      console.error('[shutdown] failed to report cleanup error', error, reportError)
    }
  }

  const runCleanup = (cleanup: (() => void) | undefined): void => {
    if (!cleanup) return
    try {
      cleanup()
    } catch (error) {
      reportCleanupFailure(error)
    }
  }

  const failTerminalShutdown = (error: unknown): void => {
    terminalSettled = true
    reportCleanupFailure(error)
  }

  app.on('before-quit', (event) => {
    // A cleanup failure or timeout report stays pending until the terminal
    // promise settles. Only a settled terminal failure may force exit.
    if (complete || (teardownFailed && terminalSettled && sourceSettled)) return
    event.preventDefault()
    if (started) return
    // Live terminals wait here. The prompt owns the later quit, and this
    // event stays prevented so Electron does not exit while it is open.
    if (hooks?.allowQuit?.() === false) return
    started = true

    runCleanup(hooks?.shutdownAppUpdate)
    runCleanup(hooks?.shutdownUsage)
    runCleanup(hooks?.shutdownTaskProgress)
    // Source cancellation owns child cleanup; finish it before the final quit.
    let sourceShutdown: Promise<void>
    let sourceFailed = false
    try {
      sourceSettled =
        hooks?.shutdownResumeSources === undefined && hooks?.shutdownPlugins === undefined
      sourceShutdown = hooks?.shutdownResumeSources?.() ?? Promise.resolve()
    } catch (error) {
      sourceSettled = true
      sourceFailed = true
      reportCleanupFailure(error)
      sourceShutdown = Promise.resolve()
    }
    // Plugin stop sequences are bounded (plugin-system spec rule 8) and run
    // beside the resume-source cancellation; both settle before the final quit.
    let pluginShutdown: Promise<void>
    try {
      pluginShutdown = hooks?.shutdownPlugins?.() ?? Promise.resolve()
    } catch (error) {
      reportCleanupFailure(error)
      pluginShutdown = Promise.resolve()
    }
    sourceShutdown = Promise.all([sourceShutdown, pluginShutdown.catch(reportCleanupFailure)])
      .then(() => undefined)
      .catch((error: unknown) => {
        sourceFailed = true
        reportCleanupFailure(error)
      })
      .finally(() => {
        sourceSettled = true
      })
    runCleanup(shutdownDictation)
    runCleanup(hooks?.stopActions)
    runCleanup(hooks?.stopHeadlessRuns)

    try {
      const terminalShutdown = shutdownTerminals(reportFailure).then(() => {
        terminalSettled = true
      })
      void Promise.all([sourceShutdown, terminalShutdown]).then(() => {
        if (sourceFailed) return
        try {
          hooks?.closeDatabase?.()
        } catch (error) {
          reportCleanupFailure(error)
        }
        terminalSettled = true
        complete = true
        app.quit()
      }, failTerminalShutdown)
    } catch (error) {
      failTerminalShutdown(error)
    }
  })
}
