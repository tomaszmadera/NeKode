import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NoteStore } from './note-store'

vi.mock('node:fs', { spy: true })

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
  it('round-trips literal text and empty saves with revision across instances', () => {
    expect(store.read()).toEqual({ text: '', revision: 0 })
    const text = '  zażółć 🐈\n<script>\n   '
    expect(store.save(text, 0)).toEqual({ text, revision: 1 })
    const restarted = new NoteStore(directory)
    expect(restarted.read()).toEqual({ text, revision: 1 })
    expect(() => restarted.save('stale version', 0)).toThrow('changed')
    expect(restarted.save('', 1)).toEqual({ text: '', revision: 2 })
    expect(new NoteStore(directory).read()).toEqual({ text: '', revision: 2 })
  })

  it('preserves the previous revision after oversized input or failed atomic replacement', () => {
    const text = 'ą'.repeat(8192)
    expect(store.save(text, 0)).toEqual({ text, revision: 1 })
    expect(() => store.save(`${text}a`, 1)).toThrow('16 KiB')
    vi.mocked(fs.renameSync).mockImplementationOnce(() => {
      throw new Error('disk write failed')
    })
    expect(() => store.save('new value', 1)).toThrow('previous saved note is intact')
    expect(new NoteStore(directory).read()).toEqual({ text, revision: 1 })
    expect(fs.readdirSync(directory)).toEqual(['note.json'])
  })

  it('surfaces unreadable or malformed data and keeps the original file', () => {
    fs.mkdirSync(directory)
    const path = join(directory, 'note.json')
    fs.writeFileSync(path, '{bad record')
    expect(() => store.read()).toThrow('invalid format')
    expect(() => store.save('replacement', 0)).toThrow('invalid format')
    expect(fs.readFileSync(path, 'utf8')).toBe('{bad record')
    vi.mocked(fs.readFileSync).mockImplementationOnce(() => {
      throw new Error('access denied')
    })
    expect(() => store.read()).toThrow('Cannot read the saved note')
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
    expect(() => store.read()).toThrow('invalid format')
    expect(() => store.save('replacement', 1)).toThrow('invalid format')
    expect(fs.readFileSync(path)).toEqual(bytes)
  })
})
