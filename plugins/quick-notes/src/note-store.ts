import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isPluginEditorRevision,
  isPluginEditorText,
  PLUGIN_EDITOR_MAX_BYTES,
} from '../../../src/shared/contracts/plugins-contract'
import {
  isQuickNote,
  isQuickNotesAction,
  QUICK_NOTES_PAGE_SIZE,
  QUICK_NOTES_PREVIEW_LENGTH,
  type QuickNote,
  type QuickNotePreview,
  type QuickNotesResult,
} from '../../../src/shared/contracts/quick-notes-contract'

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function readRecord(path: string, label: string, maxBytes?: number): unknown {
  let raw: Buffer
  try {
    raw = readFileSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error(`Cannot read ${label}.`)
  }
  try {
    if (maxBytes === undefined || raw.length <= maxBytes) return JSON.parse(decoder.decode(raw))
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error
  }
  throw new Error(`The format of ${label} is invalid.`)
}

function notePreview({ id, revision, createdAt, text }: QuickNote): QuickNotePreview {
  const firstLine =
    text
      .split(/\r\n|[\r\n]/)
      .find((line) => line.trim())
      ?.trim() ?? ''
  const preview = firstLine.slice(0, QUICK_NOTES_PREVIEW_LENGTH).replace(/[\uD800-\uDBFF]$/u, '')
  return { id, revision, createdAt, preview }
}

/** Synchronous operations serialize the collection in its dedicated child process. */
export class NoteStore {
  private readonly path: string

  constructor(private readonly directory: string) {
    this.path = join(directory, 'notes.json')
  }

  invoke(action: unknown): QuickNotesResult {
    if (!isQuickNotesAction(action)) throw new Error('The Quick notes action is invalid.')
    const notes = this.read()
    if (action.kind === 'list') {
      return {
        kind: 'list',
        notes: notes.slice(action.offset, action.offset + QUICK_NOTES_PAGE_SIZE).map(notePreview),
        hasMore: action.offset + QUICK_NOTES_PAGE_SIZE < notes.length,
      }
    }

    const index = notes.findIndex((note) => note.id === action.id)
    const current = notes[index]
    if (action.kind === 'read') return { kind: 'read', note: current ?? null }
    if (action.kind === 'create') {
      if (current) {
        if (current.revision === 1 && current.text === action.text)
          return { kind: 'create', note: current }
        throw new Error('A note with this ID already exists.')
      }
      const note = {
        id: action.id,
        text: action.text,
        revision: 1,
        createdAt: Math.max(Date.now(), notes[0]?.createdAt ?? 0),
      }
      this.write([note, ...notes])
      return { kind: 'create', note }
    }
    if (!current) throw new Error('This note was deleted.')
    if (current.revision !== action.revision)
      throw new Error('The saved note changed. Review it before trying again.')
    if (action.kind === 'delete') {
      notes.splice(index, 1)
      this.write(notes)
      return { kind: 'delete', id: current.id }
    }
    if (current.revision === Number.MAX_SAFE_INTEGER)
      throw new Error('The note revision limit was reached.')
    const note = { ...current, text: action.text, revision: current.revision + 1 }
    notes[index] = note
    this.write(notes)
    return { kind: 'update', note }
  }

  private read(): QuickNote[] {
    const record = readRecord(this.path, 'the saved notes') as
      | { version?: unknown; notes?: unknown }
      | null
      | undefined
    if (record === undefined) return this.migrate()
    if (record?.version === 1 && Array.isArray(record.notes) && record.notes.every(isQuickNote)) {
      const { notes } = record
      if (
        new Set(notes.map((note) => note.id)).size === notes.length &&
        notes.every((note, index) => index === 0 || note.createdAt <= notes[index - 1].createdAt)
      )
        return notes
    }
    throw new Error('The format of the saved notes is invalid.')
  }

  private migrate(): QuickNote[] {
    // The collection file also marks migration complete. The legacy file stays untouched.
    const legacy = readRecord(
      join(this.directory, 'note.json'),
      'the previous saved note',
      6 * PLUGIN_EDITOR_MAX_BYTES + 128,
    ) as { version?: unknown; revision?: unknown; text?: unknown } | null | undefined
    if (
      legacy !== undefined &&
      (legacy?.version !== 1 ||
        !isPluginEditorRevision(legacy.revision) ||
        !isPluginEditorText(legacy.text))
    )
      throw new Error('The format of the previous saved note is invalid.')
    const text = legacy?.text
    const notes =
      isPluginEditorText(text) && text !== ''
        ? [{ id: randomUUID(), text, revision: 1, createdAt: Date.now() }]
        : []
    this.write(notes)
    return notes
  }

  private write(notes: QuickNote[]): void {
    const temporary = join(this.directory, `.notes-${randomUUID()}.tmp`)
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      writeFileSync(temporary, JSON.stringify({ version: 1, notes }), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      })
      renameSync(temporary, this.path)
    } catch {
      try {
        rmSync(temporary, { force: true })
      } catch {
        throw new Error(
          'Cannot save Quick notes or remove the temporary file. The previous data is intact.',
        )
      }
      throw new Error('Cannot save Quick notes. The previous data is intact.')
    }
  }
}
