import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorkRecord from './work-record.cjs'

// Record parsing and scanning of the bundled NeKode work record plugin
// (docs/features/work-record-progress/spec.md). The JSON-RPC process and its
// error mapping are tested through NeKode's plugin host in
// src/main/services/task-progress/bundled-plugins.test.ts.
const require = createRequire(import.meta.url)
const fs = require('node:fs') as typeof import('node:fs')
const workRecord = require('./work-record.cjs') as typeof WorkRecord
const STATE = {
  schemaVersion: 1,
  status: 'active',
  phases: [
    {
      name: 'Implementation',
      steps: [
        { id: '1.1', label: 'Add the parser', done: true },
        { id: '1.2', label: 'Wire the UI', done: false },
      ],
    },
  ],
  currentStepId: '1.2',
  nextAction: 'Add the renderer test',
  updatedAt: '2026-11-16T12:00:00Z',
}
const block = (state: unknown = STATE) =>
  `# Context\n\n\`\`\`nekode-state\n${JSON.stringify(state)}\n\`\`\`\n`
let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nekode-work-record-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})
function record(path: string, text = block()) {
  const file = join(root, path, 'progress.md')
  mkdirSync(join(root, path), { recursive: true })
  writeFileSync(file, text)
  return file
}
const params = () => ({ config: {}, project: { root, environment: 'local' } })

describe('nekode-state block', () => {
  it('maps valid state and ignores unknown fields', () => {
    expect(workRecord.parseRecord(block({ ...STATE, future: true }))).toMatchObject({
      recordState: 'valid',
      state: 'active',
      phases: STATE.phases,
      currentStepId: '1.2',
      currentLabel: 'Wire the UI',
      nextAction: STATE.nextAction,
    })
  })
  it.each([
    ['missing', '# Context only', 'The `nekode-state` block is missing.'],
    ['invalid JSON', '```nekode-state\n{bad\n```', 'invalid JSON'],
    ['multiple', block() + block(), 'exactly one'],
    ['unclosed', '```nekode-state\n{}', 'closing fence'],
    [
      'duplicate ids',
      block({
        ...STATE,
        phases: [{ name: 'A', steps: [STATE.phases[0].steps[0], STATE.phases[0].steps[0]] }],
      }),
      'step `id` 1.1 is used more than once',
    ],
    ['missing current step', block({ ...STATE, currentStepId: 'absent' }), '`currentStepId`'],
    ['blank phase', block({ ...STATE, phases: [{ name: ' ', steps: [] }] }), '`name`'],
    [
      'blank label',
      block({ ...STATE, phases: [{ name: 'A', steps: [{ id: '1', label: ' ', done: false }] }] }),
      '`label`',
    ],
    [
      'wrong done',
      block({ ...STATE, phases: [{ name: 'A', steps: [{ id: '1', label: 'A', done: 1 }] }] }),
      '`done`',
    ],
    ['bad optional field', block({ ...STATE, nextAction: false }), '`nextAction`'],
    ['bad timestamp', block({ ...STATE, updatedAt: 'yesterday' }), '`updatedAt`'],
    ['oversized block', `\`\`\`nekode-state\n${' '.repeat(65537)}\n\`\`\``, '64 KiB'],
    ['oversized record', 'x'.repeat(1048577), '1 MiB'],
  ])('returns an invalid record for %s', (_name, text, error) => {
    expect(workRecord.parseRecord(text)).toMatchObject({
      recordState: 'invalid',
      phases: [],
      errors: [expect.stringContaining(error)],
    })
  })
  it('marks an unknown version unsupported', () => {
    expect(workRecord.parseRecord(block({ ...STATE, schemaVersion: 2 }))).toMatchObject({
      recordState: 'unsupported',
      errors: [expect.stringContaining('`schemaVersion`')],
    })
  })
  it('accepts empty phases and bounds only the projected current label', () => {
    expect(
      workRecord.parseRecord(block({ schemaVersion: 1, status: 'active', phases: [] })),
    ).toMatchObject({ recordState: 'valid', phases: [] })
    const label = 'x'.repeat(80)
    expect(
      workRecord.parseRecord(
        block({ ...STATE, phases: [{ name: 'A', steps: [{ id: '1.2', label, done: false }] }] }),
      ),
    ).toMatchObject({ currentLabel: 'x'.repeat(40), phases: [{ name: 'A', steps: [{ label }] }] })
  })
  it('does not read a nested example inside another fenced block as state', () => {
    expect(workRecord.parseRecord(`\`\`\`\`markdown\n${block()}\`\`\`\`\n`)).toMatchObject({
      recordState: 'invalid',
      errors: ['The `nekode-state` block is missing.'],
    })
  })
})

describe('work record scan', () => {
  it('excludes a symbolic link named progress.md', () => {
    const file = record('work/T-1')
    const original = fs.lstatSync
    vi.spyOn(fs, 'lstatSync').mockImplementation(((path: Parameters<typeof fs.lstatSync>[0]) => {
      if (path === file) return { isSymbolicLink: () => true }
      return original(path)
    }) as typeof fs.lstatSync)
    expect(workRecord.handle('snapshot', params())).toMatchObject({ tasks: [] })
  })
  it('rejects an unreadable directory as config instead of empty success', () => {
    mkdirSync(join(root, 'work'))
    vi.spyOn(fs, 'readdirSync').mockImplementation(() => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' })
    })
    expect(() => workRecord.handle('snapshot', params())).toThrow(
      expect.objectContaining({ code: 'config' }),
    )
  })
  it('rejects a non-local project as config', () => {
    expect(() =>
      workRecord.handle('snapshot', { config: {}, project: { root, environment: 'wsl' } }),
    ).toThrow(expect.objectContaining({ code: 'config' }))
  })
})
