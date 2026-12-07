import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isPluginEditorRevision,
  isPluginEditorText,
  type PluginEditorValue,
} from '../../../src/shared/contracts/plugins-contract'

/** Synchronous operations serialize the scratchpad inside its dedicated child process. */
export class NoteStore {
  private readonly path: string

  constructor(private readonly directory: string) {
    this.path = join(directory, 'note.json')
  }

  read(): PluginEditorValue {
    let raw: Buffer
    try {
      raw = readFileSync(this.path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', revision: 0 }
      throw new Error('Cannot read the saved note.')
    }
    try {
      const { version, revision, text } = JSON.parse(
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw),
      )
      if (version === 1 && isPluginEditorRevision(revision) && isPluginEditorText(text))
        return { text, revision }
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error
    }
    throw new Error('The saved note has an invalid format.')
  }

  save(text: unknown, revision: unknown): PluginEditorValue {
    if (!isPluginEditorText(text)) throw new Error('The note must fit in 16 KiB of UTF-8 text.')
    if (!isPluginEditorRevision(revision)) throw new Error('The note revision is invalid.')
    const saved = this.read()
    if (revision !== saved.revision)
      throw new Error('The saved note changed. Review it before saving.')
    if (revision === Number.MAX_SAFE_INTEGER)
      throw new Error('The note revision limit was reached.')
    const value = { text, revision: revision + 1 }
    const temporary = join(this.directory, `.note-${randomUUID()}.tmp`)
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      writeFileSync(temporary, JSON.stringify({ version: 1, ...value }), {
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
          'Cannot save the note or remove the temporary file. The previous note is intact.',
        )
      }
      throw new Error('Cannot save the note. The previous saved note is intact.')
    }
    return value
  }
}
