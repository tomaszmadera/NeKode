import type { AppApi, AppUpdateLatest } from '@shared/ipc-contract'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { AppUpdateBlock } from './AppUpdateBlock'

afterEach(cleanup)

function appFor(
  platform: string | undefined,
  latest = createAppApiStub().appUpdate.latest,
): AppApi {
  const app = createAppApiStub()
  app.platform = platform
  app.appUpdate.latest = latest
  return app
}

describe('AppUpdateBlock', () => {
  it('shows the installed version and no update action outside an installed Windows build', () => {
    const app = appFor('linux')
    render(<AppUpdateBlock app={app} />)
    expect(screen.getByText('v0.0.0-test')).toBeTruthy()
    expect(
      screen.getByText('Update from this screen is only for an installed Windows build.'),
    ).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.appUpdateButton)).toBeNull()
    expect(app.appUpdate.latest).not.toHaveBeenCalled()
  })

  it('shows a muted latest version and leaves Update usable when the check fails', async () => {
    const app = appFor(
      'win32',
      vi.fn().mockResolvedValue({
        canInstall: true,
        version: null,
        error: 'Could not read the latest release.',
      }),
    )
    render(<AppUpdateBlock app={app} />)
    expect(await screen.findByText('Could not read the latest release.')).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.appUpdateButton).hasAttribute('disabled')).toBe(false)
    expect(screen.getByText(/SmartScreen/)).toBeTruthy()
    expect(screen.queryByText(/update available/i)).toBeNull()
  })

  it('offers no update when the published release is not newer', async () => {
    const app = appFor(
      'win32',
      vi.fn().mockResolvedValue({
        canInstall: true,
        version: '0.0.0-test',
        error: null,
      }),
    )
    render(<AppUpdateBlock app={app} />)
    expect(await screen.findByText('Latest release 0.0.0-test')).toBeTruthy()
    expect(screen.getByText('No newer release is published.')).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.appUpdateButton)).toBeNull()
    expect(screen.queryByText(/SmartScreen/)).toBeNull()
    expect(app.appUpdate.download).not.toHaveBeenCalled()
  })

  it('asks to save work and does not download or quit until the close is confirmed', async () => {
    const app = appFor(
      'win32',
      vi.fn().mockResolvedValue({
        canInstall: true,
        version: '0.16.0',
        error: null,
      }),
    )
    render(<AppUpdateBlock app={app} />)
    fireEvent.click(await screen.findByTestId(TEST_ID.appUpdateButton))
    expect(
      screen.getByText('Save your work first. NeKode closes only after you continue.'),
    ).toBeTruthy()
    expect(app.appUpdate.download).not.toHaveBeenCalled()
    expect(app.appUpdate.launch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(/Save your work/)).toBeNull()
    expect(app.appUpdate.download).not.toHaveBeenCalled()

    // Cancel leaves the block usable: the warning opens again.
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(
      screen.getByText('Save your work first. NeKode closes only after you continue.'),
    ).toBeTruthy()
    expect(app.appUpdate.download).not.toHaveBeenCalled()
  })

  it('downloads, then starts the installer, and ignores a second click', async () => {
    let releaseDownload: () => void = () => undefined
    const app = appFor(
      'win32',
      vi.fn().mockResolvedValue({
        canInstall: true,
        version: '0.16.0',
        error: null,
      }),
    )
    app.appUpdate.download = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseDownload = resolve
        }),
    )
    render(<AppUpdateBlock app={app} />)
    expect(await screen.findByText('Latest release 0.16.0')).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.appUpdateButton))
    const button = screen.getByRole('button', { name: 'Close and update' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(await screen.findByText('Downloading the installer...')).toBeTruthy()
    expect(app.appUpdate.download).toHaveBeenCalledOnce()
    expect(button.hasAttribute('disabled')).toBe(true)
    releaseDownload()
    expect(await screen.findByText('Starting the installer...')).toBeTruthy()
    expect(app.appUpdate.launch).toHaveBeenCalledOnce()
  })

  it('shows a download failure and allows Update again', async () => {
    const app = appFor(
      'win32',
      vi.fn().mockResolvedValue({
        canInstall: true,
        version: '0.16.0',
        error: null,
      }),
    )
    app.appUpdate.download = vi
      .fn()
      .mockRejectedValue({ message: 'The installer checksum does not match.' })
    render(<AppUpdateBlock app={app} />)
    fireEvent.click(await screen.findByTestId(TEST_ID.appUpdateButton))
    fireEvent.click(screen.getByRole('button', { name: 'Close and update' }))
    expect(await screen.findByText('The installer checksum does not match.')).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.appUpdateButton).hasAttribute('disabled')).toBe(false)
    expect(app.appUpdate.launch).not.toHaveBeenCalled()
  })

  it('shows Checking for a newer release while the check is in flight (settings-update.checking)', async () => {
    let resolveLatest: (value: AppUpdateLatest) => void = () => undefined
    const app = appFor(
      'win32',
      vi.fn(
        () =>
          new Promise<AppUpdateLatest>((resolve) => {
            resolveLatest = resolve
          }),
      ),
    )
    render(<AppUpdateBlock app={app} />)
    expect(screen.getByText('Checking for a newer release...')).toBeTruthy()

    resolveLatest({ canInstall: true, version: '0.16.0', error: null })
    expect(await screen.findByText('Latest release 0.16.0')).toBeTruthy()
    expect(screen.queryByText('Checking for a newer release...')).toBeNull()
  })

  it('offers Check again after a failed check while keeping Update available (settings-update.check-failed)', async () => {
    const latest = vi
      .fn()
      .mockResolvedValueOnce({
        canInstall: true,
        version: null,
        error: 'Could not read the latest release.',
      })
      .mockResolvedValueOnce({
        canInstall: true,
        version: '0.16.0',
        error: null,
      })
    const app = appFor('win32', latest)
    render(<AppUpdateBlock app={app} />)

    expect(await screen.findByText('Could not read the latest release.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))

    expect(await screen.findByText('Latest release 0.16.0')).toBeTruthy()
    expect(latest).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()
  })

  it('ignores double click and moves focus to Cancel on Update confirmation (settings-update.confirm)', async () => {
    const app = appFor(
      'win32',
      vi.fn().mockResolvedValue({
        canInstall: true,
        version: '0.16.0',
        error: null,
      }),
    )
    render(<AppUpdateBlock app={app} />)

    const update = await screen.findByRole('button', { name: 'Update' })
    fireEvent.click(update)
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    expect(document.activeElement).toBe(cancel)

    // Second click of a double click (detail: 2) must not start the download.
    fireEvent.click(screen.getByRole('button', { name: 'Close and update' }), { detail: 2 })
    expect(app.appUpdate.download).not.toHaveBeenCalled()

    fireEvent.click(cancel)
    await Promise.resolve()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Update' }))
  })
})
