import {
  KANBAN_PRIORITIES,
  KANBAN_STATE_GROUPS,
  type KanbanComment,
  type KanbanState,
  type KanbanStateGroup,
  type WorkItem,
} from '@shared/ipc-contract'

// Response normalization (spec kanban-adapter-interface Business rules).
// The wire shapes are adapter-produced JSON; anything outside the normalized
// contract is a protocol violation, never a best-effort coercion. States and
// items outside the stateGroup enum, priorities outside the fixed set, or
// missing required fields reject with KanbanProtocolError; the Kanban service
// reports it as `protocol` naming the plugin and the action (NEKODE-210
// Behaviour 7).

/** A plugin result outside the normalized contract. */
export class KanbanProtocolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KanbanProtocolError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(record: Record<string, unknown>, key: string, what: string): string {
  const value = record[key]
  if (typeof value !== 'string') {
    throw new KanbanProtocolError(`${what}: "${key}" must be a string`)
  }
  if (value.length === 0) {
    throw new KanbanProtocolError(`${what}: "${key}" must be non-empty`)
  }
  return value
}

function requireGroup(
  record: Record<string, unknown>,
  key: 'group' | 'stateGroup',
  what: string,
): KanbanStateGroup {
  const value = record[key]
  if (typeof value !== 'string' || !KANBAN_STATE_GROUPS.includes(value as KanbanStateGroup)) {
    throw new KanbanProtocolError(
      `${what}: "${key}" must be one of ${KANBAN_STATE_GROUPS.join('|')}`,
    )
  }
  return value as KanbanStateGroup
}

/** Parses and validates the listStates payload. */
export function normalizeStates(data: unknown): KanbanState[] {
  if (!Array.isArray(data)) {
    throw new KanbanProtocolError('listStates data must be an array')
  }
  return data.map((entry, index) => {
    const what = `listStates[${index}]`
    if (!isRecord(entry)) {
      throw new KanbanProtocolError(`${what} must be an object`)
    }
    const order = entry.order
    if (typeof order !== 'number' || !Number.isSafeInteger(order)) {
      throw new KanbanProtocolError(`${what}: "order" must be an integer`)
    }
    return {
      id: requireString(entry, 'id', what),
      name: requireString(entry, 'name', what),
      group: requireGroup(entry, 'group', what),
      order,
    }
  })
}

/**
 * `parentId` of an item from a source with `subtasks` (NEKODE-212 rule 5):
 * absent or null is no parent, a non-empty string is the parent id.
 */
function optionalParentId(record: Record<string, unknown>, what: string): string | undefined {
  const value = record.parentId
  if (value === null || value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new KanbanProtocolError(`${what}: "parentId" must be a non-empty string or null`)
  }
  return value
}

/**
 * Parses and validates one item entry of a listItems/getItem/create/update
 * payload. `subtasks` is the source's capability: without it a returned
 * `parentId` is dropped (NEKODE-212 rule 4).
 */
export function normalizeItem(entry: unknown, what: string, subtasks = false): WorkItem {
  if (!isRecord(entry)) {
    throw new KanbanProtocolError(`${what} must be an object`)
  }
  const stateId = requireString(entry, 'stateId', what)
  const stateName = requireString(entry, 'stateName', what)
  const group = requireGroup(entry, 'stateGroup', what)
  const priority = entry.priority
  if (
    priority !== null &&
    (typeof priority !== 'string' || !KANBAN_PRIORITIES.includes(priority as never))
  ) {
    throw new KanbanProtocolError(
      `${what}: "priority" must be one of ${KANBAN_PRIORITIES.join('|')} or null`,
    )
  }
  const optional = (key: 'assignee' | 'url' | 'updatedAt'): string | null => {
    const value = entry[key]
    if (value === null || value === undefined) {
      return null
    }
    if (typeof value !== 'string') {
      throw new KanbanProtocolError(`${what}: "${key}" must be a string or null`)
    }
    return value
  }
  const description = entry.description
  if (description !== null && description !== undefined && typeof description !== 'string') {
    throw new KanbanProtocolError(`${what}: "description" must be a string or null`)
  }
  const parentId = subtasks ? optionalParentId(entry, what) : undefined
  return {
    ref: requireString(entry, 'ref', what),
    id: requireString(entry, 'id', what),
    title: requireString(entry, 'title', what),
    description: description ?? null,
    stateId,
    stateName,
    stateGroup: group,
    priority: (priority ?? null) as WorkItem['priority'],
    assignee: optional('assignee'),
    url: optional('url'),
    updatedAt: optional('updatedAt'),
    ...(parentId === undefined ? {} : { parentId }),
  }
}

export type LaunchItem = Pick<WorkItem, 'id' | 'ref' | 'title' | 'description' | 'url'>

export function normalizeLaunchItem(entry: unknown): LaunchItem {
  const what = 'getLaunchItem data'
  if (!isRecord(entry)) throw new KanbanProtocolError(`${what} must be an object`)
  const { description, url } = entry
  if (description !== null && typeof description !== 'string') {
    throw new KanbanProtocolError(`${what}: "description" must be a string or null`)
  }
  if (url !== null && typeof url !== 'string') {
    throw new KanbanProtocolError(`${what}: "url" must be a string or null`)
  }
  return {
    id: requireString(entry, 'id', what),
    ref: requireString(entry, 'ref', what),
    title: requireString(entry, 'title', what),
    description,
    url,
  }
}

/** Parses and validates the listItems payload (an array of items). */
export function normalizeItems(data: unknown, subtasks = false): WorkItem[] {
  if (!Array.isArray(data)) {
    throw new KanbanProtocolError('listItems data must be an array')
  }
  return data.map((entry, index) => normalizeItem(entry, `listItems[${index}]`, subtasks))
}

/** Parses and validates the listComments payload (an array of KanbanComment objects). */
export function normalizeComments(data: unknown, what: string): KanbanComment[] {
  if (!Array.isArray(data)) {
    throw new KanbanProtocolError(`${what} must be an array`)
  }
  return data.map((entry, index) => {
    const itemWhat = `${what}[${index}]`
    if (!isRecord(entry)) {
      throw new KanbanProtocolError(`${itemWhat} must be an object`)
    }
    const id = requireString(entry, 'id', itemWhat)
    const text = typeof entry.text === 'string' ? entry.text : ''
    const optional = (key: 'author' | 'createdAt'): string | null => {
      const value = entry[key]
      if (value === null || value === undefined) {
        return null
      }
      if (typeof value !== 'string') {
        throw new KanbanProtocolError(`${itemWhat}: "${key}" must be a string or null`)
      }
      return value
    }
    return {
      id,
      author: optional('author'),
      text,
      createdAt: optional('createdAt'),
    }
  })
}
