import { describe, expect, it } from 'vitest'
import {
  addBottomTab,
  type BottomTab,
  emptyBottomTabs,
  endBottomTabCommand,
  runningActionTabs,
} from './bottom-tabs'

function actionTab(projectId: string): BottomTab {
  return {
    id: `bottom:${projectId}:t`,
    projectId,
    label: 'Build',
    cwd: '/code',
    generation: 0,
    status: 'running',
    errorMessage: null,
    actionId: 'global-1',
    commandActive: true,
    command: null,
    focusRequest: 0,
  }
}

describe('running actions of bottom tabs (bottom-auxiliary-terminal Behaviour 19)', () => {
  it('keeps one global action independent in two projects', () => {
    const both = addBottomTab(addBottomTab(emptyBottomTabs(), actionTab('p1')), actionTab('p2'))
    expect([...runningActionTabs(both, 'p1')]).toEqual([['global-1', 'bottom:p1:t']])
    expect([...runningActionTabs(both, 'p2')]).toEqual([['global-1', 'bottom:p2:t']])

    const ended = endBottomTabCommand(both, 'bottom:p1:t')
    expect([...runningActionTabs(ended, 'p1')]).toEqual([])
    expect([...runningActionTabs(ended, 'p2')]).toEqual([['global-1', 'bottom:p2:t']])
    expect([...runningActionTabs(ended, 'p3')]).toEqual([])
  })
})
