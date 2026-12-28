// Global test setup. The split-write prompt submit gap (lib/pty-submit.ts)
// is 0 under tests so PTY write assertions stay synchronous; the app runs
// with the real 150 ms gap. Guarded: the node project has no window.
if (typeof window !== 'undefined') {
  window.NEKODE_PROMPT_SUBMIT_GAP_MS = 0
  // jsdom does not implement HTMLDialogElement.showModal/close.
  if (
    typeof HTMLDialogElement !== 'undefined' &&
    typeof HTMLDialogElement.prototype.showModal !== 'function'
  ) {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute('open')
    }
  }
  // findBy and waitFor can resolve between a React commit and its passive
  // effects, so the next assertion would miss focus, callbacks and widgets that
  // an effect sets. Every wait therefore ends with the pending effects done.
  const { act, configure, getConfig } = await import('@testing-library/react')
  const { asyncWrapper } = getConfig()
  configure({
    asyncWrapper: async (callback) => {
      const result = await asyncWrapper(callback)
      await act(async () => {})
      return result
    },
  })
}

export {}
