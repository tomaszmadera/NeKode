import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NoteStore } from './note-store'

vi.mock('node:fs', { spy: true })

const id = '20d854cc-4720-42cc-8a11-e50cfe802d37'
const secondId = '96f21297-2fa2-4c06-a057-6ebe3a57848c'
const list = { kind: 'list', offset: 0 } as const
const read = { kind: 'read', id } as const

let profile: string
let directory: string
let store: NoteStore

beforeEach(() => {
  profile = fs.mkdtempSync(join(tmpdir(), 'nekode-quick-notes-'))
  directory = join(profile, 'notes')
  store = new NoteStore(directory)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(profile, { recursive: true, force: true })
})

describe('Quick notes file', () => {
  it('imports the exact legacy note once, keeping the original even after deletion', () => {
    const text = '  zażółć 🐈\n<script>\n   '
    fs.mkdirSync(directory)
    const path = join(directory, 'note.json')
    const original = JSON.stringify({ version: 1, revision: 3, text })
    fs.writeFileSync(path, original)
    vi.mocked(fs.renameSync).mockImplementationOnce(() => {
      throw new Error('disk write failed')
    })
    expect(() => store.invoke(list)).toThrow('The previous data is intact')
    expect(fs.readdirSync(directory)).toEqual(['note.json'])
    const restarted = new NoteStore(directory)
    const imported = restarted.invoke(list)
    if (imported.kind !== 'list') throw new Error('Expected the list')
    expect(imported.notes).toEqual([
      { id: expect.any(String), createdAt: expect.any(Number), preview: 'zażółć 🐈', revision: 1 },
    ])
    const [note] = imported.notes
    expect(store.invoke(list)).toEqual(imported)
    expect(store.invoke({ kind: 'read', id: note.id })).toMatchObject({ note: { text } })
    store.invoke({ kind: 'delete', id: note.id, revision: note.revision })
    expect(new NoteStore(directory).invoke(list)).toEqual({
      kind: 'list',
      notes: [],
      hasMore: false,
    })
    expect(fs.readFileSync(path, 'utf8')).toBe(original)
  })

  it('starts empty for an empty legacy note', () => {
    fs.mkdirSync(directory)
    fs.writeFileSync(join(directory, 'note.json'), '{"version":1,"revision":0,"text":""}')
    expect(store.invoke(list)).toEqual({ kind: 'list', notes: [], hasMore: false })
  })

  it('keeps independent revisions and creation order for notes made in the same millisecond', () => {
    vi.spyOn(Date, 'now').mockReturnValue(2000)
    const create = { kind: 'create', id, text: 'first' } as const
    expect(store.invoke(create)).toMatchObject({ note: { text: 'first', revision: 1 } })
    store.invoke({ kind: 'create', id: secondId, text: 'second' })
    expect(store.invoke(create)).toMatchObject({ note: { text: 'first', revision: 1 } })
    store.invoke({ kind: 'update', id, text: '', revision: 1 })
    expect(() => store.invoke({ kind: 'delete', id, revision: 1 })).toThrow('changed')
    expect(() => store.invoke({ kind: 'update', id, text: 'stale', revision: 1 })).toThrow(
      'changed',
    )
    expect(new NoteStore(directory).invoke(list)).toEqual({
      kind: 'list',
      notes: [
        { id: secondId, preview: 'second', revision: 1, createdAt: 2000 },
        { id, preview: '', revision: 2, createdAt: 2000 },
      ],
      hasMore: false,
    })
  })

  it('preserves the previous revision after oversized input or failed atomic replacement', () => {
    const text = 'ą'.repeat(8192)
    store.invoke({ kind: 'create', id, text })
    expect(() => store.invoke({ kind: 'update', id, text: `${text}a`, revision: 1 })).toThrow(
      'invalid',
    )
    vi.mocked(fs.renameSync).mockImplementationOnce(() => {
      throw new Error('disk write failed')
    })
    expect(() => store.invoke({ kind: 'update', id, text: 'new value', revision: 1 })).toThrow(
      'The previous data is intact',
    )
    expect(new NoteStore(directory).invoke(read)).toMatchObject({ note: { text, revision: 1 } })
    expect(fs.readdirSync(directory)).toEqual(['notes.json'])
  })

  it('surfaces unreadable or malformed data and keeps the original file', () => {
    fs.mkdirSync(directory)
    const path = join(directory, 'note.json')
    fs.writeFileSync(path, '{bad record')
    expect(() => store.invoke(list)).toThrow('invalid')
    expect(() => store.invoke({ kind: 'create', id, text: 'replacement' })).toThrow('invalid')
    expect(fs.readFileSync(path, 'utf8')).toBe('{bad record')
    vi.mocked(fs.readFileSync).mockImplementationOnce(() => {
      throw new Error('access denied')
    })
    expect(() => store.invoke(list)).toThrow('Cannot read')
  })

  it('rejects extra note fields instead of returning them or rewriting the collection', () => {
    fs.mkdirSync(directory)
    const path = join(directory, 'notes.json')
    const original = JSON.stringify({
      version: 1,
      notes: [{ id, text: 'saved', revision: 1, createdAt: 2000, extra: 'x'.repeat(1024 * 1024) }],
    })
    fs.writeFileSync(path, original)

    expect(() => store.invoke(read)).toThrow('The format of the saved notes is invalid.')
    expect(() => store.invoke({ kind: 'update', id, text: 'replacement', revision: 1 })).toThrow(
      'The format of the saved notes is invalid.',
    )
    expect(fs.readFileSync(path, 'utf8')).toBe(original)
  })

  it('rejects invalid UTF-8 within an otherwise valid note record', () => {
    fs.mkdirSync(directory)
    const path = join(directory, 'note.json')
    const bytes = Buffer.concat([
      Buffer.from('{"version":1,"revision":1,"text":"'),
      Buffer.from([0xff]),
      Buffer.from('"}'),
    ])
    fs.writeFileSync(path, bytes)
    expect(() => store.invoke(list)).toThrow('invalid')
    expect(() => store.invoke({ kind: 'create', id, text: 'replacement' })).toThrow('invalid')
    expect(fs.readFileSync(path)).toEqual(bytes)
  })
})
