import type { AppApi, GitStatus, GitWorktreeStatus, ProjectInfo } from '@shared/ipc-contract'
import { emptyGitWorktree } from '@shared/ipc-contract'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { BASE_THEME_ID } from '../../lib/theme'
import { createAppApiStub as appApiStub } from '../../test/app-api-stub'
import { SCREENSHOT_CONFIRM_MS, StatusBar } from './StatusBar'

// Status bar (UX-UI §14–16 / center-layout-tabs-actions spec Behaviour 18):
// project name, visually truncated path (full on hover), runtime badges with
// `+N` collapse, git branch form (git icon + name) and worktree status forms
// with hover details; empty project section with no project and the "no git"
// degradation (no branch, neutral status, no error banner).

const projectA: ProjectInfo = {
  id: 'p1',
  name: 'gerde.pl',
  path: 'D:/Projects/gerde.pl',
  runtimeLabel: 'PHP 8.5',
}

function createAppApiStub(gitStatus?: Partial<GitStatus>): AppApi {
  // Divergences from the shared factory: chats.create names this file's chat,
  // and git.getStatus spreads the caller's status over the clean default.
  const stub = appApiStub()
  return {
    ...stub,
    chats: {
      ...stub.chats,
      create: vi.fn().mockResolvedValue({ id: 't1', projectId: 'p1', name: 'PowerShell' }),
    },
    git: {
      ...stub.git,
      getStatus: vi.fn().mockResolvedValue({
        branch: 'main',
        dirty: false,
        worktree: emptyGitWorktree(),
        ...gitStatus,
      }),
    },
  }
}
function worktree(values: Partial<GitWorktreeStatus>): GitWorktreeStatus {
  return { ...emptyGitWorktree(), ...values }
}

describe('status bar — project context (UX-UI §14)', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
  })
  afterEach(() => {
    cleanup()
  })

  it('renders the project name and the full path with the full value on hover', async () => {
    render(<StatusBar app={app} project={projectA} />)
    expect(screen.getByTestId(TEST_ID.statusProjectName).textContent).toBe('gerde.pl')
    const path = screen.getByTestId(TEST_ID.statusProjectPath)
    // The full path renders and the hover title repeats it (the CSS truncation
    // itself is not observable in jsdom).
    expect(path.textContent).toBe('D:/Projects/gerde.pl')
    expect(path.getAttribute('title')).toBe('D:/Projects/gerde.pl')
    await waitFor(() => expect(app.git.getStatus).toHaveBeenCalledWith('p1'))
  })

  it('shows a path under the home directory as ~ and keeps the full path on hover', async () => {
    app = { ...createAppApiStub(), platform: 'win32', homeDir: 'C:\\Users\\demo' }
    render(
      <StatusBar app={app} project={{ ...projectA, path: 'C:\\Users\\demo\\projects\\atlas' }} />,
    )
    const path = screen.getByTestId(TEST_ID.statusProjectPath)
    expect(path.textContent).toBe('~\\projects\\atlas')
    expect(path.getAttribute('title')).toBe('C:\\Users\\demo\\projects\\atlas')
    await waitFor(() => expect(app.git.getStatus).toHaveBeenCalledWith('p1'))
  })

  it('renders runtime badges and collapses the overflow to +N (UX-UI §15)', async () => {
    app = createAppApiStub()
    render(
      <StatusBar
        app={app}
        project={{ ...projectA, runtimeLabel: 'PHP 8.5, Node 24, Docker, Python 3.14, Unity 6' }}
      />,
    )
    const runtimes = screen.getByTestId(TEST_ID.statusRuntimes)
    expect(runtimes.textContent).toContain('PHP 8.5')
    expect(runtimes.textContent).toContain('Node 24')
    expect(runtimes.textContent).toContain('Docker')
    // The overflow is collapsed to `+2` and never shown as badges.
    const more = screen.getByTestId(TEST_ID.statusRuntimeMore)
    expect(more.textContent).toBe('+2')
    expect(more.getAttribute('title')).toBe('Python 3.14, Unity 6')
    expect(runtimes.textContent).not.toContain('Unity 6')
  })

  it('shows at most three runtime badges with no collapse marker for few labels', () => {
    render(<StatusBar app={app} project={projectA} />)
    expect(screen.getByTestId(TEST_ID.statusBar).getAttribute('data-panel-visible')).toBe('true')
    expect(screen.getByTestId(TEST_ID.statusBar).getAttribute('data-slide-state')).toBe('open')
    const runtimes = screen.getByTestId(TEST_ID.statusRuntimes)
    expect(runtimes.textContent).toBe('PHP 8.5')
    expect(screen.queryByTestId(TEST_ID.statusRuntimeMore)).toBeNull()
  })

  it('omits the runtime section when the project has no runtime label', () => {
    render(<StatusBar app={app} project={{ ...projectA, runtimeLabel: null }} />)
    expect(screen.queryByTestId(TEST_ID.statusRuntimes)).toBeNull()
  })

  it('omits the runtime section for a label list of blanks', () => {
    render(<StatusBar app={app} project={{ ...projectA, runtimeLabel: '  ,  ' }} />)
    expect(screen.queryByTestId(TEST_ID.statusRuntimes)).toBeNull()
  })

  it('keeps the bar with an empty project section when no project is active', () => {
    render(<StatusBar app={app} project={null} />)
    const bar = screen.getByTestId(TEST_ID.statusBar)
    expect(bar).toBeTruthy()
    expect(bar.getAttribute('data-panel-visible')).toBe('false')
    expect(bar.getAttribute('data-slide-state')).toBe('closed')
    expect(screen.queryByTestId(TEST_ID.statusProjectName)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.statusGitBranch)).toBeNull()
    expect(app.git.getStatus).not.toHaveBeenCalled()
  })
})

describe('status bar — git forms (UX-UI §16)', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
  })
  afterEach(() => {
    cleanup()
  })

  it('renders the branch form (git icon + name) and the changes form with hover details', async () => {
    app = createAppApiStub({
      branch: 'feature/meta-pixel',
      dirty: true,
      worktree: worktree({ modified: 4, added: 2, untracked: 1, ahead: 3 }),
    })
    render(<StatusBar app={app} project={projectA} />)
    const branch = await screen.findByTestId(TEST_ID.statusGitBranch)
    expect(branch.textContent).toBe('feature/meta-pixel')
    const status = screen.getByTestId(TEST_ID.statusGitStatus)
    // The visible short form wires the worktree counts (StatusBar.tsx:180).
    expect(status.textContent).toBe('● 7 changes')
    const details = status.getAttribute('title') ?? ''
    expect(details).toContain('Modified')
    expect(details).toContain('Added')
    expect(details).toContain('Deleted')
    expect(details).toContain('Untracked')
    expect(details).toContain('Conflicts')
    expect(details).toContain('Ahead')
    expect(details).toContain('Behind')
    expect(details).toContain('4')
    expect(details).toContain('3')
  })

  it('renders the clean form for a clean worktree', async () => {
    app = createAppApiStub({ branch: 'main', dirty: false, worktree: worktree({}) })
    render(<StatusBar app={app} project={projectA} />)
    const status = await screen.findByTestId(TEST_ID.statusGitStatus)
    expect(screen.getByTestId(TEST_ID.statusGitBranch).textContent).toBe('main')
    expect(status.textContent).toBe('✓ clean')
  })

  it('renders the conflicts form when the worktree has conflicts', async () => {
    app = createAppApiStub({
      branch: 'main',
      dirty: true,
      worktree: worktree({ modified: 1, conflicts: 2 }),
    })
    render(<StatusBar app={app} project={projectA} />)
    const status = await screen.findByTestId(TEST_ID.statusGitStatus)
    // Conflicts outrank the plain change count, so the visible form is `! N conflicts`.
    expect(status.textContent).toBe('! 2 conflicts')
  })

  it('degrades to the neutral "no git" state when git fails (never an error banner)', async () => {
    app = createAppApiStub()
    vi.mocked(app.git.getStatus).mockRejectedValue(new Error('git missing'))
    render(<StatusBar app={app} project={projectA} />)
    await screen.findByTestId(TEST_ID.statusGitNone)
    expect(screen.queryByTestId(TEST_ID.statusGitBranch)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    // The project context stays rendered despite the git failure.
    expect(screen.getByTestId(TEST_ID.statusProjectName).textContent).toBe('gerde.pl')
  })

  it('degrades to "no git" for a project without a repository (no branch)', async () => {
    app = createAppApiStub({ branch: null, dirty: false, worktree: worktree({}) })
    render(<StatusBar app={app} project={projectA} />)
    await screen.findByTestId(TEST_ID.statusGitNone)
    expect(screen.queryByTestId(TEST_ID.statusGitBranch)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.statusGitStatus)).toBeNull()
  })

  it('refetches git status on window focus event', async () => {
    app = createAppApiStub()
    render(<StatusBar app={app} project={projectA} />)
    await waitFor(() => expect(app.git.getStatus).toHaveBeenCalledTimes(1))

    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(app.git.getStatus).toHaveBeenCalledTimes(2))
  })

  it.each([
    { kind: 'local', path: 'D:/Projects/gerde.pl', interval: 3_000 },
    { kind: 'SSH', path: 'ssh://deploy@example.com/srv/app', interval: 10_000 },
    { kind: 'WSL', path: '\\\\wsl.localhost\\Ubuntu\\home\\u\\app', interval: 10_000 },
  ])('polls git status every $interval ms for a $kind project', async ({ path, interval }) => {
    vi.useFakeTimers()
    try {
      app = createAppApiStub()
      render(<StatusBar app={app} project={{ ...projectA, path }} />)
      expect(app.git.getStatus).toHaveBeenCalledTimes(1)
      // Let the first read settle so the overlap guard does not drop the poll.
      await vi.advanceTimersByTimeAsync(0)

      await vi.advanceTimersByTimeAsync(interval - 1)
      expect(app.git.getStatus).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(app.git.getStatus).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rereads git status when the status form is clicked and spins until the read settles', async () => {
    app = createAppApiStub()
    render(<StatusBar app={app} project={projectA} />)
    const status = await screen.findByTestId(TEST_ID.statusGitStatus)
    await waitFor(() => expect(status.getAttribute('aria-busy')).toBe('false'))
    expect(status.tagName).toBe('BUTTON')
    expect(status.getAttribute('title')).toContain('Click to refresh')

    let release: (value: GitStatus) => void = () => undefined
    vi.mocked(app.git.getStatus).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    fireEvent.click(status)
    expect(app.git.getStatus).toHaveBeenCalledTimes(2)
    expect(status.getAttribute('aria-busy')).toBe('true')
    expect(status.querySelector('svg')?.getAttribute('class')).toContain('animate-spin')

    // A second click while the read is pending starts no overlapping read.
    fireEvent.click(status)
    window.dispatchEvent(new Event('focus'))
    expect(app.git.getStatus).toHaveBeenCalledTimes(2)

    release({ branch: 'main', dirty: true, worktree: worktree({ modified: 1 }) })
    await waitFor(() =>
      expect(screen.getByTestId(TEST_ID.statusGitStatus).textContent).toBe('● 1 changes'),
    )
    expect(screen.getByTestId(TEST_ID.statusGitStatus).getAttribute('aria-busy')).toBe('false')
    expect(
      screen.getByTestId(TEST_ID.statusGitStatus).querySelector('svg')?.getAttribute('class'),
    ).not.toContain('animate-spin')
  })

  it('rereads git status when the "no git" state is clicked', async () => {
    app = createAppApiStub({ branch: null, dirty: false, worktree: worktree({}) })
    render(<StatusBar app={app} project={projectA} />)
    const none = await screen.findByTestId(TEST_ID.statusGitNone)
    await waitFor(() => expect(none.getAttribute('aria-busy')).toBe('false'))
    vi.mocked(app.git.getStatus).mockResolvedValueOnce({
      branch: 'main',
      dirty: false,
      worktree: worktree({}),
    })
    fireEvent.click(none)
    expect((await screen.findByTestId(TEST_ID.statusGitBranch)).textContent).toBe('main')
    expect(app.git.getStatus).toHaveBeenCalledTimes(2)
  })

  it('refetches git status when refreshTrigger prop changes', async () => {
    app = createAppApiStub()
    const { rerender } = render(<StatusBar app={app} project={projectA} refreshTrigger={1} />)
    await waitFor(() => expect(app.git.getStatus).toHaveBeenCalledTimes(1))

    rerender(<StatusBar app={app} project={projectA} refreshTrigger={2} />)
    await waitFor(() => expect(app.git.getStatus).toHaveBeenCalledTimes(2))
  })

  it('coalesces file refreshes during a Git read into one follow-up read', async () => {
    app = createAppApiStub()
    let release: (status: GitStatus) => void = () => undefined
    const pending = new Promise<GitStatus>((resolve) => {
      release = resolve
    })
    vi.mocked(app.git.getStatus)
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({
        branch: 'main',
        dirty: true,
        worktree: worktree({ modified: 2 }),
      })

    const { rerender } = render(<StatusBar app={app} project={projectA} refreshTrigger={0} />)
    rerender(<StatusBar app={app} project={projectA} refreshTrigger={1} />)
    rerender(<StatusBar app={app} project={projectA} refreshTrigger={2} />)
    expect(app.git.getStatus).toHaveBeenCalledTimes(1)

    release({ branch: 'main', dirty: false, worktree: worktree({}) })
    await screen.findByText('● 2 changes')
    expect(app.git.getStatus).toHaveBeenCalledTimes(2)
  })
})

describe('status bar — quick theme switcher', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
  })
  afterEach(() => {
    cleanup()
  })

  it('does not render quick theme switcher when quickThemeSwitch is false or omitted', () => {
    render(<StatusBar app={app} project={projectA} theme="nekode-flat" onThemeChange={vi.fn()} />)
    expect(screen.queryByTestId(TEST_ID.statusThemeSwitcher)).toBeNull()

    render(
      <StatusBar
        app={app}
        project={projectA}
        theme="nekode-flat"
        quickThemeSwitch={false}
        onThemeChange={vi.fn()}
      />,
    )
    expect(screen.queryByTestId(TEST_ID.statusThemeSwitcher)).toBeNull()
  })

  it('renders quick theme switcher with current theme name when quickThemeSwitch is true', () => {
    render(
      <StatusBar
        app={app}
        project={projectA}
        theme="nekode-flat"
        quickThemeSwitch={true}
        onThemeChange={vi.fn()}
      />,
    )
    const switcher = screen.getByTestId(TEST_ID.statusThemeSwitcher)
    expect(switcher).toBeTruthy()
    expect(switcher.textContent).toContain('NeKode Flat')
    expect(switcher.className).toContain('ml-auto')
  })

  it('calls onThemeChange with the next theme when clicked', () => {
    const onThemeChange = vi.fn()
    const { rerender } = render(
      <StatusBar
        app={app}
        project={projectA}
        theme="nekode-flat"
        quickThemeSwitch={true}
        onThemeChange={onThemeChange}
      />,
    )
    const switcher = screen.getByTestId(TEST_ID.statusThemeSwitcher)
    fireEvent.click(switcher)
    expect(onThemeChange).toHaveBeenCalledWith('nekode-float')

    rerender(
      <StatusBar
        app={app}
        project={projectA}
        theme="nekode-float"
        quickThemeSwitch={true}
        onThemeChange={onThemeChange}
      />,
    )
    expect(screen.getByTestId(TEST_ID.statusThemeSwitcher).textContent).toContain('NeKode Float')
    fireEvent.click(screen.getByTestId(TEST_ID.statusThemeSwitcher))
    expect(onThemeChange).toHaveBeenCalledWith('nekode-flat')
  })

  it('renders quick theme switcher on the right even when project is null', () => {
    render(
      <StatusBar
        app={app}
        project={null}
        theme="nekode-flat"
        quickThemeSwitch={true}
        onThemeChange={vi.fn()}
      />,
    )
    const switcher = screen.getByTestId(TEST_ID.statusThemeSwitcher)
    expect(switcher).toBeTruthy()
    expect(switcher.textContent).toContain('NeKode Flat')
    expect(switcher.className).toContain('ml-auto')
  })
})

describe('status bar — bottom terminal toggle', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
  })
  afterEach(() => {
    cleanup()
  })

  it('does not render bottom terminal toggle when onToggleBottom is omitted', () => {
    render(<StatusBar app={app} project={projectA} />)
    expect(screen.queryByTestId(TEST_ID.statusTerminalToggle)).toBeNull()
  })

  it('renders bottom terminal toggle button on the right with ml-auto when onToggleBottom is provided and quick theme switcher is disabled', () => {
    render(<StatusBar app={app} project={projectA} onToggleBottom={vi.fn()} />)
    const toggle = screen.getByTestId(TEST_ID.statusTerminalToggle)
    expect(toggle).toBeTruthy()
    expect(toggle.textContent).toBe('')
    // The icon row carries the auto margin; the toggle sits flush inside it.
    expect(toggle.parentElement?.className).toContain('ml-auto')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toBe('Open bottom terminal')
    expect(toggle.getAttribute('title')).toBe('Open bottom terminal (Ctrl+`)')
  })

  it('renders bottom terminal toggle after quick theme switcher without ml-auto when quickThemeSwitch is enabled', () => {
    render(
      <StatusBar
        app={app}
        project={projectA}
        theme="nekode-flat"
        quickThemeSwitch={true}
        onThemeChange={vi.fn()}
        onToggleBottom={vi.fn()}
      />,
    )
    const switcher = screen.getByTestId(TEST_ID.statusThemeSwitcher)
    const toggle = screen.getByTestId(TEST_ID.statusTerminalToggle)
    expect(switcher.className).toContain('ml-auto')
    expect(toggle.className).not.toContain('ml-auto')
  })

  it('calls onToggleBottom when clicked', () => {
    const onToggle = vi.fn()
    render(<StatusBar app={app} project={projectA} onToggleBottom={onToggle} />)
    const toggle = screen.getByTestId(TEST_ID.statusTerminalToggle)
    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('reflects open state when bottomOpen is true', () => {
    render(<StatusBar app={app} project={projectA} bottomOpen={true} onToggleBottom={vi.fn()} />)
    const toggle = screen.getByTestId(TEST_ID.statusTerminalToggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(toggle.getAttribute('aria-label')).toBe('Close bottom terminal')
    expect(toggle.getAttribute('title')).toBe('Close bottom terminal (Ctrl+`)')
    expect(toggle.className).toContain('bg-highlight')
  })

  it('renders bottom terminal toggle on the right even when project is null', () => {
    render(<StatusBar app={app} project={null} onToggleBottom={vi.fn()} />)
    const toggle = screen.getByTestId(TEST_ID.statusTerminalToggle)
    expect(toggle).toBeTruthy()
    // The icon row carries the auto margin; the toggle sits flush inside it.
    expect(toggle.parentElement?.className).toContain('ml-auto')
  })
})

describe('status bar — panel toggles', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
  })
  afterEach(() => {
    cleanup()
  })

  function renderCluster(options?: { theme?: boolean; rightEnabled?: boolean }): {
    onToggleLeft: ReturnType<typeof vi.fn>
    onToggleRight: ReturnType<typeof vi.fn>
    onToggleBottom: ReturnType<typeof vi.fn>
  } {
    const onToggleLeft = vi.fn()
    const onToggleRight = vi.fn()
    const onToggleBottom = vi.fn()
    render(
      <StatusBar
        app={app}
        project={projectA}
        theme="nekode-flat"
        quickThemeSwitch={options?.theme ?? false}
        onThemeChange={options?.theme ? vi.fn() : undefined}
        leftOpen
        rightOpen={false}
        rightToggleEnabled={options?.rightEnabled ?? true}
        onToggleLeft={onToggleLeft}
        onToggleRight={onToggleRight}
        bottomOpen={false}
        onToggleBottom={onToggleBottom}
      />,
    )
    return { onToggleLeft, onToggleRight, onToggleBottom }
  }

  it('orders terminal, left, and right as 20 by 20 buttons with 13 px icons', () => {
    renderCluster()
    const left = screen.getByTestId(TEST_ID.statusLeftToggle)
    const right = screen.getByTestId(TEST_ID.statusRightToggle)
    const terminal = screen.getByTestId(TEST_ID.statusTerminalToggle)
    const group = left.parentElement
    expect(group?.className).toContain('ml-auto')
    expect(terminal.compareDocumentPosition(left) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    for (const button of [left, right, terminal]) {
      expect(button.className).toContain('h-5')
      expect(button.className).toContain('w-5')
      expect(button.querySelector('svg')?.getAttribute('width')).toBe('13')
      expect(button.className).not.toContain('ml-auto')
    }
    expect(left.getAttribute('aria-pressed')).toBe('true')
    expect(left.className).toContain('bg-highlight')
    expect(right.getAttribute('aria-pressed')).toBe('false')
    expect(left.getAttribute('aria-label')).toBe('Hide left panel')
    expect(left.getAttribute('title')).toBe('Hide left panel (Ctrl+B)')
    expect(right.getAttribute('aria-label')).toBe('Show right panel')
    expect(right.getAttribute('title')).toBe('Show right panel (Ctrl+Alt+B)')
    expect(terminal.getAttribute('aria-label')).toBe('Open bottom terminal')
    expect(terminal.getAttribute('title')).toBe('Open bottom terminal (Ctrl+`)')
  })

  it('keeps ml-auto on the theme switcher and not on the icon group', () => {
    renderCluster({ theme: true })
    const switcher = screen.getByTestId(TEST_ID.statusThemeSwitcher)
    const group = screen.getByTestId(TEST_ID.statusLeftToggle).parentElement
    expect(switcher.className).toContain('ml-auto')
    expect(group?.className).not.toContain('ml-auto')
    expect(screen.getByTestId(TEST_ID.statusTerminalToggle).className).not.toContain('ml-auto')
  })

  it('does not call the right toggle when that icon is disabled', () => {
    const { onToggleLeft, onToggleRight, onToggleBottom } = renderCluster({ rightEnabled: false })
    const right = screen.getByTestId(TEST_ID.statusRightToggle)
    expect(right.hasAttribute('disabled')).toBe(true)
    fireEvent.click(right)
    expect(onToggleRight).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId(TEST_ID.statusLeftToggle))
    fireEvent.click(screen.getByTestId(TEST_ID.statusTerminalToggle))
    expect(onToggleLeft).toHaveBeenCalledTimes(1)
    expect(onToggleBottom).toHaveBeenCalledTimes(1)
  })
})

describe('status bar — window screenshot (window-screenshot-terminal-clipboard)', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('hides the button without a notice callback', () => {
    render(<StatusBar app={createAppApiStub()} project={null} />)
    expect(screen.queryByTestId(TEST_ID.statusScreenshot)).toBeNull()
  })

  it('copies once per click while in flight, then shows Copied briefly', async () => {
    const app = createAppApiStub()
    let resolve: () => void = () => undefined
    vi.mocked(app.window.copyScreenshot).mockImplementation(
      () =>
        new Promise<void>((done) => {
          resolve = done
        }),
    )
    render(<StatusBar app={app} project={null} onScreenshotError={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Copy window screenshot' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(app.window.copyScreenshot).toHaveBeenCalledOnce()
    resolve()
    await waitFor(() => expect(button.textContent).toBe('Copied'))
    await waitFor(() => expect(button.textContent).toBe(''), {
      timeout: SCREENSHOT_CONFIRM_MS + 1000,
    })
    fireEvent.click(button)
    expect(app.window.copyScreenshot).toHaveBeenCalledTimes(2)
  })

  it('reports a failed capture through the notice callback', async () => {
    const app = createAppApiStub()
    vi.mocked(app.window.copyScreenshot).mockRejectedValue(new Error('boom'))
    const onScreenshotError = vi.fn()
    render(<StatusBar app={app} project={null} onScreenshotError={onScreenshotError} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy window screenshot' }))
    await waitFor(() =>
      expect(onScreenshotError).toHaveBeenCalledWith('Failed to copy the window screenshot.'),
    )
    expect(screen.getByRole('button', { name: 'Copy window screenshot' }).textContent).toBe('')
  })

  it('leads the right-side icon row, flush with the toggles', () => {
    render(
      <StatusBar
        app={createAppApiStub()}
        project={null}
        onScreenshotError={vi.fn()}
        theme={BASE_THEME_ID}
        quickThemeSwitch
        onThemeChange={vi.fn()}
        onToggleBottom={vi.fn()}
        onToggleLeft={vi.fn()}
        onToggleRight={vi.fn()}
      />,
    )
    const row = screen.getByTestId(TEST_ID.statusIconRow)
    expect(Array.from(row.querySelectorAll('button')).map((b) => b.dataset.testid)).toEqual([
      TEST_ID.statusScreenshot,
      TEST_ID.statusTerminalToggle,
      TEST_ID.statusLeftToggle,
      TEST_ID.statusRightToggle,
    ])
    // One auto margin only (the theme switcher), so the row stays contiguous.
    expect(screen.getByTestId(TEST_ID.statusBar).querySelectorAll('.ml-auto')).toHaveLength(1)
  })
})

describe('status bar — notification center slot', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders the notification center last in the icon row, after the panel toggles', () => {
    render(
      <StatusBar
        app={createAppApiStub()}
        project={null}
        onToggleBottom={vi.fn()}
        onToggleLeft={vi.fn()}
        onToggleRight={vi.fn()}
        notificationCenter={
          <button type="button" data-testid={TEST_ID.statusNotifications}>
            Notifications
          </button>
        }
      />,
    )
    const row = screen.getByTestId(TEST_ID.statusIconRow)
    expect(Array.from(row.querySelectorAll('button')).map((b) => b.dataset.testid)).toEqual([
      TEST_ID.statusTerminalToggle,
      TEST_ID.statusLeftToggle,
      TEST_ID.statusRightToggle,
      TEST_ID.statusNotifications,
    ])
  })

  it('renders the icon row with only the notification center and keeps it on the right', () => {
    render(
      <StatusBar
        app={createAppApiStub()}
        project={null}
        notificationCenter={
          <button type="button" data-testid={TEST_ID.statusNotifications}>
            Notifications
          </button>
        }
      />,
    )
    const row = screen.getByTestId(TEST_ID.statusIconRow)
    expect(row.className).toContain('ml-auto')
    expect(screen.getByTestId(TEST_ID.statusNotifications)).toBeTruthy()
  })
})
