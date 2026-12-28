import type { AppApi, KanbanBoard, ProjectInfo } from '@shared/ipc-contract'
import { APP_STATE_KEY, projectKanbanAdapterKey } from '@shared/ipc-contract'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { App, TEST_ID, testIdFor } from '../App'
import { createAppApiStub } from './app-api-stub'
import { resetMockFitAddons } from './fit-addon-mock'
import { openProjectHome } from './open-project-home'
import { resetMockTerminals } from './xterm-mock'

vi.mock('@xterm/xterm', () => import('./xterm-mock'))
vi.mock('@xterm/addon-fit', () => import('./fit-addon-mock'))

const project: ProjectInfo = {
  id: 'p1',
  name: 'Demo',
  path: 'D:/code/demo',
  runtimeLabel: 'Node 24',
}
const board: KanbanBoard = {
  states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
  items: [
    {
      ref: 'NK-1',
      id: 'native-1',
      title: 'Launch',
      description: null,
      stateId: 's1',
      stateName: 'Backlog',
      stateGroup: 'backlog',
      priority: null,
      assignee: null,
      url: null,
      updatedAt: null,
    },
  ],
}

let app: AppApi
beforeEach(() => {
  app = createAppApiStub()
  resetMockTerminals()
  resetMockFitAddons()
})
afterEach(cleanup)

it('task-launch.running: counts only sessions of this task and opens the latest one', async () => {
  const chat = (id: string, taskRef?: string) => ({ id, projectId: 'p1', name: id, taskRef })
  vi.mocked(app.projects.list).mockResolvedValue([project])
  vi.mocked(app.chats.list).mockResolvedValue([
    chat('first', 'NK-1'),
    { ...chat('latest', 'NK-1'), hidden: true },
    chat('other-task', 'NK-10'),
    chat('plain'),
  ])
  vi.mocked(app.kanban.listBoard).mockResolvedValue(board)
  vi.mocked(app.state.get).mockImplementation(async (key) =>
    key === projectKanbanAdapterKey('p1') ? 'demo' : null,
  )
  render(<App app={app} />)
  openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
  fireEvent.click(await screen.findByTestId(TEST_ID.kanbanTab))
  fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemStart('NK-1')))
  expect((await screen.findByTestId(TEST_ID.kanbanStartRunning)).textContent).toContain(
    'This task already has 2 open sessions.',
  )
  fireEvent.click(screen.getByTestId(TEST_ID.kanbanStartOpenSession))
  await waitFor(() =>
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 'latest'),
  )
  expect(screen.queryByTestId(TEST_ID.kanbanStartDialog)).toBeNull()
  expect(app.kanban.launchTask).not.toHaveBeenCalled()
})
