import { parseSshTarget, type SshTarget } from '@shared/ssh-target'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SSH_TILE_TEMPLATE,
  invalidStoredSshTileTemplate,
  renderSshTileTemplate,
  resolveSshTileTemplate,
  SSH_TILE_PLACEHOLDERS,
  type SshTileSegment,
  usesReportedCwd,
  validateSshTileTemplate,
} from './ssh-tile-template'

function target(location: string): SshTarget {
  const parsed = parseSshTarget(location)
  if (parsed === null) throw new Error(`unparsable ${location}`)
  return parsed
}

const tomek = target('ssh://tomek@laptop/home/tomek')

function renderLine(template: string, location: SshTarget, reportedCwd?: string): SshTileSegment[] {
  return renderSshTileTemplate(template, location, {
    project: 'permission',
    app: 'Claude',
    reportedCwd,
  })
}

describe('validateSshTileTemplate', () => {
  it('accepts the default and every placeholder, trimming the value', () => {
    expect(validateSshTileTemplate(DEFAULT_SSH_TILE_TEMPLATE)).toEqual({
      ok: true,
      value: DEFAULT_SSH_TILE_TEMPLATE,
    })
    const all = SSH_TILE_PLACEHOLDERS.map((p) => `{${p.name}}`).join(' ')
    expect(validateSshTileTemplate(`  ${all}  `)).toEqual({ ok: true, value: all })
  })

  it('rejects an unknown placeholder and names it', () => {
    const result = validateSshTileTemplate('{hostname}')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('Unknown placeholder {hostname}')
  })

  it('rejects placeholders in another case', () => {
    expect(validateSshTileTemplate('{Host}').ok).toBe(false)
  })

  it.each(['{host', 'host}', '{{host}}', '{}'])('rejects an unpaired or empty brace in %s', (t) => {
    expect(validateSshTileTemplate(t).ok).toBe(false)
  })

  it('rejects a newline and more than 200 characters', () => {
    expect(validateSshTileTemplate('{host}\n{path}').ok).toBe(false)
    expect(validateSshTileTemplate('{host}\r').ok).toBe(false)
    expect(validateSshTileTemplate('x'.repeat(200)).ok).toBe(true)
    expect(validateSshTileTemplate('x'.repeat(201)).ok).toBe(false)
  })
})

describe('resolveSshTileTemplate', () => {
  it('uses the default for missing, blank and invalid stored values', () => {
    expect(resolveSshTileTemplate(null)).toBe(DEFAULT_SSH_TILE_TEMPLATE)
    expect(resolveSshTileTemplate('   ')).toBe(DEFAULT_SSH_TILE_TEMPLATE)
    expect(resolveSshTileTemplate('{nope}')).toBe(DEFAULT_SSH_TILE_TEMPLATE)
    expect(resolveSshTileTemplate('{host}')).toBe('{host}')
  })

  it('warns only for an invalid non-blank stored value', () => {
    expect(invalidStoredSshTileTemplate(null)).toBeNull()
    expect(invalidStoredSshTileTemplate('')).toBeNull()
    expect(invalidStoredSshTileTemplate('{host}')).toBeNull()
    expect(invalidStoredSshTileTemplate('{nope}')).toContain('The default is used')
  })
})

describe('renderSshTileTemplate', () => {
  it('renders the default as the badge, the project and the app', () => {
    expect(DEFAULT_SSH_TILE_TEMPLATE).toBe('{badge} {project} | {app}')
    expect(renderLine(DEFAULT_SSH_TILE_TEMPLATE, tomek, '/srv')).toEqual([
      { kind: 'badge' },
      { kind: 'text', text: ' permission | Claude' },
    ])
  })

  it('renders every placeholder value', () => {
    const t = target('ssh://dev@box:2222/srv/app')
    expect(renderLine('{user}|{host}|{port}|{destination}|{folder}|{path}', t)).toEqual([
      { kind: 'text', text: 'dev|box|2222|dev@box|app|/srv/app' },
    ])
  })

  it('shows port 22 and omits the user from destination when absent', () => {
    const t = target('ssh://laptop/home/tomek')
    expect(renderLine('{destination} {port} {user}@{host}', t)).toEqual([
      { kind: 'text', text: 'laptop 22 @laptop' },
    ])
  })

  it('brackets an IPv6 host', () => {
    const t = target('ssh://root@[::1]/srv')
    expect(renderLine('{host} {destination}', t)).toEqual([
      { kind: 'text', text: '[::1] root@[::1]' },
    ])
  })

  it('places badges anywhere, repeated or absent, and trims the outer whitespace', () => {
    expect(renderLine('{badge} {host} {badge}', tomek)).toEqual([
      { kind: 'badge' },
      { kind: 'text', text: ' laptop ' },
      { kind: 'badge' },
    ])
    expect(renderLine('{user}@{host} {path}', tomek)).toEqual([
      { kind: 'text', text: 'tomek@laptop /home/tomek' },
    ])
  })

  // Spec ssh-session-cwd Invariants 7-8 and AC1, AC5.
  it('renders {cwd} and {cwdpath} against the project path', () => {
    const cwd = (location: SshTarget, reported?: string) =>
      renderLine('{cwd}|{cwdpath}', location, reported)
    expect(cwd(tomek)).toEqual([{ kind: 'text', text: 'tomek|/home/tomek' }])
    expect(cwd(tomek, '/home/tomek')).toEqual([{ kind: 'text', text: 'tomek|/home/tomek' }])
    expect(cwd(tomek, '/home/tomek/')).toEqual([{ kind: 'text', text: 'tomek|/home/tomek/' }])
    expect(cwd(tomek, '/home/tomek/Workspace/NeKode')).toEqual([
      { kind: 'text', text: 'tomek/Workspace/NeKode|/home/tomek/Workspace/NeKode' },
    ])
    expect(cwd(tomek, '/home/tomekx')).toEqual([
      { kind: 'text', text: '/home/tomekx|/home/tomekx' },
    ])
    expect(cwd(tomek, '/srv')).toEqual([{ kind: 'text', text: '/srv|/srv' }])
    expect(cwd(tomek, '/')).toEqual([{ kind: 'text', text: '/|/' }])
  })

  it('keeps a saved copy of the previous default as a custom template', () => {
    const saved = resolveSshTileTemplate('{destination}:{cwd} {badge}')
    expect(saved).toBe('{destination}:{cwd} {badge}')
    expect(renderLine(saved, tomek)).toEqual([
      { kind: 'text', text: 'tomek@laptop:tomek ' },
      { kind: 'badge' },
    ])
    expect(renderLine(saved, tomek, '/srv')).toEqual([
      { kind: 'text', text: 'tomek@laptop:/srv ' },
      { kind: 'badge' },
    ])
  })

  it('detects templates that show the reported directory', () => {
    expect(usesReportedCwd('{destination}:{cwd}')).toBe(true)
    expect(usesReportedCwd('{cwdpath}')).toBe(true)
    expect(usesReportedCwd('{destination}:{folder} {badge}')).toBe(false)
  })

  it('returns no segments for a line that renders to whitespace', () => {
    const t = target('ssh://laptop/home/tomek')
    expect(renderLine(' {user} ', t)).toEqual([])
  })
})
