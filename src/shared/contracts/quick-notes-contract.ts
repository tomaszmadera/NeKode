import {
  isPluginEditorRevision,
  isPluginEditorText,
  type PluginEditorValue,
} from './plugins-contract'

export const QUICK_NOTES_RPC_METHOD = 'quickNotes/invoke'
export const QUICK_NOTES_PAGE_SIZE = 50
export const QUICK_NOTES_PREVIEW_LENGTH = 160

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function isQuickNoteId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && UUID_PATTERN.test(value)
}

export interface QuickNote extends PluginEditorValue {
  id: string
  createdAt: number
}

export interface QuickNotePreview extends Omit<QuickNote, 'text'> {
  preview: string
}

export type QuickNotesAction =
  | { kind: 'list'; offset: number }
  | { kind: 'read'; id: string }
  | { kind: 'create'; id: string; text: string }
  | { kind: 'update'; id: string; text: string; revision: number }
  | { kind: 'delete'; id: string; revision: number }

export type QuickNotesResult =
  | { kind: 'list'; notes: QuickNotePreview[]; hasMore: boolean }
  | { kind: 'read'; note: QuickNote | null }
  | { kind: 'create'; note: QuickNote }
  | { kind: 'update'; note: QuickNote }
  | { kind: 'delete'; id: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isQuickNotesAction(value: unknown): value is QuickNotesAction {
  if (!isRecord(value)) return false
  const fieldCount = Object.keys(value).length
  if (value.kind === 'list') return fieldCount === 2 && isPluginEditorRevision(value.offset)
  if (!isQuickNoteId(value.id)) return false
  switch (value.kind) {
    case 'read':
      return fieldCount === 2
    case 'create':
      return fieldCount === 3 && isPluginEditorText(value.text)
    case 'update':
      return (
        fieldCount === 4 && isPluginEditorText(value.text) && isQuickNoteRevision(value.revision)
      )
    case 'delete':
      return fieldCount === 3 && isQuickNoteRevision(value.revision)
    default:
      return false
  }
}

function isQuickNoteRevision(value: unknown): value is number {
  return isPluginEditorRevision(value) && value > 0
}

function hasNoteMetadata(value: Record<string, unknown>): boolean {
  return (
    isQuickNoteId(value.id) &&
    isPluginEditorRevision(value.createdAt) &&
    value.createdAt <= 8_640_000_000_000_000 &&
    isQuickNoteRevision(value.revision)
  )
}

export function isQuickNote(value: unknown): value is QuickNote {
  return (
    isRecord(value) &&
    Object.keys(value).length === 4 &&
    hasNoteMetadata(value) &&
    isPluginEditorText(value.text)
  )
}

function isQuickNotePreview(value: unknown): value is QuickNotePreview {
  return (
    isRecord(value) &&
    Object.keys(value).length === 4 &&
    hasNoteMetadata(value) &&
    typeof value.preview === 'string' &&
    value.preview.length <= QUICK_NOTES_PREVIEW_LENGTH
  )
}

export function isQuickNotesResult(
  action: QuickNotesAction,
  value: unknown,
): value is QuickNotesResult {
  if (!isRecord(value) || action.kind !== value.kind) return false
  switch (action.kind) {
    case 'list':
      return (
        typeof value.hasMore === 'boolean' &&
        Array.isArray(value.notes) &&
        value.notes.length <= QUICK_NOTES_PAGE_SIZE &&
        (!value.hasMore || value.notes.length === QUICK_NOTES_PAGE_SIZE) &&
        value.notes.every(isQuickNotePreview) &&
        new Set(value.notes.map((note) => note.id)).size === value.notes.length
      )
    case 'read':
      return value.note === null || (isQuickNote(value.note) && value.note.id === action.id)
    case 'create':
      return (
        isQuickNote(value.note) &&
        value.note.id === action.id &&
        value.note.text === action.text &&
        value.note.revision === 1
      )
    case 'update':
      return (
        isQuickNote(value.note) &&
        value.note.id === action.id &&
        value.note.text === action.text &&
        value.note.revision === action.revision + 1
      )
    case 'delete':
      return value.id === action.id
  }
}
