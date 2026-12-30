import type { ActionControl, ActionInput, AppApi } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type React from 'react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub, skillPreviewStub } from '../../test/app-api-stub'
import { renderWithSettings } from '../../test/render-with-settings'
import { type ActionDrafts, ActionSettings } from './ActionSettings'

afterEach(cleanup)

const PS_LABEL = 'Run as a PowerShell script'

// Minimal shell surface for the Shell tab (the default tab runs one detection
// on entry, spec project-shell-selection): these tests exercise the Actions
// tab, so the mocks only need to resolve without probing.
function shellAppMock(): AppApi {
  return {
    terminals: {
      shellDetect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
      shellAddCustom: vi.fn(),
    },
    state: {},
    kanban: {
      adaptersList: vi.fn().mockResolvedValue([]),
      getConfig: vi.fn().mockResolvedValue({ adapterId: null, values: {}, secretKeys: [] }),
    },
  } as unknown as AppApi
}

describe('PowerShell action option', () => {
  // One full save/edit cycle proves the command wrapping, the edit round-trip
  // and the fresh-form checkbox state. The run-mode passthrough varies per
  // mode in the 3-row table below instead of re-running this cycle three times.
  it('saves a PowerShell command and supports editing and disabling it', async () => {
    const command = '"./scripts/zażółć 🐱/start.ps1" -Name "Example value"'
    const create = vi.fn().mockResolvedValue({})
    const update = vi.fn().mockResolvedValue({})
    const app = { ...shellAppMock(), actions: { create, update } } as unknown as AppApi
    const props = {
      app,
      actions: [] as ActionControl[],
      projectId: null,
      projectPath: null,
      onRefresh: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    }
    const view = renderWithSettings(<ActionSettings {...props} />)
    // The modal opens on the Shell tab; the action form lives on the
    // Actions tab.
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Example' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), { target: { value: command } })
    fireEvent.change(screen.getByLabelText('Run in'), { target: { value: 'background' } })
    fireEvent.click(screen.getByLabelText(PS_LABEL))
    // Checkbox state is read by role/label, never by DOM position.
    expect(screen.getByLabelText(PS_LABEL).getAttribute('aria-checked') === 'true').toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    const saved = create.mock.calls[0][0] as ActionInput
    expect(saved.runMode).toBe('background')
    expect(saved.command).toBe(
      'powershell -NoProfile -ExecutionPolicy Bypass -File "./scripts/zażółć 🐱/start.ps1" -Name "Example value"',
    )
    await waitFor(() => expect(screen.queryByLabelText('Command (required)')).toBeNull())

    view.rerender(
      <ActionSettings
        {...props}
        actions={[{ ...saved, id: 'a1', source: 'database' } as ActionControl]}
      />,
    )
    expect(screen.getByText(command)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect((screen.getByLabelText('Command (required)') as HTMLInputElement).value).toBe(command)
    expect(screen.getByLabelText(PS_LABEL).getAttribute('aria-checked') === 'true').toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('a1', saved))
    await waitFor(() => expect(screen.queryByLabelText('Command (required)')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByLabelText(PS_LABEL))
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith('a1', expect.objectContaining({ command })),
    )
    await waitFor(() => expect(screen.queryByLabelText('Command (required)')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    expect(screen.getByLabelText(PS_LABEL).getAttribute('aria-checked') === 'true').toBe(false)
  })

  it.each([
    ['background'],
    ['new-terminal'],
    ['bottom-terminal'],
    ['current-terminal'],
    ['modal'],
  ] as const)('passes the %s runMode through to the save payload', async (runMode) => {
    const create = vi.fn().mockResolvedValue({})
    const app = {
      ...shellAppMock(),
      actions: { create, update: vi.fn().mockResolvedValue({}) },
    } as unknown as AppApi
    renderWithSettings(
      <ActionSettings
        app={app}
        actions={[] as ActionControl[]}
        projectId={null}
        projectPath={null}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Example' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'pnpm build' },
    })
    fireEvent.change(screen.getByLabelText('Run in'), { target: { value: runMode } })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect((create.mock.calls[0][0] as ActionInput).runMode).toBe(runMode)
  })
})

describe('Kanban tab shell', () => {
  function kanbanAppMock(): AppApi {
    return {
      terminals: {
        shellDetect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
        shellAddCustom: vi.fn(),
      },
      kanban: {
        adaptersList: vi.fn().mockResolvedValue([]),
        getConfig: vi.fn().mockResolvedValue({ adapterId: null, values: {}, secretKeys: [] }),
        setConfig: vi.fn(),
        test: vi.fn(),
        listBoard: vi.fn(),
        createItem: vi.fn(),
        updateItem: vi.fn(),
      },
      state: { get: vi.fn().mockResolvedValue(null), set: vi.fn() },
      dialogs: { pickDirectory: vi.fn().mockResolvedValue(null) },
    } as unknown as AppApi
  }

  it('separates Work items and Work record and keeps instructions out of Project Settings', async () => {
    const app = { ...createAppApiStub(), ...kanbanAppMock() } as AppApi
    renderWithSettings(
      <ActionSettings
        app={app}
        actions={[] as ActionControl[]}
        projectId="p1"
        projectPath="D:/p"
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onClose={vi.fn()}
      />,
    )
    const kanbanTab = screen.getByTestId(TEST_ID.settingsKanbanTab)
    const workRecordTab = screen.getByTestId(TEST_ID.settingsWorkRecordTab)
    expect(kanbanTab.textContent).toBe('Work items')
    expect(workRecordTab.textContent).toBe('Work record')

    fireEvent.click(kanbanTab)
    await screen.findByTestId(TEST_ID.settingsKanbanPanel)
    expect(screen.queryByText('Handoff and instructions')).toBeNull()

    fireEvent.click(workRecordTab)
    await screen.findByTestId('project-resume-settings')
    expect(screen.queryByText('Handoff and instructions')).toBeNull()

    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    expect(screen.queryByTestId(TEST_ID.settingsKanbanPanel)).toBeNull()
    expect(screen.queryByTestId('project-resume-settings')).toBeNull()
  })

  it('Escape in the Teach agents dialog closes only that dialog, and not while the write runs', async () => {
    let finish: (value?: unknown) => void = () => undefined
    const writeSkill = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const base = kanbanAppMock()
    const app = {
      ...base,
      kanban: {
        ...base.kanban,
        adaptersList: vi
          .fn()
          .mockResolvedValue([{ id: 'local-file', name: 'Local file', configSchema: [] }]),
        getConfig: vi
          .fn()
          .mockResolvedValue({ adapterId: 'local-file', values: {}, secretKeys: [] }),
        skillPreview: vi.fn().mockResolvedValue(skillPreviewStub()),
        writeSkill,
      },
      agentProfiles: { get: vi.fn().mockResolvedValue({ defaultId: null, profiles: [] }) },
    } as unknown as AppApi
    const onClose = vi.fn()
    renderWithSettings(
      <ActionSettings
        app={app}
        actions={[] as ActionControl[]}
        projectId="p1"
        projectPath="D:/p"
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        initialTab="kanban"
        onClose={onClose}
      />,
    )
    fireEvent.click(await screen.findByTestId(TEST_ID.settingsKanbanTeachAgents))
    const firstDialog = await screen.findByTestId(TEST_ID.confirmDialog)
    // ConfirmDialog moves focus in a passive effect, which can run after
    // findBy resolves. Escape is sent to the focused element, so wait for it.
    await waitFor(() => expect(firstDialog.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    await waitFor(() =>
      expect(
        (screen.getByTestId(TEST_ID.settingsKanbanTeachAgents) as HTMLButtonElement).disabled,
      ).toBe(false),
    )
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanTeachAgents))
    const dialog = await screen.findByTestId(TEST_ID.confirmDialog)
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogConfirm))
    await waitFor(() => expect(writeSkill).toHaveBeenCalledTimes(1))
    // Chromium drops focus from a `disabled` button (jsdom does not), which
    // would send Escape to the Project Settings window listener.
    expect(screen.getByTestId(TEST_ID.confirmDialogConfirm).hasAttribute('disabled')).toBe(false)
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    expect(screen.getByTestId(TEST_ID.confirmDialog)).toBe(dialog)
    expect(onClose).not.toHaveBeenCalled()

    finish()
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
  })

  it('opens on the requested tab when an initialTab is passed (board Configure)', async () => {
    const props = {
      app: kanbanAppMock(),
      actions: [] as ActionControl[],
      projectId: 'p1',
      projectPath: 'D:/p',
      onRefresh: vi.fn().mockResolvedValue(undefined),
      initialTab: 'kanban' as const,
      onClose: vi.fn(),
    }
    renderWithSettings(<ActionSettings {...props} />)
    // No click: the dialog mounts directly on the Kanban tab.
    expect(screen.getByTestId(TEST_ID.settingsKanbanTab).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByTestId(TEST_ID.settingsKanbanPanel)).toBeTruthy()
    expect(screen.queryByText('Handoff and instructions')).toBeNull()
  })

  it('shows chat, task and headless choices on the same AI profiles tab', async () => {
    const selectionGet = vi.fn().mockResolvedValue({ version: 1, selectedIds: [], defaultId: null })
    const app = {
      ...kanbanAppMock(),
      agentProfiles: {
        libraryGet: vi.fn().mockResolvedValue({ version: 1, profiles: [] }),
        selectionGet,
        selectionSet: vi.fn(),
      },
      ai: {
        selectionGet: vi
          .fn()
          .mockResolvedValue({ version: 1, defaultProfileId: null, consumers: {} }),
        projectSelectionGet: vi.fn().mockResolvedValue({
          version: 1,
          defaultProfileId: null,
          consumers: {},
        }),
        consumersList: vi.fn().mockResolvedValue([]),
      },
    } as unknown as AppApi
    const props = {
      app,
      actions: [] as ActionControl[],
      projectId: 'p1',
      projectPath: 'D:/p',
      onRefresh: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    }
    renderWithSettings(<ActionSettings {...props} />)
    const agentsTab = screen.getByTestId(TEST_ID.settingsAgentsTab)
    expect(agentsTab.textContent).toBe('AI profiles')
    expect(agentsTab.getAttribute('aria-selected')).toBe('false')
    expect(screen.getByRole('tab', { name: 'Shell' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Actions' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Work items' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Kanban' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'AI' })).toBeNull()

    fireEvent.click(agentsTab)
    expect(await screen.findByTestId(TEST_ID.settingsAgentsEmpty)).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'Headless overrides' })).toBeTruthy()
    expect(
      await screen.findByRole('combobox', { name: 'Default headless AI profile' }),
    ).toBeTruthy()
    expect(selectionGet).toHaveBeenCalledWith('p1')
    expect(screen.queryByText('Handoff and instructions')).toBeNull()
    expect(screen.queryByTestId(TEST_ID.settingsKanbanPanel)).toBeNull()

    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    expect(screen.queryByText('Handoff and instructions')).toBeNull()
    expect(screen.queryByTestId(TEST_ID.settingsAgentsPanel)).toBeNull()
  })

  it('places the Step progress tab after Work record and renders its panel', async () => {
    const app = {
      ...kanbanAppMock(),
      taskProgress: {
        adaptersList: vi.fn().mockResolvedValue({ adapters: [], warnings: [] }),
        getBinding: vi.fn().mockResolvedValue({ adapterId: null, config: {} }),
        get: vi.fn().mockResolvedValue(null),
        onChanged: vi.fn(() => () => undefined),
      },
    } as unknown as AppApi
    renderWithSettings(
      <ActionSettings
        app={app}
        actions={[]}
        projectId="p1"
        projectPath="D:/p"
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onClose={vi.fn()}
      />,
    )
    const labels = screen.getAllByRole('tab').map((tab) => tab.textContent)
    expect(labels).toEqual([
      'Shell',
      'Actions',
      'Work items',
      'Work record',
      'Step progress',
      'AI profiles',
    ])
    fireEvent.click(screen.getByTestId(TEST_ID.settingsTaskProgressTab))
    expect(await screen.findByTestId(TEST_ID.settingsTaskProgressEmpty)).toBeTruthy()
    expect(app.taskProgress.getBinding).toHaveBeenCalledWith('p1')
  })
})

describe('action save error handling and duplicate prevention', () => {
  it('clears the form and surfaces refresh failure separately when create succeeds but refresh fails', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'a1' })
    const app = { ...shellAppMock(), actions: { create } } as unknown as AppApi
    const onRefresh = vi.fn().mockRejectedValue(new Error('Network refresh failed'))
    const props = {
      app,
      actions: [] as ActionControl[],
      projectId: null,
      projectPath: null,
      onRefresh,
      onClose: vi.fn(),
    }
    renderWithSettings(<ActionSettings {...props} initialTab="actions" />)
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'My Action' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'echo hello' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))

    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    // Mutation succeeded: form must be cleared so user cannot submit a duplicate
    await waitFor(() => expect(screen.queryByLabelText('Command (required)')).toBeNull())
    // The refresh error must be surfaced to the user in its own message (not "Failed to save action.")
    expect((await screen.findByRole('alert')).textContent).toContain('Failed to refresh actions.')

    // Clicking Add Action creates a fresh form without duplicate submission
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), {
      target: { value: 'Second Action' },
    })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'echo second' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Second Action' }))
  })
})

describe('custom emoji icon selection', () => {
  it('allows selecting custom emoji, entering emoji glyph, saving, and editing without snapping back to none', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'a1' })
    const update = vi.fn().mockResolvedValue({ id: 'a1' })
    const app = { ...shellAppMock(), actions: { create, update } } as unknown as AppApi
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    const props = {
      app,
      actions: [] as ActionControl[],
      projectId: null,
      projectPath: null,
      onRefresh,
      onClose: vi.fn(),
    }
    const view = renderWithSettings(<ActionSettings {...props} initialTab="actions" />)
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), {
      target: { value: 'Emoji Action' },
    })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'echo emoji' },
    })

    const iconSelect = screen.getByTestId(TEST_ID.settingsActionIconSelect)
    fireEvent.change(iconSelect, { target: { value: 'custom' } })

    // The select must stay on "custom" and render the emoji input
    expect((iconSelect as HTMLSelectElement).value).toBe('custom')
    const emojiInput = screen.getByTestId(TEST_ID.settingsActionIconEmoji) as HTMLInputElement
    expect(emojiInput).toBeTruthy()
    expect(emojiInput.value).toBe('')

    // Entering emoji
    fireEvent.change(emojiInput, { target: { value: '🚀' } })
    expect(emojiInput.value).toBe('🚀')
    expect((iconSelect as HTMLSelectElement).value).toBe('custom')

    // Saving creates action with emoji icon
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ icon: '🚀' }))

    // Re-editing action with emoji icon
    const savedAction: ActionControl = {
      id: 'a1',
      source: 'database',
      scope: 'global',
      projectId: null,
      title: 'Emoji Action',
      icon: '🚀',
      group: null,
      command: 'echo emoji',
      cwd: null,
      runMode: 'background',
      confirm: false,
      sortOrder: 0,
    }
    view.rerender(<ActionSettings {...props} actions={[savedAction]} initialTab="actions" />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    const editIconSelect = screen.getByTestId(TEST_ID.settingsActionIconSelect)
    expect((editIconSelect as HTMLSelectElement).value).toBe('custom')
    const editEmojiInput = screen.getByTestId(TEST_ID.settingsActionIconEmoji) as HTMLInputElement
    expect(editEmojiInput.value).toBe('🚀')

    // Clearing emoji input does not snap back to none or hide input
    fireEvent.change(editEmojiInput, { target: { value: '' } })
    expect(editEmojiInput.value).toBe('')
    expect((editIconSelect as HTMLSelectElement).value).toBe('custom')
    expect(screen.getByTestId(TEST_ID.settingsActionIconEmoji)).toBeTruthy()

    // Changing emoji to a new one
    fireEvent.change(editEmojiInput, { target: { value: '⚡' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith('a1', expect.objectContaining({ icon: '⚡' })),
    )
  })

  it('trims emoji icon and saves null when custom emoji is left blank or changed to none', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'a1' })
    const app = { ...shellAppMock(), actions: { create } } as unknown as AppApi
    const props = {
      app,
      actions: [] as ActionControl[],
      projectId: null,
      projectPath: null,
      onRefresh: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    }
    renderWithSettings(<ActionSettings {...props} initialTab="actions" />)

    // Case 1: Custom emoji selected but left blank saves icon: null
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), {
      target: { value: 'Blank Emoji Action' },
    })
    fireEvent.change(screen.getByLabelText('Command (required)'), { target: { value: 'echo 1' } })
    fireEvent.change(screen.getByTestId(TEST_ID.settingsActionIconSelect), {
      target: { value: 'custom' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ icon: null }))

    // Case 2: Custom emoji with whitespace is trimmed
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), {
      target: { value: 'Trimmed Emoji Action' },
    })
    fireEvent.change(screen.getByLabelText('Command (required)'), { target: { value: 'echo 2' } })
    fireEvent.change(screen.getByTestId(TEST_ID.settingsActionIconSelect), {
      target: { value: 'custom' },
    })
    fireEvent.change(screen.getByTestId(TEST_ID.settingsActionIconEmoji), {
      target: { value: '  🚀  ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ icon: '🚀' }))

    // Case 3: Changing from custom back to none hides input and saves icon: null
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), {
      target: { value: 'Reset To None Action' },
    })
    fireEvent.change(screen.getByLabelText('Command (required)'), { target: { value: 'echo 3' } })
    fireEvent.change(screen.getByTestId(TEST_ID.settingsActionIconSelect), {
      target: { value: 'custom' },
    })
    expect(screen.getByTestId(TEST_ID.settingsActionIconEmoji)).toBeTruthy()
    fireEvent.change(screen.getByTestId(TEST_ID.settingsActionIconSelect), {
      target: { value: 'none' },
    })
    expect(screen.queryByTestId(TEST_ID.settingsActionIconEmoji)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3))
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ icon: null }))
  })
})

describe('mutation in-flight guards and duplicate prevention', () => {
  // One parameterized contract for the guarded handlers, one named row per
  // original scenario. Every row keeps the same failure mode provable: a rapid
  // double activation must not start a second mutation, the button is disabled
  // while the mutation is in flight, and it re-enables after resolve and after
  // rejection (unlock on error).
  interface GuardCase {
    /** The control the guard protects. */
    button: HTMLButtonElement
    /** The mutation's call. */
    call: ReturnType<typeof vi.fn>
    /** Resolves the in-flight mutation and asserts the row's completion state. */
    complete: () => Promise<void>
    /** Arms the rejection and re-triggers the mutation; returns the control. */
    rearm: () => HTMLButtonElement
    /** Message the rejected mutation surfaces. */
    errorMessage: string
  }

  function guardProps(
    app: AppApi,
    projectId: string | null = null,
    projectPath: string | null = null,
    actions: ActionControl[] = [],
  ) {
    return {
      app,
      actions,
      projectId,
      projectPath,
      onRefresh: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    }
  }

  // Original scenario: 'blocks rapid double activation of action save, disables
  // button during mutation, and unlocks on error'.
  async function actionSaveCase(): Promise<GuardCase> {
    let resolveCreate: (val: unknown) => void = () => {}
    const create = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        }),
    )
    const app = { ...shellAppMock(), actions: { create } } as unknown as AppApi
    renderWithSettings(<ActionSettings {...guardProps(app)} initialTab="actions" />)
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), {
      target: { value: 'Guarded Action' },
    })
    fireEvent.change(screen.getByLabelText('Command (required)'), { target: { value: 'echo 1' } })
    return {
      button: screen.getByRole('button', { name: 'Save action' }) as HTMLButtonElement,
      call: create,
      complete: async () => {
        resolveCreate({ id: 'a1' })
        // Original non-guard step: a successful save closes the form.
        await waitFor(() => expect(screen.queryByLabelText('Command (required)')).toBeNull())
      },
      rearm: () => {
        create.mockRejectedValueOnce({
          nekodeAppError: true,
          code: 'internal',
          message: 'Backend error',
        })
        fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
        fireEvent.change(screen.getByLabelText('Title (required)'), {
          target: { value: 'Guarded Action 2' },
        })
        fireEvent.change(screen.getByLabelText('Command (required)'), {
          target: { value: 'echo 2' },
        })
        return screen.getByRole('button', { name: 'Save action' }) as HTMLButtonElement
      },
      errorMessage: 'Backend error',
    }
  }

  it('blocks rapid double activation of action remove, disables confirm during mutation, and unlocks on error', async () => {
    let resolveDelete: (val: unknown) => void = () => {}
    const del = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve
        }),
    )
    const action: ActionControl = {
      id: 'a1',
      source: 'database',
      scope: 'global',
      projectId: null,
      title: 'Action 1',
      icon: null,
      group: null,
      command: 'echo 1',
      cwd: null,
      runMode: 'background',
      confirm: false,
      sortOrder: 0,
    }
    const app = { ...shellAppMock(), actions: { delete: del } } as unknown as AppApi
    renderWithSettings(
      <ActionSettings {...guardProps(app, null, null, [action])} initialTab="actions" />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const confirmButton = screen.getByTestId(TEST_ID.confirmDialogConfirm) as HTMLButtonElement
    expect(confirmButton.getAttribute('aria-disabled')).toBeNull()

    // First activation starts the mutation.
    fireEvent.click(confirmButton)
    expect(del).toHaveBeenCalledTimes(1)
    expect(confirmButton.getAttribute('aria-disabled')).toBe('true')

    // Rapid second activation is blocked: one call only.
    fireEvent.click(confirmButton)
    expect(del).toHaveBeenCalledTimes(1)

    // Resolve: dialog closes.
    await act(async () => {
      resolveDelete(undefined)
    })
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull())

    // Rejection: the error surfaces and unlocks.
    del.mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'internal',
      message: 'Delete error',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const retryConfirm = screen.getByTestId(TEST_ID.confirmDialogConfirm)
    fireEvent.click(retryConfirm)
    await screen.findByText('Delete error')
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull())
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(
      false,
    )
  })

  it('asks for confirmation before deleting an action and deletes upon confirmation', async () => {
    const del = vi.fn().mockResolvedValue(undefined)
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    const action: ActionControl = {
      id: 'a1',
      source: 'database',
      scope: 'global',
      projectId: null,
      title: 'Action 1',
      icon: null,
      group: null,
      command: 'echo 1',
      cwd: null,
      runMode: 'background',
      confirm: false,
      sortOrder: 0,
    }
    const app = { ...shellAppMock(), actions: { delete: del } } as unknown as AppApi
    renderWithSettings(
      <ActionSettings
        {...guardProps(app, null, null, [action])}
        onRefresh={onRefresh}
        initialTab="actions"
      />,
    )

    // Click Delete in list: dialog opens, delete has NOT been called
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const dialog = screen.getByTestId(TEST_ID.confirmDialog)
    expect(dialog.textContent).toContain('Delete action "Action 1" from all projects?')
    expect(del).not.toHaveBeenCalled()

    // Cancel closes dialog without deleting
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogCancel))
    expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull()
    expect(del).not.toHaveBeenCalled()

    // Click Delete again and confirm
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogConfirm))
    await waitFor(() => expect(del).toHaveBeenCalledWith('a1'))
    expect(onRefresh).toHaveBeenCalled()
  })

  const guardRows: Array<[string, () => Promise<GuardCase>]> = [['action save', actionSaveCase]]

  it.each(guardRows)(
    'blocks rapid double activation of %s, disables button during mutation, and unlocks on error',
    async (_name, mount) => {
      const guard = await mount()
      expect(guard.button.disabled).toBe(false)

      // First activation starts the mutation.
      fireEvent.click(guard.button)
      expect(guard.call).toHaveBeenCalledTimes(1)
      expect(guard.button.disabled).toBe(true)

      // Rapid second activation is blocked: one call only.
      fireEvent.click(guard.button)
      expect(guard.call).toHaveBeenCalledTimes(1)

      // Resolve: the row's completion state lands and the guard releases.
      await guard.complete()

      // Rejection: the error surfaces and the button unlocks.
      const retryButton = guard.rearm()
      expect(retryButton.disabled).toBe(false)
      fireEvent.click(retryButton)
      await screen.findByText(guard.errorMessage)
      expect(retryButton.disabled).toBe(false)
    },
  )
})

describe('Action group field', () => {
  const existing: ActionControl = {
    id: 'a1',
    source: 'database',
    scope: 'global',
    projectId: null,
    title: 'Build',
    icon: null,
    group: 'Release',
    command: 'pnpm build',
    cwd: null,
    runMode: 'background',
    confirm: false,
    sortOrder: 0,
  }

  function renderSettings(app: AppApi, actions: ActionControl[]) {
    return renderWithSettings(
      <ActionSettings
        app={app}
        actions={actions}
        projectId={null}
        projectPath={null}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onClose={vi.fn()}
      />,
    )
  }

  it('saves a trimmed group and suggests the existing names', async () => {
    const create = vi.fn().mockResolvedValue({})
    const app = {
      ...shellAppMock(),
      actions: { create, update: vi.fn().mockResolvedValue({}) },
    } as unknown as AppApi
    renderSettings(app, [existing])
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))

    expect(screen.getByText(/Group: Release/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    const options = screen
      .getByTestId(TEST_ID.settingsActionGroupOptions)
      .querySelectorAll('option')
    expect([...options].map((option) => option.getAttribute('value'))).toEqual(['Release'])

    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Publish' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'pnpm publish' },
    })
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: '  Release  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))

    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect((create.mock.calls[0][0] as ActionInput).group).toBe('Release')
  })

  it('writes null when the group field is empty', async () => {
    const create = vi.fn().mockResolvedValue({})
    const app = {
      ...shellAppMock(),
      actions: { create, update: vi.fn().mockResolvedValue({}) },
    } as unknown as AppApi
    renderSettings(app, [])
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Lint' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'pnpm lint' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))

    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect((create.mock.calls[0][0] as ActionInput).group).toBeNull()
  })

  it('round-trips the stored group into the edit form', () => {
    const app = {
      ...shellAppMock(),
      actions: { create: vi.fn(), update: vi.fn() },
    } as unknown as AppApi
    renderSettings(app, [existing])
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect((screen.getByLabelText('Group') as HTMLInputElement).value).toBe('Release')
  })

  it('shows the current-terminal mode in the list and the edit form', () => {
    const app = {
      ...shellAppMock(),
      actions: { create: vi.fn(), update: vi.fn() },
    } as unknown as AppApi
    renderSettings(app, [{ ...existing, runMode: 'current-terminal' }])
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    expect(screen.getByText(/Current terminal · global/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect((screen.getByLabelText('Run in') as HTMLSelectElement).value).toBe('current-terminal')
  })

  it('shows the modal mode in the list and round-trips it into the edit form', () => {
    const app = {
      ...shellAppMock(),
      actions: { create: vi.fn(), update: vi.fn() },
    } as unknown as AppApi
    renderSettings(app, [{ ...existing, runMode: 'modal' }])
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    expect(screen.getByText(/Modal · global/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect((screen.getByLabelText('Run in') as HTMLSelectElement).value).toBe('modal')
  })
})

describe('project actions file', () => {
  const base = {
    scope: 'project' as const,
    projectId: 'p1',
    icon: null,
    group: null,
    cwd: null,
    runMode: 'background' as const,
    confirm: false,
    sortOrder: 0,
  }
  const actions: ActionControl[] = [
    { ...base, id: 'db-1', source: 'database', title: 'Build', command: 'make' },
    {
      ...base,
      id: 'file:p1:dev',
      source: 'file',
      title: 'Dev',
      command: 'pnpm dev',
      fileRevision: 2,
      trusted: false,
    },
  ]

  function renderActions(
    fileStatus: React.ComponentProps<typeof ActionSettings>['fileStatus'],
    options: { app?: AppApi; actions?: ActionControl[]; onRefresh?: () => Promise<void> } = {},
  ) {
    const onRefresh = options.onRefresh ?? vi.fn().mockResolvedValue(undefined)
    renderWithSettings(
      <ActionSettings
        app={options.app ?? createAppApiStub()}
        actions={options.actions ?? actions}
        fileStatus={fileStatus}
        projectId="p1"
        projectPath="/repo"
        onRefresh={onRefresh}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    return { onRefresh }
  }

  const ok = { projectId: 'p1', state: 'ok' as const, revision: 2, message: null }
  const conflict = {
    nekodeAppError: true,
    code: 'conflict',
    message: 'The action file changed. Reload and try again.',
  }

  it('marks each project action with its source and offers Edit and Delete for both', () => {
    renderActions(ok)
    expect(screen.getByText('Background · project · Stored in NeKode')).toBeTruthy()
    expect(screen.getByText('Background · project · .nekode/actions.json')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('edits a file action with its listed revision and locks its scope', async () => {
    const app = createAppApiStub()
    vi.mocked(app.actions.update).mockResolvedValue(actions[1])
    const { onRefresh } = renderActions(ok, { app })
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1])
    expect((screen.getByLabelText('Scope') as HTMLSelectElement).disabled).toBe(true)
    expect(
      screen.getByText('Stored in .nekode/actions.json, so it stays a project action.'),
    ).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'pnpm dev --host' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(app.actions.update).toHaveBeenCalledWith(
        'file:p1:dev',
        expect.objectContaining({ scope: 'project', projectId: 'p1', command: 'pnpm dev --host' }),
        2,
      ),
    )
    await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce())
  })

  it('creates a project action with the file revision while the file exists', async () => {
    const app = createAppApiStub()
    vi.mocked(app.actions.create).mockResolvedValue(actions[1])
    renderActions(ok, { app })
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Web' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), { target: { value: 'pnpm web' } })
    fireEvent.change(screen.getByLabelText('Working directory'), { target: { value: 'web' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(app.actions.create).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'project', cwd: 'web' }),
        2,
      ),
    )
  })

  it('shows the conflict, reloads the list and keeps the form on a stale save', async () => {
    const app = createAppApiStub()
    vi.mocked(app.actions.update).mockRejectedValue(conflict)
    const { onRefresh } = renderActions(ok, { app })
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1])
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'The action file changed. Reload and try again.',
      ),
    )
    expect(onRefresh).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('Command (required)')).toBeTruthy()
  })

  it('deletes a file action with its revision and reloads after a conflict', async () => {
    const app = createAppApiStub()
    vi.mocked(app.actions.delete).mockRejectedValueOnce(conflict).mockResolvedValueOnce(undefined)
    const { onRefresh } = renderActions(ok, { app })
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1])
    fireEvent.click(
      within(screen.getByTestId(TEST_ID.confirmDialog)).getByRole('button', { name: 'Delete' }),
    )
    await waitFor(() => expect(app.actions.delete).toHaveBeenCalledWith('file:p1:dev', 2))
    await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce())
    expect(screen.getByRole('alert').textContent).toBe(
      'The action file changed. Reload and try again.',
    )
  })

  it('moves the database actions after a confirmation that names the file', async () => {
    const app = createAppApiStub()
    vi.mocked(app.actions.moveToFile).mockResolvedValue(undefined)
    const { onRefresh } = renderActions({ ...ok, state: 'absent', revision: null }, { app })
    // A database action means Move, not Create (spec Behaviour 14-15).
    expect(screen.queryByRole('button', { name: 'Create .nekode/actions.json' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Move actions to .nekode/actions.json' }))
    expect(
      screen.getByText(
        "Move 1 action stored in NeKode to .nekode/actions.json? The file will appear in the repository's working tree.",
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Move actions' }))
    await waitFor(() => expect(app.actions.moveToFile).toHaveBeenCalledExactlyOnceWith('p1'))
    await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce())
  })

  it('offers Create .nekode/actions.json only without a file and without database actions', async () => {
    const app = createAppApiStub()
    vi.mocked(app.actions.createFile).mockResolvedValue(undefined)
    const fileOnly = [actions[1]]
    renderActions(ok, { app, actions: fileOnly })
    expect(screen.queryByRole('button', { name: 'Create .nekode/actions.json' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Move actions/ })).toBeNull()
    cleanup()
    const { onRefresh } = renderActions(
      { ...ok, state: 'absent', revision: null },
      { app, actions: [] },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create .nekode/actions.json' }))
    await waitFor(() => expect(app.actions.createFile).toHaveBeenCalledExactlyOnceWith('p1'))
    await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce())
  })

  it('offers neither file command for a project without a file status (SSH)', () => {
    renderActions(null)
    expect(screen.queryByRole('button', { name: /Move actions/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Create \.nekode/ })).toBeNull()
  })

  it('shows the file error message next to the project actions', () => {
    renderActions({
      projectId: 'p1',
      state: 'error',
      revision: null,
      message: 'Could not read .nekode/actions.json.',
    })
    expect(screen.getByRole('alert').textContent).toBe('Could not read .nekode/actions.json.')
  })
})

describe('clone action', () => {
  const stored: ActionControl = {
    id: 'a1',
    source: 'database',
    scope: 'global',
    projectId: null,
    title: 'Build',
    icon: 'build',
    group: 'Release',
    command: 'pnpm build',
    cwd: null,
    runMode: 'background',
    confirm: true,
    sortOrder: 3,
  }
  const ok = { projectId: 'p1', state: 'ok' as const, revision: 2, message: null }

  function renderActions(
    app: AppApi,
    actions: ActionControl[] = [stored],
    fileStatus: React.ComponentProps<typeof ActionSettings>['fileStatus'] = null,
  ) {
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    renderWithSettings(
      <ActionSettings
        app={app}
        actions={actions}
        fileStatus={fileStatus}
        projectId={fileStatus === null ? null : 'p1'}
        projectPath={fileStatus === null ? null : '/repo'}
        initialTab="actions"
        onRefresh={onRefresh}
        onClose={vi.fn()}
      />,
    )
    return { onRefresh }
  }

  it('creates a copy with a copy title, the same fields and the next sort order', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'a2' })
    const app = { ...shellAppMock(), actions: { create } } as unknown as AppApi
    const { onRefresh } = renderActions(app)
    fireEvent.click(screen.getByRole('button', { name: 'Clone' }))
    await waitFor(() =>
      expect(create).toHaveBeenCalledExactlyOnceWith({
        scope: 'global',
        projectId: null,
        title: 'Build copy',
        icon: 'build',
        group: 'Release',
        command: 'pnpm build',
        cwd: null,
        runMode: 'background',
        confirm: true,
        sortOrder: 4,
      }),
    )
    await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce())
  })

  it('clones a trusted file action into its file under the listed revision', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'file:p1:dev-copy' })
    const app = { ...shellAppMock(), actions: { create } } as unknown as AppApi
    const fileAction: ActionControl = {
      id: 'file:p1:dev',
      source: 'file',
      scope: 'project',
      projectId: 'p1',
      title: 'Dev',
      icon: null,
      group: null,
      command: 'pnpm dev',
      cwd: 'web',
      runMode: 'new-terminal',
      confirm: false,
      sortOrder: 0,
      fileRevision: 2,
      trusted: true,
    }
    renderActions(app, [fileAction], ok)
    fireEvent.click(screen.getByRole('button', { name: 'Clone' }))
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: 'project',
          projectId: 'p1',
          title: 'Dev copy',
          cwd: 'web',
        }),
        2,
      ),
    )
  })

  it('disables Clone for an untrusted file action and never creates it', () => {
    const create = vi.fn()
    const app = { ...shellAppMock(), actions: { create } } as unknown as AppApi
    const untrusted: ActionControl = {
      id: 'file:p1:dev',
      source: 'file',
      scope: 'project',
      projectId: 'p1',
      title: 'Dev',
      icon: null,
      group: null,
      command: 'pnpm dev',
      cwd: null,
      runMode: 'background',
      confirm: false,
      sortOrder: 0,
      fileRevision: 2,
      trusted: false,
    }
    renderActions(app, [untrusted], ok)
    const clone = screen.getByRole('button', { name: 'Clone' }) as HTMLButtonElement
    expect(clone.disabled).toBe(true)
    const reason = screen.getByText('Confirm this file action before cloning it.')
    expect(clone.getAttribute('aria-describedby')).toBe(reason.id)
    fireEvent.click(clone)
    expect(create).not.toHaveBeenCalled()
  })

  it('routes a database action copy into the existing project file', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'file:p1:build-copy' })
    const app = { ...shellAppMock(), actions: { create } } as unknown as AppApi
    const databaseAction: ActionControl = {
      id: 'db-1',
      source: 'database',
      scope: 'project',
      projectId: 'p1',
      title: 'Build',
      icon: null,
      group: null,
      command: 'make',
      cwd: null,
      runMode: 'background',
      confirm: false,
      sortOrder: 0,
    }
    renderActions(app, [databaseAction], ok)
    fireEvent.click(screen.getByRole('button', { name: 'Clone' }))
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'project', projectId: 'p1', title: 'Build copy' }),
        2,
      ),
    )
  })
})

// Expected results: center-layout-tabs-actions spec, Behaviour 17, rules `project-actions.*`.
describe('project-actions rules', () => {
  const base = {
    source: 'database' as const,
    scope: 'project' as const,
    projectId: 'p1',
    icon: null,
    group: null,
    cwd: null,
    runMode: 'background' as const,
    confirm: false,
  }
  const three: ActionControl[] = ['One', 'Two', 'Three'].map((title, index) => ({
    ...base,
    id: `a${index + 1}`,
    title,
    command: title.toLowerCase(),
    sortOrder: index,
  }))
  const absent = { projectId: 'p1', state: 'absent' as const, revision: null, message: null }
  const file = { projectId: 'p1', state: 'ok' as const, revision: 2, message: null }

  /** Page over a small store: a write changes it and the refresh shows it, as in the application. */
  function Page({
    app,
    initial,
    drafts,
    projectId = 'p1',
    projectPath = '/repo',
    fileStatus = absent,
  }: {
    app: AppApi
    initial: ActionControl[]
    drafts?: ActionDrafts
    projectId?: string
    projectPath?: string
    fileStatus?: React.ComponentProps<typeof ActionSettings>['fileStatus']
  }): React.JSX.Element {
    const [actions, setActions] = useState(initial)
    const store = useRef(initial)
    vi.mocked(app.actions.create).mockImplementation(async (input) => {
      const created = { ...input, id: 'new', source: 'database' } as ActionControl
      store.current = [...store.current, created]
      return created
    })
    vi.mocked(app.actions.update).mockImplementation(async (id, input) => {
      const updated = { ...input, id, source: 'database' } as ActionControl
      store.current = store.current.map((action) => (action.id === id ? updated : action))
      return updated
    })
    vi.mocked(app.actions.delete).mockImplementation(async (id) => {
      store.current = store.current.filter((action) => action.id !== id)
    })
    vi.mocked(app.actions.moveToFile).mockResolvedValue(undefined)
    return (
      <ActionSettings
        app={app}
        actions={actions}
        fileStatus={fileStatus}
        projectId={projectId}
        projectPath={projectPath}
        drafts={drafts}
        initialTab="actions"
        onRefresh={async () => setActions(store.current)}
        onClose={vi.fn()}
      />
    )
  }

  const title = () => screen.getByLabelText('Title (required)') as HTMLInputElement
  const command = () => screen.getByLabelText('Command (required)') as HTMLInputElement
  const folder = () => screen.getByLabelText('Working directory') as HTMLInputElement
  const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const row = (text: string) => screen.getByText(text).closest('li') as HTMLElement
  const editOf = (text: string) => within(row(text)).getByRole('button', { name: 'Edit' })
  const inDialog = (name: string) =>
    fireEvent.click(within(screen.getByTestId(TEST_ID.confirmDialog)).getByRole('button', { name }))

  function pendingSave() {
    let resolve!: (action: ActionControl) => void
    let reject!: (cause: Error) => void
    const promise = new Promise<ActionControl>((onResolve, onReject) => {
      resolve = onResolve
      reject = onReject
    })
    return { promise, resolve, reject }
  }

  it('save: shows the result at the action and focuses its Edit', async () => {
    renderWithSettings(<Page app={createAppApiStub()} initial={three} />)
    click('Add action')
    type(title(), 'Four')
    type(command(), 'four')
    click('Save action')
    const status = await screen.findByText('Action saved: Four')
    expect(row('Four').contains(status)).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(editOf('Four')))
    click('Add action')
    click('Cancel')
    expect(screen.queryByText('Action saved: Four')).toBeNull()
  })

  it('ssh-mode: a new action of an SSH project starts in the current terminal', () => {
    renderWithSettings(
      <Page
        app={createAppApiStub()}
        initial={[]}
        projectPath="ssh://user@host/srv/app"
        fileStatus={null}
      />,
    )
    click('Add action')
    expect((screen.getByLabelText('Run in') as HTMLSelectElement).value).toBe('current-terminal')
  })

  it('required: each blank field has its message, focus is in the first, editing clears it', async () => {
    const app = createAppApiStub()
    renderWithSettings(<Page app={app} initial={[]} />)
    click('Add action')
    type(title(), '  ')
    click('Save action')
    expect(screen.getAllByRole('alert').map((element) => element.textContent)).toEqual([
      'Title is required.',
      'Command is required.',
    ])
    expect(document.activeElement).toBe(title())
    expect(title().getAttribute('aria-describedby')).toBe(screen.getAllByRole('alert')[0].id)
    type(title(), 'Build')
    expect(screen.getAllByRole('alert').map((element) => element.textContent)).toEqual([
      'Command is required.',
    ])
    click('Save action')
    expect(document.activeElement).toBe(command())
    expect(app.actions.create).not.toHaveBeenCalled()
  })

  it('icon: the preview follows the choice and shows Play without an icon', () => {
    renderWithSettings(<Page app={createAppApiStub()} initial={[]} />)
    click('Add action')
    const preview = () => screen.getByTestId(TEST_ID.settingsActionIconPreview)
    const select = screen.getByTestId(TEST_ID.settingsActionIconSelect)
    const play = preview().innerHTML
    expect(play).toContain('<svg')
    type(select, 'build')
    expect(preview().innerHTML).toContain('<svg')
    expect(preview().innerHTML).not.toBe(play)
    type(select, 'custom')
    expect(preview().innerHTML).toBe(play)
    type(screen.getByTestId(TEST_ID.settingsActionIconEmoji), '🚀')
    expect(preview().textContent).toBe('🚀')
  })

  it('folder: the message stands at the field and follows the target storage', async () => {
    const app = { ...createAppApiStub(), platform: 'linux' }
    renderWithSettings(<Page app={app} initial={[]} fileStatus={file} />)
    click('Add action')
    type(title(), 'Web')
    type(command(), 'pnpm web')
    type(folder(), '../web')
    click('Save action')
    expect(screen.getByRole('alert').id).toBe(folder().getAttribute('aria-describedby'))
    expect(document.activeElement).toBe(folder())
    // A global action is stored in NeKode, where a relative folder is wrong.
    type(folder(), 'web')
    expect(screen.queryByRole('alert')).toBeNull()
    type(screen.getByLabelText('Scope'), 'global')
    click('Save action')
    expect(screen.getByRole('alert').textContent).toBe(
      'Working directory must be an absolute path without "..".',
    )
    expect(app.actions.create).not.toHaveBeenCalled()
    type(screen.getByLabelText('Scope'), 'project')
    expect(screen.queryByRole('alert')).toBeNull()
    click('Save action')
    await waitFor(() =>
      expect(app.actions.create).toHaveBeenCalledWith(expect.objectContaining({ cwd: 'web' }), 2),
    )
  })

  it('clone: names the copy at its row and focuses its Edit', async () => {
    renderWithSettings(<Page app={createAppApiStub()} initial={three} />)
    fireEvent.click(within(row('One')).getByRole('button', { name: 'Clone' }))
    const status = await screen.findByText('Action cloned: One copy')
    expect(row('One copy').contains(status)).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(editOf('One copy')))
  })

  it('delete: focus goes to the next action, then the last one, then Add action', async () => {
    renderWithSettings(<Page app={createAppApiStub()} initial={three} />)
    const remove = async (name: string) => {
      const button = within(row(name)).getByRole('button', { name: 'Delete' })
      button.focus()
      fireEvent.click(button)
      expect(screen.getByText(`Delete action "${name}"? This cannot be undone.`)).toBeTruthy()
      inDialog('Delete')
      await waitFor(() => expect(screen.queryByText(name)).toBeNull())
    }
    await remove('Two')
    await waitFor(() => expect(document.activeElement).toBe(editOf('Three')))
    await remove('Three')
    await waitFor(() => expect(document.activeElement).toBe(editOf('One')))
    await remove('One')
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add action' })),
    )
  })

  it('move: says how many actions went to the file', async () => {
    renderWithSettings(<Page app={createAppApiStub()} initial={three} />)
    click('Move actions to .nekode/actions.json')
    inDialog('Move actions')
    expect(await screen.findByText('Moved 3 actions to .nekode/actions.json.')).toBeTruthy()
  })

  it('draft: a changed form survives closing, separately for each project', () => {
    const drafts: ActionDrafts = new Map()
    const open = (projectId: string) =>
      renderWithSettings(
        <Page app={createAppApiStub()} initial={three} drafts={drafts} projectId={projectId} />,
      )
    open('p1')
    fireEvent.click(editOf('Two'))
    type(command(), 'two --fast')
    fireEvent.click(screen.getByTestId(TEST_ID.settingsShellTab))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    expect(command().value).toBe('two --fast')
    cleanup()
    open('p2')
    expect(screen.queryByLabelText('Command (required)')).toBeNull()
    click('Add action')
    type(title(), 'Other')
    cleanup()
    open('p1')
    expect(screen.getByRole('heading', { name: 'Edit action' })).toBeTruthy()
    expect(command().value).toBe('two --fast')
    click('Cancel')
    cleanup()
    open('p1')
    expect(screen.queryByLabelText('Command (required)')).toBeNull()
    cleanup()
    open('p2')
    expect(title().value).toBe('Other')
  })

  it('draft: Back asks only when something changed, and Cancel in the question keeps the form', () => {
    renderWithSettings(<Page app={createAppApiStub()} initial={three} />)
    fireEvent.click(editOf('One'))
    click('Back to actions')
    expect(screen.queryByLabelText('Command (required)')).toBeNull()
    fireEvent.click(editOf('One'))
    type(command(), 'changed')
    click('Back to actions')
    inDialog('Cancel')
    expect(command().value).toBe('changed')
    click('Back to actions')
    inDialog('Discard')
    expect(screen.queryByLabelText('Command (required)')).toBeNull()
    expect(editOf('One')).toBeTruthy()
  })

  it('draft: saving one whose action is gone keeps the form and says so', () => {
    const app = createAppApiStub()
    const drafts: ActionDrafts = new Map()
    renderWithSettings(<Page app={app} initial={three} drafts={drafts} />)
    fireEvent.click(editOf('Two'))
    type(command(), 'two --fast')
    cleanup()
    renderWithSettings(<Page app={app} initial={[three[0]]} drafts={drafts} />)
    click('Save action')
    expect(screen.getByRole('alert').textContent).toContain('This action no longer exists.')
    expect(command().value).toBe('two --fast')
    expect(app.actions.update).not.toHaveBeenCalled()
  })

  it('file-error: a draft of a file action reports the broken file and stays', () => {
    const app = createAppApiStub()
    const drafts: ActionDrafts = new Map()
    const dev: ActionControl = {
      ...three[0],
      id: 'file:p1:dev',
      source: 'file',
      fileRevision: 2,
      trusted: true,
    }
    renderWithSettings(<Page app={app} initial={[dev]} drafts={drafts} fileStatus={file} />)
    fireEvent.click(editOf('One'))
    type(command(), 'one --fast')
    cleanup()
    const message = 'The action file .nekode/actions.json is not valid: it is not valid JSON.'
    renderWithSettings(
      <Page
        app={app}
        initial={[]}
        drafts={drafts}
        fileStatus={{ projectId: 'p1', state: 'error', revision: null, message }}
      />,
    )
    click('Save action')
    expect(screen.getByRole('alert').textContent).toBe(message)
    expect(command().value).toBe('one --fast')
    expect(app.actions.update).not.toHaveBeenCalled()
  })

  it('draft: is not offered again during its save, and comes back when the save fails', async () => {
    const app = createAppApiStub()
    const drafts: ActionDrafts = new Map()
    renderWithSettings(<Page app={app} initial={three} drafts={drafts} />)
    let fail: (cause: Error) => void = () => undefined
    vi.mocked(app.actions.create).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        }),
    )
    click('Add action')
    type(title(), 'Four')
    type(command(), 'four')
    expect(drafts.size).toBe(1)
    click('Save action')
    await waitFor(() => expect(app.actions.create).toHaveBeenCalledOnce())
    expect(drafts.size).toBe(0)
    await act(async () => fail(new Error('disk')))
    expect(await screen.findByText('Failed to save action.')).toBeTruthy()
    expect(drafts.get('p1')?.form.title).toBe('Four')
    expect(title().value).toBe('Four')
  })

  it('draft: Cancel discards the form even if its pending save fails', async () => {
    const app = createAppApiStub()
    const drafts: ActionDrafts = new Map()
    const page = <Page app={app} initial={three} drafts={drafts} />
    const view = renderWithSettings(page)
    const save = pendingSave()
    vi.mocked(app.actions.create).mockReturnValueOnce(save.promise)

    click('Add action')
    type(title(), 'Four')
    type(command(), 'four')
    click('Save action')
    expect(app.actions.create).toHaveBeenCalledOnce()
    click('Cancel')
    await act(async () => save.reject(new Error('disk')))
    view.unmount()

    renderWithSettings(page)
    expect(screen.getByRole('button', { name: 'Add action' })).toBeTruthy()
    expect(screen.queryByLabelText('Title (required)')).toBeNull()
  })

  it('draft: a successful save preserves a newer form opened in the same project', async () => {
    const app = createAppApiStub()
    const drafts: ActionDrafts = new Map()
    const page = <Page app={app} initial={three} drafts={drafts} />
    const first = renderWithSettings(page)
    const save = pendingSave()
    vi.mocked(app.actions.update).mockReturnValueOnce(save.promise)

    fireEvent.click(editOf('One'))
    type(command(), 'one --saved')
    click('Save action')
    expect(app.actions.update).toHaveBeenCalledOnce()
    first.unmount()

    const second = renderWithSettings(page)
    click('Add action')
    type(title(), 'Four')
    type(command(), 'four')
    await act(async () => save.resolve({ ...three[0], command: 'one --saved' }))
    expect(title().value).toBe('Four')
    second.unmount()

    renderWithSettings(page)
    expect(title().value).toBe('Four')
    expect(command().value).toBe('four')
  })
})
