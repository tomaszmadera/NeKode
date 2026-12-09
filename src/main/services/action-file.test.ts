import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  promises as nodeFs,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppError } from '@shared/ipc-error'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ActionFileStore,
  actionTrustDigest,
  fileActionId,
  parseActionFileDocument,
  parseFileActionId,
  serializeActionFileDocument,
} from './action-file'

// Project actions file (project-actions-file spec Business rules, Errors,
// Authorization). Expected results come from the spec's file format, field
// rules, digest definition and error texts.

const CHANNEL = 'actions:test'
const INVALID_PREFIX = 'The action file .nekode/actions.json is not valid: '

/** The spec's example document, byte for byte. */
const SPEC_EXAMPLE = `{
  "schemaVersion": 1,
  "revision": 3,
  "actions": [
    {
      "id": "dev-server",
      "title": "Dev server",
      "command": "pnpm dev",
      "runMode": "bottom-terminal",
      "cwd": null,
      "icon": "play",
      "group": null,
      "confirm": false,
      "sortOrder": 0
    }
  ]
}
`

function documentWith(actions: unknown[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ schemaVersion: 1, revision: 1, actions, ...extra })
}

const minimal = { id: 'dev', title: 'Dev', command: 'pnpm dev', runMode: 'bottom-terminal' }

function parseError(text: string): AppError {
  try {
    parseActionFileDocument(text, CHANNEL)
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('expected the parse to fail')
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('expected a rejection')
}

describe('parseActionFileDocument', () => {
  it('round-trips the spec example in the stable format', () => {
    const document = parseActionFileDocument(SPEC_EXAMPLE, CHANNEL)
    expect(document.revision).toBe(3)
    expect(serializeActionFileDocument(document)).toBe(SPEC_EXAMPLE)
  })

  it('applies the defaults of the optional fields, sortOrder from the array index', () => {
    const document = parseActionFileDocument(
      documentWith([minimal, { ...minimal, id: 'test', title: 'Test' }]),
      CHANNEL,
    )
    expect(document.actions).toEqual([
      { ...minimal, cwd: null, icon: null, group: null, confirm: false, sortOrder: 0 },
      {
        ...minimal,
        id: 'test',
        title: 'Test',
        cwd: null,
        icon: null,
        group: null,
        confirm: false,
        sortOrder: 1,
      },
    ])
  })

  it('accepts an empty action list and trims a group, an empty group meaning none', () => {
    expect(parseActionFileDocument(documentWith([]), CHANNEL).actions).toEqual([])
    const document = parseActionFileDocument(
      documentWith([
        { ...minimal, group: '  Checks ' },
        { ...minimal, id: 'b', group: '   ' },
      ]),
      CHANNEL,
    )
    expect(document.actions.map((action) => action.group)).toEqual(['Checks', null])
  })

  it.each([['web'], ['web/api'], ['./web'], ['/srv/app']])('accepts the cwd %j', (cwd) => {
    expect(
      parseActionFileDocument(documentWith([{ ...minimal, cwd }]), CHANNEL).actions[0].cwd,
    ).toBe(cwd)
  })

  it.each([
    ['not JSON', '{', 'it is not valid JSON'],
    ['an array document', '[]', 'the document is not an object'],
    [
      'schemaVersion 2',
      JSON.stringify({ schemaVersion: 2, revision: 1, actions: [] }),
      'schemaVersion must be 1',
    ],
    [
      'a missing revision',
      JSON.stringify({ schemaVersion: 1, actions: [] }),
      'the document is missing "revision"',
    ],
    ['revision 0', documentWith([], { revision: 0 }), 'revision must be a positive integer'],
    [
      'a fractional revision',
      documentWith([], { revision: 1.5 }),
      'revision must be a positive integer',
    ],
    [
      'a string revision',
      documentWith([], { revision: '1' }),
      'revision must be a positive integer',
    ],
    ['actions not an array', documentWith([], { actions: {} }), 'actions must be an array'],
    [
      'an unknown document field',
      documentWith([], { extra: true }),
      'the document has an unknown field "extra"',
    ],
    [
      'an unknown action field',
      documentWith([{ ...minimal, env: {} }]),
      'actions[0] has an unknown field "env"',
    ],
    [
      'a missing id',
      documentWith([{ title: 'a', command: 'b', runMode: 'modal' }]),
      'actions[0] is missing "id"',
    ],
    [
      'a missing runMode',
      documentWith([{ id: 'a', title: 'a', command: 'b' }]),
      'actions[0] is missing "runMode"',
    ],
    [
      'an empty id',
      documentWith([{ ...minimal, id: '' }]),
      'actions[0].id must be 1 to 64 characters',
    ],
    [
      'a 65-character id',
      documentWith([{ ...minimal, id: 'a'.repeat(65) }]),
      'actions[0].id must be 1 to 64 characters',
    ],
    [
      'an id with a colon',
      documentWith([{ ...minimal, id: 'a:b' }]),
      'actions[0].id must be 1 to 64 characters',
    ],
    [
      'an id with a space',
      documentWith([{ ...minimal, id: 'a b' }]),
      'actions[0].id must be 1 to 64 characters',
    ],
    ['a duplicate id', documentWith([minimal, minimal]), 'action id "dev" is duplicated'],
    [
      'a blank title',
      documentWith([{ ...minimal, title: '  ' }]),
      'actions[0].title must be a non-empty string',
    ],
    [
      'a blank command',
      documentWith([{ ...minimal, command: '' }]),
      'actions[0].command must be a non-empty string',
    ],
    [
      'an unknown runMode',
      documentWith([{ ...minimal, runMode: 'popup' }]),
      'actions[0].runMode must be one of',
    ],
    [
      'a 61-character group',
      documentWith([{ ...minimal, group: 'g'.repeat(61) }]),
      'actions[0].group must be at most 60 characters',
    ],
    [
      'a numeric group',
      documentWith([{ ...minimal, group: 1 }]),
      'actions[0].group must be a string or null',
    ],
    [
      'a string confirm',
      documentWith([{ ...minimal, confirm: 'yes' }]),
      'actions[0].confirm must be a boolean',
    ],
    [
      'a fractional sortOrder',
      documentWith([{ ...minimal, sortOrder: 0.5 }]),
      'actions[0].sortOrder must be an integer',
    ],
    [
      'a numeric icon',
      documentWith([{ ...minimal, icon: 5 }]),
      'actions[0].icon must be a non-empty string or null',
    ],
    [
      'a parent cwd',
      documentWith([{ ...minimal, cwd: '../x' }]),
      'actions[0].cwd must not contain ".." segments',
    ],
    [
      'an inner parent cwd',
      documentWith([{ ...minimal, cwd: 'web/../../x' }]),
      'actions[0].cwd must not contain ".." segments',
    ],
    [
      'an absolute cwd with ..',
      documentWith([{ ...minimal, cwd: '/srv/../etc' }]),
      'actions[0].cwd must not contain ".." segments',
    ],
    [
      'a backslash relative cwd',
      documentWith([{ ...minimal, cwd: 'web\\api' }]),
      'actions[0].cwd must use "/" separators',
    ],
    [
      'an empty cwd',
      documentWith([{ ...minimal, cwd: '' }]),
      'actions[0].cwd must be a non-empty path or null',
    ],
    [
      'a NUL cwd',
      documentWith([{ ...minimal, cwd: 'web\u0000' }]),
      'actions[0].cwd must not contain NUL characters',
    ],
    [
      'a numeric cwd',
      documentWith([{ ...minimal, cwd: 1 }]),
      'actions[0].cwd must be a string or null',
    ],
  ])('rejects %s with validation_error naming the field', (_name, text, detail) => {
    const error = parseError(text)
    expect(error.code).toBe('validation_error')
    expect(error.message.startsWith(`${INVALID_PREFIX}${detail}`)).toBe(true)
    expect(error.message.endsWith('.')).toBe(true)
  })
})

describe('actionTrustDigest', () => {
  const action = { command: 'pnpm dev', cwd: null, runMode: 'bottom-terminal' as const }

  it('is the SHA-256 of the canonical executable fields with the command trimmed', () => {
    const expected = createHash('sha256')
      .update('{"command":"pnpm dev","cwd":null,"runMode":"bottom-terminal"}', 'utf8')
      .digest('hex')
    expect(actionTrustDigest(action)).toBe(expected)
    expect(actionTrustDigest({ ...action, command: '  pnpm dev\n' })).toBe(expected)
  })

  it('changes with command, cwd and runMode', () => {
    const base = actionTrustDigest(action)
    expect(actionTrustDigest({ ...action, command: 'pnpm build' })).not.toBe(base)
    expect(actionTrustDigest({ ...action, cwd: 'web' })).not.toBe(base)
    expect(actionTrustDigest({ ...action, cwd: './web' })).not.toBe(
      actionTrustDigest({ ...action, cwd: 'web' }),
    )
    expect(actionTrustDigest({ ...action, runMode: 'background' })).not.toBe(base)
  })
})

describe('file action ids', () => {
  it('round-trips file:<projectId>:<id> and ignores database ids', () => {
    const id = fileActionId('p-1', 'dev-server')
    expect(id).toBe('file:p-1:dev-server')
    expect(parseFileActionId(id)).toEqual({ projectId: 'p-1', fileId: 'dev-server' })
    expect(parseFileActionId('7f1c1b4e-0000-4000-8000-000000000000')).toBeNull()
    expect(parseFileActionId('file::dev')).toBeNull()
    expect(parseFileActionId('file:p1:')).toBeNull()
  })
})

describe('ActionFileStore', () => {
  let root: string
  let outside: string
  const store = new ActionFileStore()
  const file = (): string => join(root, '.nekode', 'actions.json')

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'nekode-action-file-'))
    outside = mkdtempSync(join(tmpdir(), 'nekode-action-outside-'))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  it('reports absent without .nekode, without the file and without the project folder', async () => {
    expect(await store.read(root, CHANNEL)).toEqual({ state: 'absent' })
    mkdirSync(join(root, '.nekode'))
    expect(await store.read(root, CHANNEL)).toEqual({ state: 'absent' })
    expect(await store.read(join(root, 'missing'), CHANNEL)).toEqual({ state: 'absent' })
  })

  it('reads a valid document', async () => {
    mkdirSync(join(root, '.nekode'))
    writeFileSync(file(), SPEC_EXAMPLE, 'utf8')
    const read = await store.read(root, CHANNEL)
    expect(read.state === 'ok' && read.document.actions.map((action) => action.id)).toEqual([
      'dev-server',
    ])
  })

  it('rejects an invalid document and leaves the file byte-identical', async () => {
    mkdirSync(join(root, '.nekode'))
    const text = documentWith([{ ...minimal, cwd: '../x' }])
    writeFileSync(file(), text, 'utf8')
    const error = await rejection(store.read(root, CHANNEL))
    expect(error.code).toBe('validation_error')
    expect(error.message).toContain(INVALID_PREFIX)
    expect(readFileSync(file(), 'utf8')).toBe(text)
  })

  it('reports an unreadable file as unknown with the fixed message', async () => {
    mkdirSync(file(), { recursive: true })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = await rejection(store.read(root, CHANNEL))
    expect(error).toMatchObject({
      code: 'unknown',
      message: 'Could not read .nekode/actions.json.',
    })
    expect(warn).toHaveBeenCalled()
  })

  it('bounds a read that never settles', async () => {
    vi.spyOn(nodeFs, 'realpath').mockReturnValue(new Promise(() => undefined))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = await rejection(new ActionFileStore({ readTimeoutMs: 20 }).read(root, CHANNEL))
    expect(error).toMatchObject({
      code: 'unknown',
      message: 'Could not read .nekode/actions.json.',
    })
  })

  it('rejects a .nekode folder that resolves outside the project', async () => {
    writeFileSync(join(outside, 'actions.json'), SPEC_EXAMPLE, 'utf8')
    symlinkSync(outside, join(root, '.nekode'), 'junction')
    expect(await rejection(store.read(root, CHANNEL))).toMatchObject({
      code: 'validation_error',
      message: 'The action file must stay inside the project folder.',
    })
  })

  it('rejects an actions.json that resolves outside the project', async (context) => {
    mkdirSync(join(root, '.nekode'))
    writeFileSync(join(outside, 'actions.json'), SPEC_EXAMPLE, 'utf8')
    try {
      symlinkSync(join(outside, 'actions.json'), file(), 'file')
    } catch (error) {
      // Windows without Developer Mode cannot create a file symlink.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') context.skip()
      throw error
    }
    expect(await rejection(store.read(root, CHANNEL))).toMatchObject({
      code: 'validation_error',
      message: 'The action file must stay inside the project folder.',
    })
  })

  it('resolves a relative cwd inside the root and rejects one that links outside', async () => {
    mkdirSync(join(root, 'web'))
    expect(await store.resolveCwd(root, 'web', CHANNEL)).toBe(`${root.replace(/\\/g, '/')}/web`)
    expect(await store.resolveCwd(root, null, CHANNEL)).toBe(root)
    // A missing folder is left for the run to report.
    expect(await store.resolveCwd(root, 'missing', CHANNEL)).toBe(
      `${root.replace(/\\/g, '/')}/missing`,
    )
    symlinkSync(outside, join(root, 'out'), 'junction')
    expect(await rejection(store.resolveCwd(root, 'out', CHANNEL))).toMatchObject({
      code: 'validation_error',
      message: 'The working directory of a file action must stay inside the project folder.',
    })
  })

  it('replaces the document through a temp file and keeps the old bytes when the rename fails', async () => {
    mkdirSync(join(root, '.nekode'))
    writeFileSync(file(), SPEC_EXAMPLE, 'utf8')
    await store.replace(root, documentWith([]), CHANNEL)
    expect(readFileSync(file(), 'utf8')).toBe(documentWith([]))
    expect(readdirSync(join(root, '.nekode'))).toEqual(['actions.json'])

    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(nodeFs, 'rename').mockRejectedValueOnce(
      Object.assign(new Error('busy'), { code: 'EBUSY' }),
    )
    expect(await rejection(store.replace(root, SPEC_EXAMPLE, CHANNEL))).toMatchObject({
      code: 'unknown',
      message: 'Could not write .nekode/actions.json.',
    })
    expect(readFileSync(file(), 'utf8')).toBe(documentWith([]))
    expect(readdirSync(join(root, '.nekode'))).toEqual(['actions.json'])
  })

  it('writes and deletes nothing outside when .nekode is swapped for an outside link after the read', async () => {
    mkdirSync(join(root, '.nekode'))
    writeFileSync(file(), SPEC_EXAMPLE, 'utf8')
    expect((await store.readForWrite(root, CHANNEL)).state).toBe('ok')
    rmSync(join(root, '.nekode'), { recursive: true })
    writeFileSync(join(outside, 'actions.json'), SPEC_EXAMPLE, 'utf8')
    symlinkSync(outside, join(root, '.nekode'), 'junction')

    expect(await rejection(store.replace(root, documentWith([]), CHANNEL))).toMatchObject({
      code: 'validation_error',
      message: 'The action file must stay inside the project folder.',
    })
    expect(await rejection(store.discard(root, true, CHANNEL))).toMatchObject({
      code: 'validation_error',
      message: 'The action file must stay inside the project folder.',
    })
    expect(readdirSync(outside)).toEqual(['actions.json'])
    expect(readFileSync(join(outside, 'actions.json'), 'utf8')).toBe(SPEC_EXAMPLE)
  })

  it('creates the file only when absent and undoes its own create', async () => {
    expect(await store.create(root, SPEC_EXAMPLE, CHANNEL)).toEqual({ createdDir: true })
    expect(readFileSync(file(), 'utf8')).toBe(SPEC_EXAMPLE)
    expect(await rejection(store.create(root, documentWith([]), CHANNEL))).toMatchObject({
      code: 'conflict',
      message: 'The action file changed. Reload and try again.',
    })
    expect(readFileSync(file(), 'utf8')).toBe(SPEC_EXAMPLE)
    await store.discard(root, true, CHANNEL)
    expect(readdirSync(root)).toEqual([])
  })

  it('creates nothing through a .nekode folder that resolves outside the project', async () => {
    symlinkSync(outside, join(root, '.nekode'), 'junction')
    expect(await rejection(store.create(root, SPEC_EXAMPLE, CHANNEL))).toMatchObject({
      code: 'validation_error',
      message: 'The action file must stay inside the project folder.',
    })
    expect(readdirSync(outside)).toEqual([])
  })

  it('returns an absolute cwd outside the root as written, without containment', async () => {
    const absolute = outside.replace(/\\/g, '/')
    expect(await store.resolveCwd(root, absolute, CHANNEL)).toBe(absolute)
  })
})
