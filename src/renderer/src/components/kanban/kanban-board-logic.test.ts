// Pure-helper unit tests for the Kanban board (Stage 2 W15, Stage 3 C.5):
// defensive storage parsing, sort ordering, and concurrent IPC promise
// race-ordering reconciliation run without rendering the component. Grouping
// and the review/format helpers are asserted through the rendered board and
// the review/list suites instead.

import type { KanbanBoard as KanbanBoardData, WorkItem } from '@shared/ipc-contract'
import { describe, expect, it } from 'vitest'
import { kanbanWorkItem } from '../../test/kanban-fixtures'
import {
  childItems,
  DEFAULT_KANBAN_SORT,
  descendantIds,
  descriptionText,
  PRIORITY_OPTIONS,
  parentOptions,
  parseCollapsedStateIds,
  parseKanbanSort,
  priorityFromSelect,
  priorityLabel,
  prioritySelectValue,
  reconcileBoardResponse,
  reviewTextPatch,
  sortWorkItems,
  subtaskCountText,
  type TaskTreeNode,
  taskTree,
  upsertWorkItem,
  workItemsMatch,
  writeFailureMessage,
} from './kanban-board-logic'

const item = kanbanWorkItem

describe('kanban board logic — parseCollapsedStateIds', () => {
  it('parses collapsed state ids safely', () => {
    expect(parseCollapsedStateIds(null)).toBeNull()
    expect(parseCollapsedStateIds('')).toBeNull()
    expect(parseCollapsedStateIds('not-json')).toBeNull()
    expect(parseCollapsedStateIds('{"not": "array"}')).toBeNull()
    expect(parseCollapsedStateIds('["s1", 123]')).toBeNull()
    expect(parseCollapsedStateIds('[]')).toEqual(new Set())
    expect(parseCollapsedStateIds('["s1", "s2"]')).toEqual(new Set(['s1', 's2']))
  })
})

describe('kanban board logic — sorting items', () => {
  const unsortedItems: WorkItem[] = [
    { ...item('NK-10', 'Task 10', 's1'), priority: 'low' },
    { ...item('NK-2', 'Task 2', 's1'), priority: 'urgent' },
    { ...item('NK-1', 'Task 1', 's1'), priority: null },
    { ...item('NK-3', 'Task 3', 's1'), priority: 'urgent' },
    { ...item('NK-5', 'Task 5', 's1'), priority: 'high' },
    { ...item('NK-4', 'Task 4', 's1'), priority: 'medium' },
  ]

  it('sorts by slug ascending by default (natural numerical order)', () => {
    const sorted = sortWorkItems(unsortedItems, 'slug', 'asc')
    expect(sorted.map((i) => i.ref)).toEqual(['NK-1', 'NK-2', 'NK-3', 'NK-4', 'NK-5', 'NK-10'])
  })

  it('sorts by slug descending when direction is desc', () => {
    const sorted = sortWorkItems(unsortedItems, 'slug', 'desc')
    expect(sorted.map((i) => i.ref)).toEqual(['NK-10', 'NK-5', 'NK-4', 'NK-3', 'NK-2', 'NK-1'])
  })

  it('sorts by slug using the ref only', () => {
    const items: WorkItem[] = [
      { ...item('NK-2', 'Alpha', 's1'), priority: 'low' },
      { ...item('NK-1', 'Zulu', 's1'), priority: 'urgent' },
    ]
    expect(sortWorkItems(items, 'slug', 'asc').map((entry) => entry.ref)).toEqual(['NK-1', 'NK-2'])
  })

  // NEKODE-277 rule 11: descending starts with Urgent; no priority is last both ways.
  it('sorts by priority ascending (low -> medium -> high -> urgent -> none) with secondary slug', () => {
    const sorted = sortWorkItems(unsortedItems, 'priority', 'asc')
    expect(sorted.map((i) => i.ref)).toEqual(['NK-10', 'NK-4', 'NK-5', 'NK-2', 'NK-3', 'NK-1'])
    expect(sorted.map((i) => i.priority)).toEqual([
      'low',
      'medium',
      'high',
      'urgent',
      'urgent',
      null,
    ])
  })

  it('sorts by priority descending (urgent -> high -> medium -> low -> none) with secondary slug reversed', () => {
    const sorted = sortWorkItems(unsortedItems, 'priority', 'desc')
    expect(sorted.map((i) => i.ref)).toEqual(['NK-3', 'NK-2', 'NK-5', 'NK-4', 'NK-10', 'NK-1'])
    expect(sorted.map((i) => i.priority)).toEqual([
      'urgent',
      'urgent',
      'high',
      'medium',
      'low',
      null,
    ])
  })

  it('parses stored kanban sort settings safely', () => {
    expect(parseKanbanSort(null)).toEqual(DEFAULT_KANBAN_SORT)
    expect(parseKanbanSort('')).toEqual(DEFAULT_KANBAN_SORT)
    expect(parseKanbanSort('not-json')).toEqual(DEFAULT_KANBAN_SORT)
    expect(parseKanbanSort(JSON.stringify({ sortBy: 'priority', direction: 'desc' }))).toEqual({
      sortBy: 'priority',
      direction: 'desc',
    })
    expect(parseKanbanSort(JSON.stringify({ sortBy: 'unknown', direction: 'invalid' }))).toEqual({
      sortBy: 'slug',
      direction: 'asc',
    })
  })
})

describe('kanban board logic — concurrent IPC promise race ordering matrix (C.5)', () => {
  const baseBoard: KanbanBoardData = {
    states: [
      { id: 's1', name: 'Backlog', group: 'backlog', order: 1 },
      { id: 's2', name: 'Done', group: 'completed', order: 2 },
    ],
    items: [item('NK-1', 'Task 1', 's1'), item('NK-2', 'Task 2', 's1')],
  }

  const createdItem: WorkItem = {
    ...item('NK-40', 'Newly created task', 's1'),
    stateName: 'Backlog',
  }

  const updatedItem: WorkItem = {
    ...item('NK-1', 'Task 1 updated', 's2'),
    stateName: 'Done',
  }

  describe('in-flight create races', () => {
    it('race 1: incoming snapshot omits the created ref -> retained create is kept and added to board', () => {
      const incoming: KanbanBoardData = {
        states: baseBoard.states,
        items: [baseBoard.items[0], baseBoard.items[1]], // omits NK-40
      }
      const result = reconcileBoardResponse({
        previousBoard: baseBoard,
        incomingBoard: incoming,
        retainedCreates: [createdItem],
        retainedUpdates: [],
        currentReviewRef: null,
      })

      expect(result.keptCreates).toEqual([createdItem])
      expect(result.board.items.map((i) => i.ref)).toEqual(['NK-1', 'NK-2', 'NK-40'])
      expect(result.phase).toBe('ready')
      expect(result.visibleItemCount).toBe(3)
    })

    it('race 2: incoming snapshot already includes the created ref -> deduplicated to exactly one copy', () => {
      const incoming: KanbanBoardData = {
        states: baseBoard.states,
        items: [baseBoard.items[0], baseBoard.items[1], createdItem],
      }
      const result = reconcileBoardResponse({
        previousBoard: baseBoard,
        incomingBoard: incoming,
        retainedCreates: [createdItem],
        retainedUpdates: [],
        currentReviewRef: null,
      })

      expect(result.keptCreates).toEqual([]) // already in incoming snapshot
      expect(result.board.items.map((i) => i.ref)).toEqual(['NK-1', 'NK-2', 'NK-40'])
      expect(result.board.items.filter((i) => i.ref === 'NK-40')).toHaveLength(1)
    })

    it('race 3: subsequent refresh without in-flight creates drops an omitted item (normal remove-absent rule)', () => {
      const boardWithCreated: KanbanBoardData = {
        states: baseBoard.states,
        items: [...baseBoard.items, createdItem],
      }
      const laterSnapshot: KanbanBoardData = {
        states: baseBoard.states,
        items: [baseBoard.items[0]], // NK-40 was removed on server
      }
      const result = reconcileBoardResponse({
        previousBoard: boardWithCreated,
        incomingBoard: laterSnapshot,
        retainedCreates: [], // no in-flight create during this refresh
        retainedUpdates: [],
        currentReviewRef: 'NK-40',
      })

      expect(result.keptCreates).toEqual([])
      expect(result.board.items.map((i) => i.ref)).toEqual(['NK-1'])
      expect(result.reviewRef).toBeNull() // closed review for dropped item
    })
  })

  describe('in-flight update races', () => {
    it('race 4: incoming snapshot has stale item -> retained update overrides the stale record', () => {
      const staleIncoming: KanbanBoardData = {
        states: baseBoard.states,
        items: [{ ...baseBoard.items[0], title: 'Stale snapshot title' }, baseBoard.items[1]],
      }
      const result = reconcileBoardResponse({
        previousBoard: baseBoard,
        incomingBoard: staleIncoming,
        retainedCreates: [],
        retainedUpdates: [updatedItem],
        currentReviewRef: 'NK-1',
      })

      const itemNk1 = result.board.items.find((i) => i.ref === 'NK-1')
      expect(itemNk1?.title).toBe('Task 1 updated')
      expect(itemNk1?.stateId).toBe('s2')
      expect(result.reviewRef).toBe('NK-1') // review stays open on updated item
    })

    it('race 5: incoming snapshot omits the updated item -> retained update is preserved', () => {
      const omittingIncoming: KanbanBoardData = {
        states: baseBoard.states,
        items: [baseBoard.items[1]], // NK-1 omitted
      }
      const result = reconcileBoardResponse({
        previousBoard: baseBoard,
        incomingBoard: omittingIncoming,
        retainedCreates: [],
        retainedUpdates: [updatedItem],
        currentReviewRef: 'NK-1',
      })

      expect(result.board.items.map((i) => i.ref)).toContain('NK-1')
      const itemNk1 = result.board.items.find((i) => i.ref === 'NK-1')
      expect(itemNk1?.title).toBe('Task 1 updated')
      expect(result.reviewRef).toBe('NK-1')
    })

    it('race 6: subsequent refresh applies fresh server snapshot over older update', () => {
      const boardWithUpdate: KanbanBoardData = {
        states: baseBoard.states,
        items: [updatedItem, baseBoard.items[1]],
      }
      const freshServerSnapshot: KanbanBoardData = {
        states: baseBoard.states,
        items: [{ ...updatedItem, title: 'Server canonical title' }, baseBoard.items[1]],
      }
      const result = reconcileBoardResponse({
        previousBoard: boardWithUpdate,
        incomingBoard: freshServerSnapshot,
        retainedCreates: [],
        retainedUpdates: [],
        currentReviewRef: 'NK-1',
      })

      const itemNk1 = result.board.items.find((i) => i.ref === 'NK-1')
      expect(itemNk1?.title).toBe('Server canonical title')
      expect(result.reviewRef).toBe('NK-1')
    })
  })

  describe('concurrent creates and updates in flight simultaneously', () => {
    it('race 7: both create and update succeed during one listBoard call', () => {
      const incoming: KanbanBoardData = {
        states: baseBoard.states,
        items: [baseBoard.items[0], baseBoard.items[1]],
      }
      const result = reconcileBoardResponse({
        previousBoard: baseBoard,
        incomingBoard: incoming,
        retainedCreates: [createdItem],
        retainedUpdates: [updatedItem],
        currentReviewRef: 'NK-40',
      })

      expect(result.board.items.map((i) => i.ref)).toEqual(['NK-1', 'NK-2', 'NK-40'])
      const itemNk1 = result.board.items.find((i) => i.ref === 'NK-1')
      expect(itemNk1?.title).toBe('Task 1 updated')
      expect(result.reviewRef).toBe('NK-40') // newly created review stays open
      expect(result.visibleItemCount).toBe(3)
    })
  })

  describe('review reference and phase lifecycle', () => {
    it('closes review when item is not in incoming snapshot or retained writes', () => {
      const incoming: KanbanBoardData = {
        states: baseBoard.states,
        items: [baseBoard.items[1]],
      }
      const result = reconcileBoardResponse({
        previousBoard: baseBoard,
        incomingBoard: incoming,
        currentReviewRef: 'NK-1',
      })
      expect(result.reviewRef).toBeNull()
    })

    it('determines empty phase only when states and visible items are both zero', () => {
      const emptyBoard: KanbanBoardData = { states: [], items: [] }
      const emptyResult = reconcileBoardResponse({
        previousBoard: baseBoard,
        incomingBoard: emptyBoard,
      })
      expect(emptyResult.phase).toBe('empty')

      // 0 states but retained create present -> ready, not empty
      const createOnlyResult = reconcileBoardResponse({
        previousBoard: emptyBoard,
        incomingBoard: emptyBoard,
        retainedCreates: [createdItem],
      })
      expect(createOnlyResult.phase).toBe('ready')
      expect(createOnlyResult.visibleItemCount).toBe(1)
    })

    it('preserves object identity for unchanged items and states', () => {
      const incoming: KanbanBoardData = {
        states: structuredClone(baseBoard.states),
        items: [structuredClone(baseBoard.items[0]), structuredClone(baseBoard.items[1])],
      }
      const result = reconcileBoardResponse({
        previousBoard: baseBoard,
        incomingBoard: incoming,
      })
      expect(result.board.states[0]).toBe(baseBoard.states[0])
      expect(result.board.items[0]).toBe(baseBoard.items[0])
      expect(result.board.items[1]).toBe(baseBoard.items[1])
    })
  })

  describe('workItemsMatch and upsertWorkItem', () => {
    it('detects equal work items and appends or replaces items by ref', () => {
      const item1 = item('NK-1', 'Title 1', 's1')
      const item1Clone = { ...item1 }
      expect(workItemsMatch(item1, item1Clone)).toBe(true)
      expect(workItemsMatch(item1, { ...item1, title: 'Other' })).toBe(false)

      const list = [item1]
      expect(upsertWorkItem(list, item1Clone)).toBe(list)

      const replaced = upsertWorkItem(list, { ...item1, title: 'Updated' })
      expect(replaced).toHaveLength(1)
      expect(replaced[0].title).toBe('Updated')

      const appended = upsertWorkItem(list, item('NK-2', 'Title 2', 's1'))
      expect(appended).toHaveLength(2)
    })
  })
})

describe('kanban board logic - view helpers', () => {
  it('maps priorities to labels and select values both ways', () => {
    expect(priorityLabel(null)).toBe('None')
    expect(priorityLabel('urgent')).toBe('Urgent')
    expect(prioritySelectValue(null)).toBe('none')
    expect(prioritySelectValue('low')).toBe('low')
    expect(priorityFromSelect('none')).toBeNull()
    expect(priorityFromSelect('high')).toBe('high')
    expect(priorityFromSelect('bogus')).toBeNull()
    expect(PRIORITY_OPTIONS.map((option) => option.label)).toEqual([
      'Urgent',
      'High',
      'Medium',
      'Low',
      'None',
    ])
  })

  it('describes a blank description and keeps a non-blank one unchanged', () => {
    expect(descriptionText(null)).toBe('No description.')
    expect(descriptionText(' \n\t ')).toBe('No description.')
    expect(descriptionText(' body ')).toBe(' body ')
  })

  it('prefers the typed error message, then the Error message, then the fallback', () => {
    expect(
      writeFailureMessage({ nekodeAppError: true, code: 'network', message: 'Offline' }, 'x'),
    ).toBe('Offline')
    expect(writeFailureMessage(new Error('Boom'), 'x')).toBe('Boom')
    expect(writeFailureMessage(new Error('  '), 'Fallback')).toBe('Fallback')
    expect(writeFailureMessage('weird', 'Fallback')).toBe('Fallback')
  })
})

describe('reviewTextPatch (NEKODE-196)', () => {
  const base: WorkItem = { ...kanbanWorkItem('NK-1', 'Title', 's1'), description: 'Body' }

  it('returns only the changed fields', () => {
    expect(reviewTextPatch(base, { title: 'Title', description: 'Body' })).toEqual({})
    expect(reviewTextPatch(base, { title: 'New', description: 'Body' })).toEqual({ title: 'New' })
    expect(reviewTextPatch(base, { title: 'Title', description: 'New' })).toEqual({
      description: 'New',
    })
  })

  it('sends a cleared description as empty text', () => {
    expect(reviewTextPatch(base, { title: 'Title', description: ' \n ' })).toEqual({
      description: '',
    })
  })

  it('treats a blank draft as unchanged when the item has no or a blank description', () => {
    expect(
      reviewTextPatch({ ...base, description: null }, { title: 'Title', description: '' }),
    ).toEqual({})
    expect(
      reviewTextPatch({ ...base, description: '  ' }, { title: 'Title', description: '  ' }),
    ).toEqual({})
    expect(
      reviewTextPatch({ ...base, description: null }, { title: 'Title', description: 'Added' }),
    ).toEqual({
      description: 'Added',
    })
  })
})

// Subtasks amendment (NEKODE-212) rules 8, 11, 13: children come from the
// loaded items, the row text names the parent ref, and the Parent options
// leave out the item and its loaded descendants.
describe('kanban board logic - subtasks', () => {
  const sub = (ref: string, parentRef?: string): WorkItem => ({
    ...item(ref, `Title ${ref}`, 's1'),
    ...(parentRef === undefined ? {} : { parentId: `id-${parentRef}` }),
  })
  // A-1 has children A-2 and A-4 (board order); A-3 is a child of A-2.
  const items = [sub('A-1'), sub('A-2', 'A-1'), sub('A-3', 'A-2'), sub('A-4', 'A-1'), sub('B-1')]

  it('derives direct children in board order and every loaded descendant', () => {
    expect(childItems(items, 'id-A-1').map((entry) => entry.ref)).toEqual(['A-2', 'A-4'])
    expect(childItems(items, 'id-B-1')).toEqual([])
    expect([...descendantIds(items, 'id-A-1')].sort()).toEqual(['id-A-2', 'id-A-3', 'id-A-4'])
  })

  it('ends the descendant walk on a cycle in the data', () => {
    const cycle = [sub('C-1', 'C-2'), sub('C-2', 'C-1')]
    expect([...descendantIds(cycle, 'id-C-1')]).toEqual(['id-C-2'])
  })

  it('offers every loaded item except the item itself and its descendants', () => {
    expect(parentOptions(items, items[1] ?? null).map((entry) => entry.ref)).toEqual([
      'A-1',
      'A-4',
      'B-1',
    ])
    expect(parentOptions(items, null).map((entry) => entry.ref)).toEqual([
      'A-1',
      'A-2',
      'A-3',
      'A-4',
      'B-1',
    ])
  })

  it('counts direct subtasks in every status, and the completed ones apart', () => {
    const done = (ref: string): WorkItem => ({ ...sub(ref, 'P-1'), stateGroup: 'completed' })
    const cancelled: WorkItem = { ...sub('P-4', 'P-1'), stateGroup: 'cancelled' }
    const family = [sub('P-1'), done('P-2'), done('P-3'), cancelled, sub('P-5', 'P-2')]
    expect(subtaskCountText(family, sub('P-1'))).toBe('3 subtasks, 2 done')
    expect(subtaskCountText(family, sub('P-2'))).toBe('1 subtask')
    expect(subtaskCountText(family, sub('P-5'))).toBeNull()
  })

  describe('taskTree (NEKODE-325)', () => {
    const asc = { sortBy: 'slug', direction: 'asc' } as const
    const desc = { sortBy: 'slug', direction: 'desc' } as const
    /** `ref` or `(ref)` of a quiet row, with its subtasks in brackets. */
    const draw = (nodes: TaskTreeNode[]): string =>
      nodes
        .map(({ item, isContext, subtasks }) => {
          const name = isContext ? `(${item.ref})` : item.ref
          return subtasks.length === 0 ? name : `${name}[${draw(subtasks)}]`
        })
        .join(' ')

    it('sorts the top rows and every family apart, at every level', () => {
      const all = [sub('T-1'), sub('T-2', 'T-5'), sub('T-3', 'T-5'), sub('T-4', 'T-2'), sub('T-5')]
      expect(draw(taskTree(all, all, desc))).toBe('T-5[T-3 T-2[T-4]] T-1')
      expect(draw(taskTree(all, all, asc))).toBe('T-1 T-5[T-2[T-4] T-3]')
    })

    it('puts a parent that is not listed above its subtasks as a top row', () => {
      const all = [sub('T-1'), sub('T-2', 'T-1'), sub('T-3', 'T-2'), sub('T-4')]
      const listed = all.filter(({ ref }) => ref !== 'T-2')
      expect(draw(taskTree(listed, all, asc))).toBe('T-1 (T-2)[T-3] T-4')
    })

    it('lists a task whose parent is not loaded as a top row', () => {
      const all = [sub('T-2', 'GONE-1')]
      expect(draw(taskTree(all, all, asc))).toBe('T-2')
    })

    it.each([
      ['its own parent', [sub('T-1', 'T-1')], 'T-1'],
      [
        'a cycle with a branch',
        [sub('T-1', 'T-2'), sub('T-2', 'T-3'), sub('T-3', 'T-2')],
        'T-2[T-1 T-3]',
      ],
    ])('shows every task once with %s in the data', (_name, all, expected) => {
      expect(draw(taskTree(all, all, asc))).toBe(expected)
    })
  })

  it('treats a cleared parent as a change so the board replaces the stored item', () => {
    const withParent = sub('A-2', 'A-1')
    const cleared = sub('A-2')
    expect(workItemsMatch(withParent, cleared)).toBe(false)
    expect(workItemsMatch(cleared, withParent)).toBe(false)
    expect(upsertWorkItem([withParent], cleared)).toEqual([cleared])
  })
})
