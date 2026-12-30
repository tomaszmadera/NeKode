import { describe, expect, it } from 'vitest'
import { EXCLUDED_DIRECTORY_NAMES } from './files-service'
import {
  type ClassifyDeps,
  classifyTerminalFileUrl,
  classifyTerminalLine,
  type PathProbeResult,
  spellingsFor,
} from './terminal-file-classify'

function canonical(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/^([a-zA-Z]):/, (_, letter: string) => `${letter.toUpperCase()}:`)
}

function deps(
  projectPath: string,
  files: Record<string, 'file' | 'directory'>,
  options?: { projectId?: string | null; projectCanonical?: string | null },
): ClassifyDeps & { probed: string[] } {
  const probed: string[] = []
  const nodes = new Map(Object.entries(files).map(([path, kind]) => [canonical(path), kind]))
  return {
    projectPath,
    projectId: options?.projectId === undefined ? 'p1' : options.projectId,
    projectCanonical:
      options?.projectCanonical === undefined ? canonical(projectPath) : options.projectCanonical,
    excludedDirectoryNames: EXCLUDED_DIRECTORY_NAMES,
    probed,
    async listFileNames(directory) {
      const parent = canonical(directory)
      return [...nodes].flatMap(([path, kind]) => {
        const name = path.slice(parent.length)
        return path.startsWith(parent) && name && !name.includes('/') && kind !== 'directory'
          ? [name]
          : []
      })
    },
    async probe(absolutePath): Promise<PathProbeResult> {
      const key = canonical(absolutePath)
      probed.push(key)
      const kind = nodes.get(key)
      if (kind === undefined) return { kind: 'missing' }
      return { kind, canonical: key }
    },
  }
}

describe('spellingsFor', () => {
  it('maps a drive path and /mnt/<letter>/ to one Windows path', () => {
    expect(spellingsFor('E:\\repo\\a.md', 'E:/repo')).toEqual(['E:/repo/a.md'])
    expect(spellingsFor('E:/repo/a.md', 'E:/repo')).toEqual(['E:/repo/a.md'])
    expect(spellingsFor('/mnt/e/repo/a.md', 'E:/repo')).toEqual(['E:/repo/a.md'])
  })

  it('resolves a Linux path and both UNC forms only in that WSL distribution', () => {
    const project = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'
    expect(spellingsFor('/home/me/app/a.md', project)).toEqual([
      '//wsl.localhost/Ubuntu/home/me/app/a.md',
    ])
    expect(spellingsFor('\\\\wsl$\\Ubuntu\\home\\me\\app\\a.md', project)).toEqual([
      '//wsl.localhost/Ubuntu/home/me/app/a.md',
    ])
    expect(spellingsFor('//wsl.localhost/ubuntu/home/me/app/a.md', project)).toEqual([
      '//wsl.localhost/Ubuntu/home/me/app/a.md',
    ])
    expect(spellingsFor('\\\\wsl$\\Debian\\home\\a.md', project)).toEqual([])
  })

  it('does not probe a bare Linux path or a UNC path for a local Windows project', () => {
    expect(spellingsFor('/home/me/a.md', 'E:/repo')).toEqual([])
    expect(spellingsFor('\\\\wsl$\\Ubuntu\\home\\a.md', 'E:/repo')).toEqual([])
  })

  it('probes a Linux absolute path for a local Linux project', () => {
    expect(spellingsFor('/home/me/app/a.md', '/home/me/app')).toEqual(['/home/me/app/a.md'])
  })
})

describe('classifyTerminalLine', () => {
  it('classifies the AC1 shapes, including a suffix that is part of the name and :0', async () => {
    const project = 'E:/repo'
    const input = deps(project, {
      'E:/repo/a.md': 'file',
      'E:/repo/My file.md': 'file',
    })
    const line = [
      'E:\\repo\\a.md',
      'E:/repo/a.md',
      '/mnt/e/repo/a.md',
      '"E:\\repo\\My file.md"',
      'E:\\repo\\a.md:4:2',
      'E:\\repo\\a.md:12',
      'E:\\repo\\a.md:0',
      'file:///E:/repo/My%20file.md',
    ].join(' ')
    const result = await classifyTerminalLine(line, input)
    const summarized = result.links.map((link) => ({
      text: link.text,
      relativePath: link.relativePath,
      position: link.position,
    }))
    expect(summarized).toEqual([
      { text: 'E:\\repo\\a.md', relativePath: 'a.md', position: null },
      { text: 'E:/repo/a.md', relativePath: 'a.md', position: null },
      { text: '/mnt/e/repo/a.md', relativePath: 'a.md', position: null },
      { text: 'E:\\repo\\My file.md', relativePath: 'My file.md', position: null },
      { text: 'E:\\repo\\a.md:4:2', relativePath: 'a.md', position: { line: 4, column: 2 } },
      { text: 'E:\\repo\\a.md:12', relativePath: 'a.md', position: { line: 12, column: 1 } },
      { text: 'E:\\repo\\a.md', relativePath: 'a.md', position: null },
      { text: 'file:///E:/repo/My%20file.md', relativePath: 'My file.md', position: null },
    ])
    expect(line.slice(result.links[3].start, result.links[3].end)).toBe('E:\\repo\\My file.md')
  })

  it('prefers a regular file whose name literally ends with a position suffix', async () => {
    const input = deps('/repo', { '/repo/a.md': 'file', '/repo/a.md:12': 'file' })
    const result = await classifyTerminalLine('/repo/a.md:12', input)
    expect(result.links).toMatchObject([{ canonicalPath: '/repo/a.md:12', position: null }])
  })

  it('uses the OSC label position only when the file URL has no position', async () => {
    const input = deps('E:/repo', { 'E:/repo/a.md': 'file' })
    await expect(
      classifyTerminalFileUrl('file:///E:/repo/a.md', 'Read this:4:2', input),
    ).resolves.toMatchObject({
      links: [{ relativePath: 'a.md', position: { line: 4, column: 2 } }],
    })
    await expect(
      classifyTerminalFileUrl('file:///E:/repo/a.md:7', 'Read this:4:2', input),
    ).resolves.toMatchObject({
      links: [{ relativePath: 'a.md', position: { line: 7, column: 1 } }],
    })
    await expect(
      classifyTerminalFileUrl('file:///E:/repo/a%ZZ.md', 'Read this', input),
    ).resolves.toMatchObject({ links: [] })
  })

  it('gives E:\\ and /mnt/e/ the same project-relative path (AC5)', async () => {
    const input = deps('E:/repo', { 'E:/repo/a.md': 'file' })
    const windows = await classifyTerminalLine('E:\\repo\\a.md', input)
    const mounted = await classifyTerminalLine('/mnt/e/repo/a.md', input)
    expect(windows.links[0]?.relativePath).toBe('a.md')
    expect(mounted.links[0]?.relativePath).toBe('a.md')
    expect(windows.links[0]?.canonicalPath).toBe(mounted.links[0]?.canonicalPath)
  })

  it('links a WSL file only in that distribution (AC6)', async () => {
    const project = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'
    const input = deps(project, { '//wsl.localhost/Ubuntu/home/me/app/a.md': 'file' })
    const linux = await classifyTerminalLine('/home/me/app/a.md', input)
    const unc = await classifyTerminalLine('\\\\wsl$\\Ubuntu\\home\\me\\app\\a.md', input)
    const other = await classifyTerminalLine('\\\\wsl$\\Debian\\home\\a.md', input)
    expect(linux.links[0]?.relativePath).toBe('a.md')
    expect(unc.links[0]?.relativePath).toBe('a.md')
    expect(other.links).toEqual([])
    expect(input.probed).not.toContain(canonical('\\\\wsl$\\Debian\\home\\a.md'))
  })

  it('keeps a complete file URL whose percent-encoded form exceeds 1024 characters', async () => {
    const segment = 'prefix with spaces '.repeat(11).trimEnd()
    const parts = Array.from({ length: 5 }, () => segment)
    const relativePath = `${parts.join('/')}/a.md`
    const path = `/repo/${relativePath}`
    const url = `file:///repo/${parts.map(encodeURIComponent).join('/')}/a.md:7`
    expect(url.length).toBeGreaterThan(1024)
    const input = deps('/repo', { [path]: 'file' })
    const result = await classifyTerminalLine(url, input)
    expect(result.links).toMatchObject([
      { text: url, relativePath, position: { line: 7, column: 1 } },
    ])
    expect(input.probed.length).toBeLessThanOrEqual(2)
  })

  it('bounds filesystem probes for a long missing path', async () => {
    const input = deps('/repo', {})
    const result = await classifyTerminalLine(`/repo/${'missing'.repeat(600)}`, input)
    expect(result.links).toEqual([])
    expect(input.probed.length).toBeGreaterThan(0)
    expect(input.probed.length).toBeLessThanOrEqual(128)
  })

  it('finds a file with a source position before a long diagnostic', async () => {
    const path = '/repo/report final.md'
    const link = `${path}:7:2`
    const input = deps('/repo', { [path]: 'file' })
    const result = await classifyTerminalLine(`${link} ${'x'.repeat(160)}`, input)
    expect(result.links).toMatchObject([{ text: link, position: { line: 7, column: 2 } }])
    expect(input.probed.length).toBeLessThanOrEqual(128)
  })

  it('finds the longest existing name without requiring a diagnostic delimiter', async () => {
    const path = `/repo/${'a'.repeat(32)}`
    const longest = `${path}xx`
    const input = deps('/repo', { [path]: 'file', [longest]: 'file' })
    const result = await classifyTerminalLine(`${path}${'x'.repeat(300)}`, input)
    expect(result.links).toMatchObject([{ text: longest }])
    expect(input.probed.length).toBeLessThan(5)
  })

  it('finds a percent-encoded filename before long trailing URL text', async () => {
    const url = 'file:///repo/r%C3%A9sum%C3%A9.md'
    const input = deps('/repo', { '/repo/résumé.md': 'file' })
    const result = await classifyTerminalLine(`${url}${'x'.repeat(300)}`, input)
    expect(result.links).toMatchObject([{ text: url, relativePath: 'résumé.md' }])
    expect(input.probed.length).toBeLessThan(5)
  })

  it.each(['%', '%FF', '%00'])(
    'finds a valid file URL prefix before a distant %s',
    async (malformedSuffix) => {
      const url = 'file:///repo/a.md'
      const input = deps('/repo', { '/repo/a.md': 'file' })
      const result = await classifyTerminalLine(
        `${url} ${'x'.repeat(300)}${malformedSuffix}`,
        input,
      )
      expect(result.links).toMatchObject([{ text: `${url} `, relativePath: 'a.md' }])
      expect(input.probed.length).toBeLessThan(5)
    },
  )

  it.each(['file:///repo/a.md', 'file:///repo/%FF/../a.md'])(
    'keeps %s before a run of invalid bytes longer than the line budget',
    async (url) => {
      const input = deps('/repo', { '/repo/a.md': 'file' })
      const result = await classifyTerminalLine(url + '%FF'.repeat(1025), input)
      expect(result.links).toMatchObject([{ text: url, relativePath: 'a.md' }])
    },
  )

  it('leaves room for later candidates after a long malformed URL', async () => {
    const url = 'file:///repo/a.md'
    const input = deps('/repo', { '/repo/a.md': 'file' })
    const line = `file:///repo/missing%FF${'x'.repeat(1100)} '${url}'`
    const result = await classifyTerminalLine(line, input)
    expect(result.links).toMatchObject([{ text: url, start: line.indexOf(url) }])
  })

  it.each(['', 'x'.repeat(300)])(
    'keeps a valid URL prefix after normalization removes an earlier undecodable path segment',
    async (diagnostic) => {
      const url = 'file:///repo/%FF/../a.md'
      const input = deps('/repo', { '/repo/a.md': 'file' })
      const result = await classifyTerminalLine(`${url}${diagnostic}%FF`, input)
      expect(result.links).toMatchObject([{ text: url, relativePath: 'a.md' }])
    },
  )

  it('treats OSC ranges as hard boundaries even inside quotes', async () => {
    const input = deps('/repo', {
      '/repo/a': 'file',
      '/repo/a"b': 'file',
      '/repo/osc': 'file',
    })
    const result = await classifyTerminalLine("'/repo/aXb'", input, [
      { start: 8, end: 9, url: 'file:///repo/osc' },
    ])
    expect(result.links).toMatchObject([
      { text: '/repo/a', start: 1, end: 8 },
      { text: 'X', start: 8, end: 9 },
    ])
    expect(input.probed).not.toContain('/repo/a"b')
  })

  it('shares one filesystem budget across plain segments and OSC file URLs', async () => {
    const input = deps('/repo', {})
    const segments = Array.from({ length: 200 }, (_, index) => `/repo/plain-${index}X`)
    let start = 0
    const ranges = segments.map((segment, index) => {
      start += segment.length
      return { start: start - 1, end: start, url: `file:///repo/osc-${index}` }
    })
    const result = await classifyTerminalLine(segments.join(''), input, ranges)
    expect(result.links).toEqual([])
    expect(input.probed).toContain('/repo/osc-0')
    expect(input.probed).toContain('/repo/plain-0')
    expect(input.probed.length).toBeLessThanOrEqual(128)
  })

  it('underlines an existing file and leaves a directory and a missing path plain', async () => {
    const input = deps('E:/repo', {
      'E:/repo/a.md': 'file',
      'E:/repo/dir': 'directory',
    })
    const result = await classifyTerminalLine(
      'E:\\repo\\a.md E:\\repo\\dir E:\\repo\\missing.md',
      input,
    )
    expect(result.links.map((link) => link.text)).toEqual(['E:\\repo\\a.md'])
  })

  it('treats a file outside the project, a symlink target and an excluded directory as outside', async () => {
    const input = deps('E:/repo', {
      'E:/repo/a.md': 'file',
      'E:/other/b.md': 'file',
      'E:/repo/node_modules/pkg/c.md': 'file',
    })
    const result = await classifyTerminalLine(
      'E:\\other\\b.md E:\\repo\\node_modules\\pkg\\c.md',
      input,
    )
    expect(result.links.map((link) => link.disposition)).toEqual(['outside', 'outside'])
    expect(result.links.every((link) => link.relativePath === null)).toBe(true)
  })

  it('returns no links for an SSH project and does not probe', async () => {
    const input = deps('ssh://example/home/me/app', { '/home/me/app/a.md': 'file' })
    const result = await classifyTerminalLine('/home/me/app/a.md', input)
    expect(result).toEqual({ projectId: null, links: [] })
    expect(input.probed).toEqual([])
  })

  it('shows no link and records no notice when the probe is denied', async () => {
    const input = deps('E:/repo', {})
    input.probe = async () => ({ kind: 'denied' })
    const result = await classifyTerminalLine('E:\\repo\\secret.md', input)
    expect(result.links).toEqual([])
  })
})
