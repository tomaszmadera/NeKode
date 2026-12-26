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
      projectColor="#8b93f8"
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

const SSH_APP = projectEnvironment('ssh://tomek@laptop:2222/srv/app')
const WSL_APP = projectEnvironment('\\\\wsl$\\Ubuntu\\home\\user\\repo')
const row = (): HTMLElement => screen.getByTestId(testIdFor.chatRow(chat.id))
const parts = (): Array<string | null> =>
  Array.from(row().querySelectorAll('.nk-session-where > *'), (part) => part.textContent)

describe('SessionTile lines', () => {
  it.each([
    ['local', projectEnvironment('F:/projects/NeKode'), ['permission', 'Claude']],
    ['WSL', WSL_APP, ['WSL', 'permission', 'Claude']],
    ['SSH', SSH_APP, ['SSH', 'permission', 'Claude']],
  ])('shows tag, project and app in Sessions for a %s session', (_kind, environment, expected) => {
    render(tile(undefined, { projectName: 'permission', flat: true, environment }))
    expect(parts()).toEqual(expected)
    expect(row().querySelector('.nk-session-path')).toBeNull()
  })

  it.each([
    ['local', projectEnvironment('F:/projects/NeKode')],
    ['WSL', WSL_APP],
  ])('ignores a saved SSH template for a %s session', (_kind, environment) => {
    const props = { projectName: 'permission', flat: true, environment }
    const { rerender } = render(tile(undefined, props))
    const builtIn = parts()
    rerender(tile(undefined, { ...props, sshTileTemplate: '{destination}' }))
    expect(parts()).toEqual(builtIn)
  })

  it('shows only the app under a project, and Terminal without an agent', () => {
    const { rerender } = render(tile(undefined, { environment: SSH_APP }))
    expect(parts()).toEqual(['Claude'])
    rerender(tile(undefined, { chat: { id: 'c1', projectId: 'p1', name: '[PS7]' } }))
    expect(parts()).toEqual(['Terminal'])
    expect(row().textContent).not.toContain('PS7')
  })

  it('adds the ~ line only to an SSH project named like its destination', () => {
    const home = {
      projectName: 'tomek@laptop',
      flat: true,
      environment: projectEnvironment('ssh://tomek@laptop/home/tomek'),
    }
    const { rerender } = render(tile(undefined, home))
    expect(row().querySelector('.nk-session-path')?.textContent).toBe('~')
    expect(row().getAttribute('title')).toBe('Build the meter, SSH tomek@laptop, Claude, idle, ~')
    rerender(tile(undefined, { ...home, flat: false }))
    expect(row().querySelector('.nk-session-path')).toBeNull()
    rerender(tile(undefined, { ...home, sshTileTemplate: '{destination}' }))
    expect(row().querySelector('.nk-session-path')).toBeNull()
  })

  it.each([
    ['laptop', 'ssh://laptop/srv/laptop', 'SSH laptop, laptop', '/srv/laptop'],
    [
      'tomek@laptop',
      'ssh://tomek@laptop/srv/tomek@laptop',
      'SSH tomek@laptop, tomek@laptop',
      '/srv/tomek@laptop',
    ],
  ])(
    'gives the folder of a project in a folder named %s like its host',
    (projectName, path, place, folder) => {
      render(tile(undefined, { projectName, flat: true, environment: projectEnvironment(path) }))
      expect(row().querySelector('.nk-session-path')).toBeNull()
      const text = `Build the meter, ${place}, Claude, idle, ${folder}`
      expect(row().getAttribute('title')).toBe(text)
      expect(row().getAttribute('aria-label')).toBe(text)
    },
  )
})

describe('SessionTile hover text and accessible name', () => {
  it.each([
    ['local', projectEnvironment('F:/projects/NeKode'), 'Demo, Claude, idle'],
    ['SSH', SSH_APP, 'SSH tomek@laptop, Demo, Claude, idle, /srv/app'],
    ['WSL', WSL_APP, 'WSL, Demo, Claude, idle, /home/user/repo'],
  ])('names the place, app and state of a %s session in Sessions', (_kind, environment, rest) => {
    render(tile(undefined, { flat: true, environment }))
    expect(row().getAttribute('title')).toBe(`Build the meter, ${rest}`)
    expect(row().getAttribute('aria-label')).toBe(`Build the meter, ${rest}`)
  })

  it('names the reason to wait, or waiting for input without one', () => {
    const waiting = { status: 'waiting' as const, attentionVisible: true }
    const { rerender } = render(tile(undefined, { ...waiting, attentionMessage: 'Allow edit?' }))
    expect(row().getAttribute('title')).toBe('Build the meter, Claude, Allow edit?')
    expect(row().querySelector('.nk-session-where')?.textContent).toBe('Claude')
    rerender(tile(undefined, { ...waiting, attentionMessage: null }))
    expect(row().getAttribute('title')).toBe('Build the meter, Claude, waiting for input')
  })

  it('keeps the attention text out of a failed tile', () => {
    render(
      tile(undefined, {
        status: 'failed',
        attentionVisible: true,
        attentionMessage: 'Allow edit?',
      }),
    )
    expect(row().getAttribute('aria-label')).toBe('Build the meter, Claude, did not start')
    expect(screen.queryByTestId(testIdFor.chatAttentionBadge(chat.id))).toBeNull()
  })
})

describe('SessionTile saved SSH template', () => {
  it('shows the reported directory with its full path as hover text (ssh-session-cwd)', () => {
    render(
      tile(undefined, {
        chat: { id: 'c-ssh-cwd', projectId: 'p1', name: '[SSH]' },
        label: 'Terminal',
        flat: true,
        environment: projectEnvironment('ssh://tomek@laptop/home/tomek'),
        sshTileTemplate: '{destination}:{cwd} {badge}',
        reportedCwd: '/home/tomek/Workspace/NeKode',
      }),
    )
    const sshRow = screen.getByTestId(testIdFor.chatRow('c-ssh-cwd'))
    const meta = sshRow.querySelector('.nk-session-meta')
    expect(meta?.textContent).toBe('tomek@laptop:tomek/Workspace/NeKode SSH')
    expect(meta?.querySelector('.nk-session-folder')?.getAttribute('title')).toBe(
      '/home/tomek/Workspace/NeKode',
    )
    expect(sshRow.getAttribute('aria-label')).not.toContain('Workspace')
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

  it('renders a custom SSH template without a badge', () => {
    render(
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

  it('keeps the open-session look while renaming', () => {
    const { rerender } = render(tile(undefined, { ...renaming(false), active: true }))
    expect(row().getAttribute('aria-current')).toBe('true')
    rerender(tile(undefined, { ...renaming(false), active: false }))
    expect(row().getAttribute('aria-current')).toBe('false')
  })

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
