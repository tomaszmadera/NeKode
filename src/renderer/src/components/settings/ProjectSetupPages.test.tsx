import type { PluginInfo } from '@shared/contracts/plugins-contract'
import type { AppApi, KanbanAdapterInfo, ResumeSourceTemplate } from '@shared/ipc-contract'
import { LOCAL_FILE_ADAPTER_ID } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { renderWithSettings } from '../../test/render-with-settings'
import { ActionSettings, type SettingsTabId } from '../actions/ActionSettings'
import { createProjectSetupDrafts, type ProjectSetupDrafts } from './project-setup-drafts'

// The Work items, Work record and Step progress pages inside Project Settings:
// rules `project-work-items.*`, `project-work-record.*` and `project-progress.*`
// of the designs prototype `nekode` (NEKODE-280).

afterEach(cleanup)

const LOCAL: KanbanAdapterInfo = { id: LOCAL_FILE_ADAPTER_ID, name: 'Local file', configSchema: [] }
const PLANE: KanbanAdapterInfo = {
  id: 'plane',
  name: 'Plane',
  configSchema: [
    { key: 'key', label: 'API key', type: 'secret', required: true },
    { key: 'slug', label: 'Workspace slug', type: 'string', required: true },
    { key: 'project', label: 'Project id', type: 'string', required: true },
  ],
}
const PLANE_SAVED = {
  adapterId: 'plane',
  values: { slug: 'team', project: 'one' },
  secretKeys: ['key'],
}
const UNBOUND = { adapterId: null, values: {}, secretKeys: [] }

function source(id: string): ResumeSourceTemplate {
  return {
    id,
    revision: 1,
    name: id,
    source: {
      kind: 'files',
      directory: 'work',
      pattern: 'progress.md',
      recursive: true,
      identity: 'parent',
    },
  }
}

function makeApp(kanban: Partial<AppApi['kanban']> = {}): AppApi {
  const stub = createAppApiStub()
  return {
    ...stub,
    terminals: {
      ...stub.terminals,
      shellDetect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
    },
    kanban: {
      ...stub.kanban,
      adaptersList: vi.fn().mockResolvedValue([LOCAL, PLANE]),
      getConfig: vi.fn().mockResolvedValue(PLANE_SAVED),
      setConfig: vi.fn().mockResolvedValue(undefined),
      test: vi.fn().mockResolvedValue(undefined),
      bindLocalFile: vi.fn().mockResolvedValue(undefined),
      ...kanban,
    },
    resumeSources: {
      ...stub.resumeSources,
      list: vi
        .fn()
        .mockResolvedValue({ revision: 1, templates: [source('first'), source('second')] }),
      binding: vi.fn(async (projectId: string) => ({ projectId, templateId: 'first' })),
    },
    taskProgress: {
      ...stub.taskProgress,
      adaptersList: vi.fn().mockResolvedValue({
        adapters: [
          {
            id: 'steps',
            name: 'Steps',
            enabled: true,
            configSchema: [{ key: 'path', label: 'Path', type: 'string' }],
          },
        ],
        warnings: [],
      }),
      getBinding: vi.fn(async (projectId: string) =>
        projectId === 'p3'
          ? { adapterId: null, config: {} }
          : { adapterId: 'steps', config: { path: `${projectId}.json` } },
      ),
      saveBinding: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue(null),
      onChanged: vi.fn(() => () => undefined),
    },
    projects: {
      ...stub.projects,
      list: vi.fn().mockResolvedValue([
        { id: 'p1', name: 'One', path: 'D:/one', runtimeLabel: null },
        { id: 'p2', name: 'Two', path: 'D:/two', runtimeLabel: null },
      ]),
    },
  } as unknown as AppApi
}

function open(
  app: AppApi,
  initialTab: SettingsTabId,
  props: Partial<React.ComponentProps<typeof ActionSettings>> = {},
): { onClose: ReturnType<typeof vi.fn>; unmount: () => void } {
  const onClose = vi.fn()
  const view = renderWithSettings(
    <ActionSettings
      app={app}
      actions={[]}
      projectId="p1"
      projectPath="D:/one"
      onRefresh={vi.fn().mockResolvedValue(undefined)}
      onClose={onClose}
      initialTab={initialTab}
      {...props}
    />,
  )
  return { onClose, unmount: view.unmount }
}

const input = (id: string): HTMLInputElement => screen.getByTestId(id) as HTMLInputElement
const slug = testIdFor.kanbanField('slug')
const sourceSelect = (): Promise<HTMLSelectElement> =>
  screen.findByLabelText('Work record source') as Promise<HTMLSelectElement>

/** Leaves the page and opens it again within the same dialog. */
function leaveAndReturn(tab: string): void {
  fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
  fireEvent.click(screen.getByTestId(tab))
}

describe('drafts', () => {
  it('project-work-items.draft: keeps changes over a section change and a reopen, per project, until Save', async () => {
    const app = makeApp()
    const setupDrafts: ProjectSetupDrafts = createProjectSetupDrafts()
    const first = open(app, 'kanban', { setupDrafts })
    fireEvent.change(await screen.findByTestId(slug), { target: { value: 'changed' } })
    expect(screen.getByText('Unsaved changes')).toBeTruthy()

    leaveAndReturn(TEST_ID.settingsKanbanTab)
    await waitFor(() => expect(input(slug).value).toBe('changed'))
    first.unmount()

    const other = open(app, 'kanban', { setupDrafts, projectId: 'p2' })
    await waitFor(() => expect(input(slug).value).toBe('team'))
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    other.unmount()

    const again = open(app, 'kanban', { setupDrafts })
    await waitFor(() => expect(input(slug).value).toBe('changed'))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanSave))
    await screen.findByTestId(TEST_ID.settingsKanbanSaved)
    again.unmount()

    open(app, 'kanban', { setupDrafts })
    await waitFor(() => expect(input(slug).value).toBe('team'))
  })

  it('project-work-items.draft: a failed Save keeps the draft and a value typed back removes it', async () => {
    const app = makeApp({ setConfig: vi.fn().mockRejectedValue(new Error('disk')) })
    const setupDrafts = createProjectSetupDrafts()
    open(app, 'kanban', { setupDrafts })
    fireEvent.change(await screen.findByTestId(slug), { target: { value: 'changed' } })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanSave))
    await screen.findByRole('alert')
    leaveAndReturn(TEST_ID.settingsKanbanTab)
    await waitFor(() => expect(input(slug).value).toBe('changed'))
    fireEvent.change(input(slug), { target: { value: 'team' } })
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    expect(setupDrafts.workItems.size).toBe(0)
  })

  it('project-work-record.draft: keeps the unsaved choice per project', async () => {
    const app = makeApp()
    const setupDrafts = createProjectSetupDrafts()
    const first = open(app, 'workRecord', { setupDrafts })
    await screen.findByRole('option', { name: 'second' })
    fireEvent.change(await sourceSelect(), { target: { value: 'second' } })
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    leaveAndReturn(TEST_ID.settingsWorkRecordTab)
    await waitFor(async () => expect((await sourceSelect()).value).toBe('second'))
    first.unmount()
    open(app, 'workRecord', { setupDrafts, projectId: 'p2' })
    await waitFor(async () => expect((await sourceSelect()).value).toBe('first'))
  })

  it('project-progress.draft: keeps unsaved values per project', async () => {
    const app = makeApp()
    const path = testIdFor.taskProgressField('path')
    const setupDrafts = createProjectSetupDrafts()
    const first = open(app, 'taskProgress', { setupDrafts })
    fireEvent.change(await screen.findByTestId(path), { target: { value: 'changed.json' } })
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    leaveAndReturn(TEST_ID.settingsTaskProgressTab)
    await waitFor(() => expect(input(path).value).toBe('changed.json'))
    first.unmount()
    open(app, 'taskProgress', { setupDrafts, projectId: 'p2' })
    await waitFor(() => expect(input(path).value).toBe('p2.json'))
  })
})

describe('writes and failed loads never lose a draft', () => {
  const never = () => new Promise<never>(() => undefined)

  it('turns the fields of each page off while its save runs', async () => {
    const app = makeApp({ setConfig: vi.fn(never) })
    vi.mocked(app.resumeSources.bind).mockImplementation(never)
    vi.mocked(app.taskProgress.saveBinding).mockImplementation(never)
    const items = open(app, 'kanban')
    await screen.findByTestId(slug)
    expect(input(slug).matches(':disabled')).toBe(false)
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanSave))
    await waitFor(() => expect(input(slug).matches(':disabled')).toBe(true))
    expect(input(TEST_ID.settingsKanbanAdapterSelect).matches(':disabled')).toBe(true)
    items.unmount()

    const record = open(app, 'workRecord')
    await waitFor(async () => expect((await sourceSelect()).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await sourceSelect()).disabled).toBe(true))
    record.unmount()

    open(app, 'taskProgress')
    const path = testIdFor.taskProgressField('path')
    await screen.findByTestId(path)
    expect(input(path).matches(':disabled')).toBe(false)
    fireEvent.click(screen.getByTestId(TEST_ID.settingsTaskProgressSave))
    await waitFor(() => expect(input(path).matches(':disabled')).toBe(true))
  })

  it('offers nothing that could drop the draft after a failed load', async () => {
    const app = makeApp({ getConfig: vi.fn().mockRejectedValue(new Error('locked')) })
    vi.mocked(app.resumeSources.binding).mockRejectedValue(new Error('locked'))
    const setupDrafts = createProjectSetupDrafts()
    setupDrafts.workItems.set('p1', {
      adapterId: 'plane',
      values: { slug: 'typed' },
      editingSecrets: new Set(),
    })
    setupDrafts.workRecord.set('p1', 'second')
    const items = open(app, 'kanban', { setupDrafts })
    await screen.findByRole('alert')
    expect(screen.queryByTestId(TEST_ID.settingsKanbanUseLocal)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.settingsKanbanSave)).toBeNull()
    items.unmount()
    open(app, 'workRecord', { setupDrafts })
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true)
    expect(setupDrafts.workItems.size + setupDrafts.workRecord.size).toBe(2)
  })

  it('compares with the saved values also when the reload after Save fails', async () => {
    const app = makeApp()
    open(app, 'kanban')
    fireEvent.change(await screen.findByTestId(slug), { target: { value: 'changed' } })
    vi.mocked(app.kanban.getConfig).mockRejectedValue(new Error('locked'))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanSave))
    await screen.findByRole('alert')
    await waitFor(() => expect(input(slug).matches(':disabled')).toBe(false))
    fireEvent.change(input(slug), { target: { value: 'team' } })
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
  })

  it('moves focus to Source when the local list fails after Discard', async () => {
    const app = makeApp({
      getConfig: vi.fn().mockResolvedValue(UNBOUND),
      bindLocalFile: vi.fn().mockRejectedValue(new Error('read-only')),
    })
    open(app, 'kanban')
    const select = await screen.findByTestId(TEST_ID.settingsKanbanAdapterSelect)
    fireEvent.change(select, { target: { value: 'plane' } })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanUseLocal))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByRole('alert')
    await waitFor(() => expect(document.activeElement).toBe(select))
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
  })

  it('saves None while the source library cannot be read, and drops the error once it can', async () => {
    const app = makeApp()
    const library = await app.resumeSources.list()
    vi.mocked(app.resumeSources.list).mockRejectedValue(new Error('broken'))
    let notify: () => void = () => undefined
    vi.mocked(app.resumeSources.onChanged).mockImplementation((callback) => {
      notify = () => callback({ revision: 2, templateId: 'first' })
      return () => undefined
    })
    open(app, 'workRecord')
    await screen.findByRole('alert')
    expect((await sourceSelect()).value).toBe('first')
    fireEvent.change(await sourceSelect(), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(app.resumeSources.bind).toHaveBeenCalledWith('p1', null))
    vi.mocked(app.resumeSources.list).mockResolvedValue(library)
    await act(async () => notify())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('Work items', () => {
  it('project-work-items.local: asks before it discards changes', async () => {
    const app = makeApp({ getConfig: vi.fn().mockResolvedValue(UNBOUND) })
    open(app, 'kanban')
    fireEvent.change(await screen.findByTestId(TEST_ID.settingsKanbanAdapterSelect), {
      target: { value: 'plane' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanUseLocal))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(app.kanban.bindLocalFile).not.toHaveBeenCalled()
    expect(input(TEST_ID.settingsKanbanAdapterSelect).value).toBe('plane')

    vi.mocked(app.kanban.getConfig).mockResolvedValue({
      ...UNBOUND,
      adapterId: LOCAL_FILE_ADAPTER_ID,
    })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanUseLocal))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(app.kanban.bindLocalFile).toHaveBeenCalledWith('p1'))
    await waitFor(() =>
      expect(document.activeElement).toBe(input(TEST_ID.settingsKanbanAdapterSelect)),
    )
    expect(input(TEST_ID.settingsKanbanAdapterSelect).value).toBe(LOCAL_FILE_ADAPTER_ID)
  })

  it('project-work-items.required: an error under each empty field, focus in the first, nothing saved', async () => {
    const app = makeApp({
      getConfig: vi.fn().mockResolvedValue({ adapterId: 'plane', values: {}, secretKeys: ['key'] }),
    })
    open(app, 'kanban')
    await screen.findByTestId(slug)
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanSave))
    await waitFor(() =>
      expect(screen.getAllByRole('alert').map((node) => node.textContent)).toEqual([
        'Field "Workspace slug" is required.',
        'Field "Project id" is required.',
      ]),
    )
    expect(document.activeElement).toBe(input(slug))
    expect(app.kanban.setConfig).not.toHaveBeenCalled()
    fireEvent.change(input(slug), { target: { value: 'x' } })
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('project-work-items.test: an edit ends the test and its late answer is ignored', async () => {
    let finish: () => void = () => undefined
    const app = makeApp({
      test: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))),
    })
    open(app, 'kanban')
    await screen.findByTestId(slug)
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanTest))
    expect(screen.getByText('Testing…')).toBeTruthy()
    fireEvent.change(input(slug), { target: { value: 'changed' } })
    expect(screen.queryByText('Testing…')).toBeNull()
    await act(async () => finish())
    expect(app.kanban.test).toHaveBeenCalledOnce()
    expect(screen.queryByText('Connection succeeded.')).toBeNull()
  })

  it('project-work-items.missing: Test connection and Teach agents are off with the cause', async () => {
    open(makeApp({ adaptersList: vi.fn().mockResolvedValue([LOCAL]) }), 'kanban')
    await screen.findByTestId(TEST_ID.settingsKanbanAdapterMissing)
    expect(screen.getByRole('button', { name: 'Test connection' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Teach agents' })).toHaveProperty('disabled', true)
    expect(screen.getByText('The saved source "plane" is not installed.')).toBeTruthy()
  })

  it('project-work-items.plugin-off: names a plugin that stopped working', async () => {
    const plugins = [
      { id: 'plane', name: 'Plane', enabled: true, status: 'crashed', error: 'exit code 1' },
    ] as unknown as PluginInfo[]
    open(makeApp(), 'kanban', { plugins })
    expect((await screen.findByTestId(TEST_ID.settingsKanbanPluginFailed)).textContent).toContain(
      'Plane stopped working: exit code 1',
    )
  })
})

describe('Work record', () => {
  it('project-work-record.manage: returns with the unsaved choice and focus on the button', async () => {
    const app = makeApp()
    function Shell(): React.JSX.Element {
      const [managing, setManaging] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setManaging(false)}>
            Close App Settings
          </button>
          <ActionSettings
            app={app}
            actions={[]}
            projectId="p1"
            projectPath="D:/one"
            onRefresh={vi.fn().mockResolvedValue(undefined)}
            onClose={vi.fn()}
            initialTab="workRecord"
            suspended={managing}
            onManageResumeTemplates={() => setManaging(true)}
          />
        </>
      )
    }
    renderWithSettings(<Shell />)
    await screen.findByRole('option', { name: 'second' })
    fireEvent.change(await sourceSelect(), { target: { value: 'second' } })
    fireEvent.click(screen.getByRole('button', { name: 'Manage sources' }))
    const close = screen.getByRole('button', { name: 'Close App Settings' })
    close.focus()
    fireEvent.click(close)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Manage sources' }))
    expect((await sourceSelect()).value).toBe('second')
  })
})

describe('SSH project', () => {
  const ssh = { projectPath: 'ssh://user@host/srv/app' }

  it('project-work-items.ssh: offers trackers only and says so', async () => {
    const app = makeApp({ getConfig: vi.fn().mockResolvedValue(UNBOUND) })
    const view = open(app, 'kanban', ssh)
    await screen.findByText('Local file and Teach agents are not available for SSH projects.')
    expect(screen.queryByRole('option', { name: 'Local file' })).toBeNull()
    expect(screen.getByRole('option', { name: 'Plane · plane' })).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.settingsKanbanUseLocal)).toBeNull()
    view.unmount()
    vi.mocked(app.kanban.getConfig).mockResolvedValue(PLANE_SAVED)
    open(app, 'kanban', ssh)
    await screen.findByTestId(slug)
    expect(screen.queryByRole('button', { name: 'Teach agents' })).toBeNull()
    expect(screen.getByTestId(TEST_ID.settingsKanbanTest)).toHaveProperty('disabled', false)
  })

  it('project-work-items.ssh: a saved Local file stays listed after another choice', async () => {
    const app = makeApp({
      getConfig: vi.fn().mockResolvedValue({ ...UNBOUND, adapterId: LOCAL_FILE_ADAPTER_ID }),
    })
    open(app, 'kanban', ssh)
    fireEvent.change(await screen.findByTestId(TEST_ID.settingsKanbanAdapterSelect), {
      target: { value: 'plane' },
    })
    expect(screen.getByRole('option', { name: 'Local file' })).toBeTruthy()
  })

  it('project-work-record.ssh and project-progress.ssh: only the sentence', async () => {
    const app = makeApp()
    open(app, 'workRecord', ssh)
    screen.getByText('Work records, Resume and Teach agents are not available for SSH projects.')
    const panel = screen.getByRole('tabpanel')
    expect(panel.querySelectorAll('button, select, input')).toHaveLength(0)
    fireEvent.click(screen.getByTestId(TEST_ID.settingsTaskProgressTab))
    screen.getByText('Step progress is not available for SSH projects.')
    expect(screen.getByRole('tabpanel').querySelectorAll('button, select, input')).toHaveLength(0)
    expect(app.resumeSources.binding).not.toHaveBeenCalled()
    expect(app.taskProgress.getBinding).not.toHaveBeenCalled()
  })
})

describe('Step progress', () => {
  it('project-progress.copy-list and .copy: focus, two-step Escape, and focus on the adapter', async () => {
    const app = makeApp()
    const { onClose } = open(app, 'taskProgress')
    const copy = await screen.findByTestId(TEST_ID.settingsTaskProgressCopy)
    fireEvent.click(copy)
    const two = await screen.findByTestId(testIdFor.taskProgressCopySource('p2'))
    expect(document.activeElement).toBe(two)
    fireEvent.keyDown(two, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.settingsTaskProgressCopyList)).toBeNull()
    expect(document.activeElement).toBe(copy)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(copy)
    fireEvent.click(await screen.findByTestId(testIdFor.taskProgressCopySource('p2')))
    expect(input(testIdFor.taskProgressField('path')).value).toBe('p2.json')
    expect(document.activeElement).toBe(input(TEST_ID.settingsTaskProgressAdapterSelect))
    expect(app.taskProgress.saveBinding).not.toHaveBeenCalled()

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })
})
