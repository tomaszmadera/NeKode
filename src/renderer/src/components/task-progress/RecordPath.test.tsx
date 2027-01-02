// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TaskIconTheme } from '../kanban/TaskIcon'
import { RecordPath } from './RecordPath'

const settings = vi.hoisted(() => ({ theme: 'nekode-midnight' }))

vi.mock('../../stores/useSettingsStore', () => ({
  useSettingsStore: (select: (state: typeof settings) => unknown) => select(settings),
}))

afterEach(cleanup)

const PATH = '.agents/tasks/harness-272/task.md'
const WINDOWS_PATH = '.agents\\tasks\\harness-272\\task.md'

it.each([
  ['nekode-midnight', PATH, '.agents/tasks/harness-272/'],
  ['nekode-midnight', WINDOWS_PATH, '.agents\\tasks\\harness-272\\'],
  ['nekode-flat', PATH, undefined],
])(
  'in %s of %s sets the folder apart as %s and keeps the whole path as the name',
  (theme, path, folder) => {
    settings.theme = theme
    render(
      <TaskIconTheme>
        <RecordPath path={path} onOpen={vi.fn()} onNotice={vi.fn()} />
      </TaskIconTheme>,
    )
    const button = screen.getByRole('button', { name: path })
    expect(button.querySelector('.nk-path-dir')?.textContent).toBe(folder)
    expect(button.querySelector('svg') !== null).toBe(folder !== undefined)
  },
)
