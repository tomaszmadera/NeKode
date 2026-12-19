import type { ChatInfo } from '@shared/ipc-contract'
import { projectEnvironment } from '@shared/project-environment'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testIdFor } from '../../lib/test-ids'
import { SessionTile } from './SessionTile'

// Session tile context readout (spec left-panel Behaviour): the tile shows the
// count in use and changes colour at 160k and 180k. No number means no real
// transcript, and then nothing renders (never a placeholder).
afterEach(cleanup)

const chat: ChatInfo = { id: 'c1', projectId: 'p1', name: '[PS7] Claude', agentName: 'Claude' }

function tile(
  contextTokens?: number,
  overrides: Partial<React.ComponentProps<typeof SessionTile>> = {},
): React.JSX.Element {
  return (
    <SessionTile
      chat={chat}
      label="Build the meter"
      projectName="Demo"
      folderName="demo"
      projectColor="#8b93f8"
      initials="DE"
      status="idle"
      active={false}
      contextTokens={contextTokens}
      attentionVisible={false}
      recentOutput={false}
      onSelect={vi.fn()}
      {...overrides}
    />
  )
}

describe('SessionTile context meter', () => {
  it('renders the count in use with a normal level far from the limit', () => {
    render(tile(64_611))
    const meter = screen.getByTestId(testIdFor.chatContext(chat.id))
    expect(meter.textContent).toBe('64.6k')
    expect(meter.getAttribute('data-level')).toBe('normal')
    expect(meter.getAttribute('title')).toContain('64,611 tokens')
  })

  it('switches to warning at 160k and critical at 180k', () => {
    const { rerender } = render(tile(160_000))
    expect(screen.getByTestId(testIdFor.chatContext(chat.id)).getAttribute('data-level')).toBe(
      'warning',
    )
    rerender(tile(180_000))
    expect(screen.getByTestId(testIdFor.chatContext(chat.id)).getAttribute('data-level')).toBe(
      'critical',
    )
  })

  it('renders nothing when the transcript is unavailable', () => {
    render(tile(undefined))
    expect(screen.queryByTestId(testIdFor.chatContext(chat.id))).toBeNull()
  })
})

describe('SessionTile shell, agent, and environment labels', () => {
  it.each([
    ['[PS7]', 'ps7'],
    ['[PS5]', 'ps5'],
    ['[bash]', 'bash'],
    ['[zsh]', 'zsh'],
  ])('renders the real shell label for %s instead of hardcoded pwsh', (name, expected) => {
    render(
      tile(undefined, {
        chat: { id: 'c-shell', projectId: 'p1', name },
        label: 'Terminal',
        environment: projectEnvironment('F:/projects/NeKode'),
      }),
    )
    const row = screen.getByTestId(testIdFor.chatRow('c-shell'))
    expect(row.querySelector('.nk-session-shell')?.textContent).toBe(expected)
    expect(row.textContent).not.toContain('pwsh')
  })

  it('omits the shell label for SSH sessions, WSL environment prefixes, and unprefixed chats', () => {
    const sshEnv = projectEnvironment('ssh://tomek@minipc/srv/app')
    const { rerender } = render(
      tile(undefined, {
        chat: { id: 'c-ssh', projectId: 'p1', name: '[SSH]' },
        label: 'Terminal',
        flat: true,
        environment: sshEnv,
      }),
    )
    const sshRow = screen.getByTestId(testIdFor.chatRow('c-ssh'))
    expect(sshRow.querySelector('.nk-session-shell')).toBeNull()
    expect(sshRow.textContent).not.toContain('pwsh')
    const sshBadge = sshRow.querySelector('.nk-session-env-badge')
    expect(sshBadge?.textContent).toBe('SSH')
    expect(sshBadge?.getAttribute('title')).toBe('SSH: tomek@minipc')

    rerender(
      tile(undefined, {
        chat: { id: 'c-wsl', projectId: 'p1', name: '[WSL]' },
        label: 'Terminal',
        flat: true,
        environment: projectEnvironment('\\\\wsl$\\Ubuntu\\home\\user\\repo'),
      }),
    )
    const wslRow = screen.getByTestId(testIdFor.chatRow('c-wsl'))
    expect(wslRow.querySelector('.nk-session-shell')).toBeNull()
    const wslBadge = wslRow.querySelector('.nk-session-env-badge')
    expect(wslBadge?.textContent).toBe('WSL')
    expect(wslBadge?.getAttribute('title')).toBe('WSL: Ubuntu')

    rerender(
      tile(undefined, {
        chat: { id: 'c-plain', projectId: 'p1', name: 'Custom name' },
        label: 'Custom name',
        flat: true,
        environment: projectEnvironment('F:/projects/NeKode'),
      }),
    )
    const plainRow = screen.getByTestId(testIdFor.chatRow('c-plain'))
    expect(plainRow.querySelector('.nk-session-shell')).toBeNull()
    expect(plainRow.querySelector('.nk-session-env-badge')).toBeNull()
  })

  it('renders the default SSH second line as destination:folder with the badge', () => {
    render(
      tile(undefined, {
        chat: { id: 'c-ssh-default', projectId: 'p1', name: '[SSH]' },
        label: 'Terminal',
        folderName: 'tomek',
        flat: true,
        environment: projectEnvironment('ssh://tomek@laptop/home/tomek'),
      }),
    )
    const meta = screen
      .getByTestId(testIdFor.chatRow('c-ssh-default'))
      .querySelector('.nk-session-meta')
    expect(meta?.textContent).toBe('tomek@laptop:tomek SSH')
    const badge = meta?.querySelector('.nk-session-env-badge')
    expect(badge?.textContent).toBe('SSH')
    expect(badge?.getAttribute('title')).toBe('SSH: tomek@laptop')
  })

  it('shows the reported directory with its full path as hover text (ssh-session-cwd)', () => {
    render(
      tile(undefined, {
        chat: { id: 'c-ssh-cwd', projectId: 'p1', name: '[SSH]' },
        label: 'Terminal',
        folderName: 'tomek',
        flat: true,
        environment: projectEnvironment('ssh://tomek@laptop/home/tomek'),
        reportedCwd: '/home/tomek/Workspace/NeKode',
      }),
    )
    const row = screen.getByTestId(testIdFor.chatRow('c-ssh-cwd'))
    const meta = row.querySelector('.nk-session-meta')
    expect(meta?.textContent).toBe('tomek@laptop:tomek/Workspace/NeKode SSH')
    expect(meta?.querySelector('.nk-session-folder')?.getAttribute('title')).toBe(
      '/home/tomek/Workspace/NeKode',
    )
    expect(row.getAttribute('aria-label')).not.toContain('Workspace')
  })

  it('keeps a blank SSH second line when the template renders to nothing', () => {
    render(
      tile(undefined, {
        chat: { id: 'c-ssh-blank', projectId: 'p1', name: '[SSH]' },
        label: 'Terminal',
        flat: true,
        environment: projectEnvironment('ssh://laptop/home/tomek'),
        sshTileTemplate: '{user}',
      }),
    )
    const meta = screen
      .getByTestId(testIdFor.chatRow('c-ssh-blank'))
      .querySelector('.nk-session-meta')
    expect(meta?.textContent).toBe('\u00a0')
  })

  it('renders a custom SSH template without a badge and leaves WSL and Local unchanged', () => {
    const { rerender } = render(
      tile(undefined, {
        chat: { id: 'c-ssh-custom', projectId: 'p1', name: '[SSH]' },
        label: 'Terminal',
        flat: true,
        environment: projectEnvironment('ssh://tomek@laptop/home/tomek'),
        sshTileTemplate: '{user}@{host} {path}',
      }),
    )
    const meta = screen
      .getByTestId(testIdFor.chatRow('c-ssh-custom'))
      .querySelector('.nk-session-meta')
    expect(meta?.textContent).toBe('tomek@laptop /home/tomek')
    expect(meta?.querySelector('.nk-session-env-badge')).toBeNull()

    rerender(
      tile(undefined, {
        chat: { id: 'c-wsl-custom', projectId: 'p1', name: '[WSL]' },
        label: 'Terminal',
        folderName: 'repo',
        flat: true,
        environment: projectEnvironment('\\\\wsl$\\Ubuntu\\home\\user\\repo'),
        sshTileTemplate: '{user}@{host} {path}',
      }),
    )
    const wslMeta = screen
      .getByTestId(testIdFor.chatRow('c-wsl-custom'))
      .querySelector('.nk-session-meta')
    expect(wslMeta?.textContent).toBe('repoWSL')

    rerender(
      tile(undefined, {
        chat: { id: 'c-local-custom', projectId: 'p1', name: 'Custom' },
        label: 'Custom',
        folderName: 'NeKode',
        flat: true,
        environment: projectEnvironment('F:/projects/NeKode'),
        sshTileTemplate: '{user}@{host} {path}',
      }),
    )
    const localMeta = screen
      .getByTestId(testIdFor.chatRow('c-local-custom'))
      .querySelector('.nk-session-meta')
    expect(localMeta?.textContent).toBe('NeKode')
  })

  it('keeps an explicit Linux shell label alongside the WSL environment badge', () => {
    render(
      tile(undefined, {
        chat: { id: 'c-wsl-fish', projectId: 'p1', name: '[fish]' },
        label: 'Terminal',
        flat: true,
        environment: projectEnvironment('\\\\wsl$\\Ubuntu\\home\\user\\repo'),
      }),
    )
    const row = screen.getByTestId(testIdFor.chatRow('c-wsl-fish'))
    expect(row.querySelector('.nk-session-shell')?.textContent).toBe('fish')
    expect(row.querySelector('.nk-session-env-badge')?.textContent).toBe('WSL')
  })

  it('hides the environment badge in nested Projects view', () => {
    render(
      tile(undefined, {
        chat: { id: 'c-ssh-nested', projectId: 'p1', name: '[SSH]' },
        label: 'Terminal',
        flat: false,
        environment: projectEnvironment('ssh://tomek@minipc/srv/app'),
      }),
    )
    const row = screen.getByTestId(testIdFor.chatRow('c-ssh-nested'))
    expect(row.querySelector('.nk-session-env-badge')).toBeNull()
  })

  it('renders AntiGravity as agy in the agent badge while preserving full accessible name', () => {
    render(
      tile(undefined, {
        chat: {
          id: 'c-agy',
          projectId: 'p1',
          name: '[PS7] AntiGravity',
          taskRef: 'NEKODE-201',
          agentName: 'AntiGravity',
        },
        label: 'NEKODE-201',
      }),
    )
    const row = screen.getByTestId(testIdFor.chatRow('c-agy'))
    expect(row.querySelector('.nk-agent-badge')?.textContent).toBe('agy')
    expect(row.getAttribute('aria-label')).toContain('AntiGravity')
  })
})

// Behaviour 8 focus rule on the tile side (spec session-titles): after an
// Enter save, focus returns to the tile only while it is on nothing or inside
// the tile. The saving field is disabled, so a browser drops its focus to
// nothing (a blur without relatedTarget, which sets no focus-left flag); a
// later move to another element must survive the end of the save.
describe('SessionTile rename focus', () => {
  function renaming(
    busy: boolean,
    onSubmit = vi.fn(),
  ): Partial<React.ComponentProps<typeof SessionTile>> {
    return {
      rename: { initialValue: 'Build', error: null, busy, onSubmit, onCancel: vi.fn() },
    }
  }

  function saveWithEnterThenDropFocus(rerender: (ui: React.ReactElement) => void): void {
    const onSubmit = vi.fn()
    rerender(tile(undefined, renaming(false, onSubmit)))
    const input = screen.getByTestId(testIdFor.chatRenameInput(chat.id)) as HTMLInputElement
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('Build')
    rerender(tile(undefined, renaming(true, onSubmit)))
    expect(input.disabled).toBe(true)
    // jsdom keeps focus on a disabled field and ignores blur() on it. Focus
    // moves to a temporary element inside the editor (a blur that sets no
    // focus-left flag, like the browser's drop) and then to nothing.
    const temporary = document.createElement('button')
    input.parentElement?.appendChild(temporary)
    act(() => temporary.focus())
    temporary.remove()
    expect(document.activeElement).toBe(document.body)
  }

  it('keeps focus where the user moved it while an Enter save was in flight', () => {
    const { rerender } = render(tile(undefined))
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    try {
      saveWithEnterThenDropFocus(rerender)
      act(() => outside.focus())
      rerender(tile(undefined))
      expect(document.activeElement).toBe(outside)
    } finally {
      outside.remove()
    }
  })

  it('returns focus to the tile after an Enter save when focus stayed on nothing', () => {
    const { rerender } = render(tile(undefined))
    saveWithEnterThenDropFocus(rerender)
    rerender(tile(undefined))
    expect(document.activeElement).toBe(screen.getByTestId(testIdFor.chatRow(chat.id)))
  })
})
