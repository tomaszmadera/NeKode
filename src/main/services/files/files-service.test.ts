import { AppError } from '@shared/ipc-error'
import { describe, expect, it, vi } from 'vitest'
import {
  EXCLUDED_DIRECTORY_NAMES,
  type FilesFsAdapter,
  type FilesFsEntry,
  type FilesProjectLookup,
  type FilesRemoteAdapter,
  type FilesRemoteFile,
  type FilesRemoteListing,
  FilesService,
  mapExtensionToLanguage,
  PREVIEW_MAX_BYTES,
} from './files-service'

// FilesService unit tests (spec Required tests): listing order and laziness,
// exclusion filtering, dotfiles, containment rejection (`..`, absolute paths,
// symlinks leaving the root), text/binary/too-large classification boundaries
// (2 MB exact vs over, NUL-byte and invalid-UTF-8 detection), extension→
// language mapping and unreadable/missing paths. The filesystem is a fake
// in-memory adapter so symlink and size boundaries are deterministic on any
// host (real symlinks need privileges on Windows).

type FakeNode =
  | { type: 'dir' }
  | { type: 'file'; content: Uint8Array; mtimeMs?: number }
  | { type: 'symlink'; target: string }

interface FakeFsOptions {
  nodes: Record<string, FakeNode>
  /** realpath identity by default; override to model linked directories. */
  realpathMap?: Record<string, string>
  readErrorPaths?: string[]
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function createFakeFs(options: FakeFsOptions): FilesFsAdapter & {
  readdirCalls: string[]
  readCalls: string[]
} {
  const nodes = new Map<string, FakeNode>()
  for (const [path, node] of Object.entries(options.nodes)) {
    nodes.set(path, node)
  }
  const realpathMap = new Map<string, string>(Object.entries(options.realpathMap ?? {}))
  const readErrorPaths = new Set(options.readErrorPaths ?? [])
  const readdirCalls: string[] = []
  const readCalls: string[] = []

  function resolveChain(path: string, seen: Set<string> = new Set()): string {
    // Follow symlink chains to the canonical node path (absolute targets only
    // in these fixtures), resolving intermediate components too — like the
    // real realpath(3) — and guarding against cycles.
    if (seen.has(path)) {
      return path
    }
    seen.add(path)
    const node = nodes.get(path)
    if (node !== undefined && node.type === 'symlink') {
      return resolveChain(node.target, seen)
    }
    const separator = path.lastIndexOf('/')
    if (separator === -1) {
      return path
    }
    const parent = path.slice(0, separator)
    if (parent.length === 0) {
      return path
    }
    return `${resolveChain(parent, seen)}/${path.slice(separator + 1)}`
  }

  return {
    readdirCalls,
    readCalls,
    async readdir(dirPath) {
      readdirCalls.push(dirPath)
      const node = nodes.get(dirPath)
      if (node === undefined || node.type !== 'dir') {
        throw Object.assign(new Error(`ENOENT: ${dirPath}`), { code: 'ENOENT' })
      }
      const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`
      const entries: Array<{ name: string; kind: 'file' | 'directory' | 'symlink' }> = []
      for (const [path, child] of nodes) {
        if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/')) {
          continue
        }
        entries.push({
          name: path.slice(prefix.length),
          kind: child.type === 'dir' ? 'directory' : child.type === 'file' ? 'file' : 'symlink',
        })
      }
      return entries
    },
    async stat(path) {
      const resolved = resolveChain(path)
      const node = nodes.get(resolved)
      if (node === undefined) {
        return null
      }
      if (node.type === 'dir') {
        return { size: 0, mtimeMs: 0, isFile: false, isDirectory: true }
      }
      if (node.type === 'file') {
        return {
          size: node.content.byteLength,
          mtimeMs: node.mtimeMs ?? 0,
          isFile: true,
          isDirectory: false,
        }
      }
      return null
    },
    async realpath(path) {
      const mapped = realpathMap.get(path) ?? path
      const resolved = resolveChain(mapped)
      return nodes.has(resolved) ? resolved : null
    },
    async readFile(path) {
      readCalls.push(path)
      if (readErrorPaths.has(path)) {
        throw new Error(`EACCES: ${path}`)
      }
      const resolved = resolveChain(path)
      const node = nodes.get(resolved)
      if (node === undefined || node.type !== 'file') {
        throw new Error(`ENOENT: ${path}`)
      }
      return node.content
    },
  }
}

const ROOT = 'D:/proj'
const projects: FilesProjectLookup = {
  get: (projectId) => (projectId === 'p1' ? { path: ROOT } : null),
}

function createService(
  fs: FilesFsAdapter,
  openExternal?: (path: string) => Promise<string>,
  projectLookup: FilesProjectLookup = projects,
  shell?: {
    openHtmlInBrowser?: (path: string) => Promise<void>
    showInFolder?: (path: string) => void
    trashItem?: (path: string) => Promise<void>
    platform?: NodeJS.Platform
  },
) {
  return new FilesService({
    projects: projectLookup,
    fs,
    openHtmlInBrowser: shell?.openHtmlInBrowser ?? (async () => undefined),
    openExternal: openExternal ?? (async () => ''),
    showInFolder: shell?.showInFolder ?? (() => undefined),
    trashItem: shell?.trashItem ?? (async () => undefined),
    platform: shell?.platform,
  })
}

async function captureError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    return error as AppError
  }
  throw new Error('expected the call to reject')
}

describe('files:list — ordering, exclusions and laziness', () => {
  it('preserves WSL UNC paths for nested browsing, preview and opening while rejecting symlink escapes', async () => {
    const root = '//wsl.localhost/Ubuntu/home/user/My Project'
    const outside = '//wsl.localhost/Ubuntu/home/outside.txt'
    const fs = createFakeFs({
      nodes: {
        [root]: { type: 'dir' },
        [`${root}/nested`]: { type: 'dir' },
        [`${root}/nested/file.txt`]: { type: 'file', content: encode('WSL fixture') },
        [outside]: { type: 'file', content: encode('outside') },
        [`${root}/escape`]: { type: 'symlink', target: outside },
      },
    })
    const open = vi.fn(async (_path: string) => '')
    const service = createService(fs, open, { get: () => ({ path: root.replace(/\//g, '\\') }) })
    expect((await service.list('wsl', 'nested')).map((entry) => entry.relativePath)).toEqual([
      'nested/file.txt',
    ])
    expect(await service.read('wsl', 'nested/file.txt')).toMatchObject({
      kind: 'text',
      content: 'WSL fixture',
    })
    await service.openExternal('wsl', 'nested/file.txt')
    await service.openRoot('wsl')
    expect(open.mock.calls.map(([path]) => path)).toEqual([`${root}/nested/file.txt`, root])
    expect((await captureError(() => service.read('wsl', 'escape'))).code).toBe('not_found')
    expect((await captureError(() => service.read('wsl', '../outside.txt'))).code).toBe('not_found')
  })

  it('does not fold case when checking containment in a Linux project', async () => {
    const root = '//wsl.localhost/Ubuntu/home/user/Project'
    const outside = '//wsl.localhost/Ubuntu/home/user/project/outside.txt'
    const fs = createFakeFs({
      nodes: {
        [root]: { type: 'dir' },
        [outside]: { type: 'file', content: encode('outside') },
        [`${root}/link`]: { type: 'symlink', target: outside },
      },
    })
    const service = createService(fs, undefined, { get: () => ({ path: root }) })
    expect((await captureError(() => service.read('wsl', 'link'))).code).toBe('not_found')
  })
  it('lists directories first, then files, case-insensitive alphabetical', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/zeta`]: { type: 'dir' },
        [`${ROOT}/Alpha`]: { type: 'dir' },
        [`${ROOT}/beta`]: { type: 'dir' },
        [`${ROOT}/zoo.txt`]: { type: 'file', content: encode('z') },
        [`${ROOT}/Apple.ts`]: { type: 'file', content: encode('a') },
        [`${ROOT}/banana.ts`]: { type: 'file', content: encode('b') },
      },
    })
    const entries = await createService(fs).list('p1', null)
    expect(entries.map((entry) => entry.name)).toEqual([
      'Alpha',
      'beta',
      'zeta',
      'Apple.ts',
      'banana.ts',
      'zoo.txt',
    ])
    expect(entries.every((entry) => entry.relativePath === entry.name)).toBe(true)
  })

  it('filters the default directory exclusions at any depth but keeps same-named files', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/.git`]: { type: 'dir' },
        [`${ROOT}/node_modules`]: { type: 'dir' },
        [`${ROOT}/vendor`]: { type: 'dir' },
        [`${ROOT}/.idea`]: { type: 'dir' },
        [`${ROOT}/.vscode`]: { type: 'dir' },
        [`${ROOT}/dist`]: { type: 'dir' },
        [`${ROOT}/build`]: { type: 'dir' },
        [`${ROOT}/coverage`]: { type: 'dir' },
        [`${ROOT}/dist.txt`]: { type: 'file', content: encode('d') },
        [`${ROOT}/src`]: { type: 'dir' },
        [`${ROOT}/src/node_modules`]: { type: 'dir' },
        [`${ROOT}/src/keep`]: { type: 'dir' },
        // Case-variant spellings filter the same way (Windows is
        // case-insensitive, review R2-1).
        [`${ROOT}/NODE_MODULES`]: { type: 'dir' },
      },
    })
    const service = createService(fs)
    const rootEntries = await service.list('p1', null)
    expect(rootEntries.map((entry) => entry.name)).toEqual(['src', 'dist.txt'])
    // Nested exclusions are filtered the same way (directory names at any depth).
    const srcEntries = await service.list('p1', 'src')
    expect(srcEntries.map((entry) => entry.name)).toEqual(['keep'])
    expect([...EXCLUDED_DIRECTORY_NAMES].sort()).toEqual(
      ['.git', '.idea', '.vscode', 'build', 'coverage', 'dist', 'node_modules', 'vendor'].sort(),
    )
  })

  it('shows dotfiles (only the exclusion list filters)', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/.env`]: { type: 'file', content: encode('SECRET=1') },
        [`${ROOT}/.gitignore`]: { type: 'file', content: encode('out') },
        [`${ROOT}/.github`]: { type: 'dir' },
      },
    })
    const entries = await createService(fs).list('p1', null)
    expect(entries.map((entry) => entry.name)).toEqual(['.github', '.env', '.gitignore'])
  })

  it('reads exactly one directory level per call (lazy, one readdir each)', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/src`]: { type: 'dir' },
        [`${ROOT}/src/deep`]: { type: 'dir' },
        [`${ROOT}/src/deep/file.ts`]: { type: 'file', content: encode('x') },
        [`${ROOT}/README.md`]: { type: 'file', content: encode('# hi') },
      },
    })
    const service = createService(fs)
    await service.list('p1', null)
    expect(fs.readdirCalls).toEqual([ROOT])
    await service.list('p1', 'src')
    expect(fs.readdirCalls).toEqual([ROOT, `${ROOT}/src`])
    // Nothing outside the requested level is touched.
    expect(fs.readCalls).toEqual([])
  })

  it('lists an empty directory as no entries and resolves nested relative paths', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/empty`]: { type: 'dir' },
        [`${ROOT}/app`]: { type: 'dir' },
        [`${ROOT}/app/Services`]: { type: 'dir' },
        [`${ROOT}/app/Services/Billing.php`]: { type: 'file', content: encode('<?php') },
      },
    })
    const service = createService(fs)
    expect(await service.list('p1', 'empty')).toEqual([])
    const nested = await service.list('p1', 'app/Services')
    expect(nested).toEqual([
      { name: 'Billing.php', relativePath: 'app/Services/Billing.php', kind: 'file' },
    ])
  })

  it('passes Unicode and space names through unchanged', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/Zażółć gęślą`]: { type: 'dir' },
        [`${ROOT}/my notes 2026.md`]: { type: 'file', content: encode('notatki') },
      },
    })
    const entries = await createService(fs).list('p1', null)
    expect(entries.map((entry) => entry.name)).toEqual(['Zażółć gęślą', 'my notes 2026.md'])
    expect(entries[1].relativePath).toBe('my notes 2026.md')
  })
})

describe('files — path containment', () => {
  const outsideNodes = {
    [ROOT]: { type: 'dir' },
    [`${ROOT}/file.txt`]: { type: 'file', content: encode('inside') },
    [`${ROOT}/link-out`]: { type: 'symlink', target: 'D:/outside/secret.txt' },
    [`${ROOT}/dir-link-out`]: { type: 'symlink', target: 'D:/outside' },
    'D:/outside': { type: 'dir' },
    'D:/outside/secret.txt': { type: 'file', content: encode('top secret') },
    'D:/outside/leak.txt': { type: 'file', content: encode('leak') },
  } satisfies Record<string, FakeNode>

  it('rejects ".." traversal with the same error as a missing path', async () => {
    const fs = createFakeFs({ nodes: { ...outsideNodes } })
    const service = createService(fs)
    const traversal = await captureError(() => service.list('p1', '../outside'))
    const missing = await captureError(() => service.list('p1', 'no-such-dir'))
    expect(traversal.code).toBe('not_found')
    expect(traversal.message).toBe(missing.message)

    const readTraversal = await captureError(() => service.read('p1', '../outside/leak.txt'))
    expect(readTraversal.code).toBe('not_found')
    expect(readTraversal.message).toBe(missing.message)
  })

  it('rejects absolute paths with the not-found error and returns no content', async () => {
    const fs = createFakeFs({ nodes: { ...outsideNodes } })
    const service = createService(fs)
    const error = await captureError(() => service.read('p1', 'D:/outside/secret.txt'))
    expect(error.code).toBe('not_found')
    const listError = await captureError(() => service.list('p1', 'D:/outside'))
    expect(listError.code).toBe('not_found')
  })

  it('rejects symlinks leaving the root for both listing and reading', async () => {
    const fs = createFakeFs({ nodes: { ...outsideNodes } })
    const service = createService(fs)
    const readError = await captureError(() => service.read('p1', 'link-out'))
    expect(readError.code).toBe('not_found')
    const listError = await captureError(() => service.list('p1', 'dir-link-out'))
    expect(listError.code).toBe('not_found')
    // A listing of the root still works and never leaks the outside target.
    const entries = await service.list('p1', null)
    expect(entries.map((entry) => entry.name).sort()).toEqual([
      'dir-link-out',
      'file.txt',
      'link-out',
    ])
    // The symlink entry resolves to its target kind (outside content is only
    // reachable through the containment check above).
    expect(entries.find((entry) => entry.name === 'dir-link-out')?.kind).toBe('directory')
    expect(entries.find((entry) => entry.name === 'link-out')?.kind).toBe('file')
  })

  it('allows symlinks staying inside the root', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/real`]: { type: 'dir' },
        [`${ROOT}/real/inner.txt`]: { type: 'file', content: encode('inner') },
        [`${ROOT}/alias`]: { type: 'symlink', target: `${ROOT}/real` },
      },
    })
    const service = createService(fs)
    const entries = await service.list('p1', 'alias')
    expect(entries).toEqual([{ name: 'inner.txt', relativePath: 'alias/inner.txt', kind: 'file' }])
    const preview = await service.read('p1', 'alias/inner.txt')
    expect(preview).toEqual({ kind: 'text', content: 'inner', language: null })
  })
})

describe('files: contained path for other services (Behaviour 26)', () => {
  const service = createService(
    createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/src`]: { type: 'dir' },
        [`${ROOT}/src/app.ts`]: { type: 'file', content: encode('x') },
        [`${ROOT}/alias`]: { type: 'symlink', target: `${ROOT}/src` },
        [`${ROOT}/node_modules`]: { type: 'dir' },
        [`${ROOT}/node_modules/pkg.js`]: { type: 'file', content: encode('x') },
        [`${ROOT}/link-out`]: { type: 'symlink', target: 'D:/outside.txt' },
        'D:/outside.txt': { type: 'file', content: encode('secret') },
      },
    }),
  )

  it('returns the normalized project-relative path', async () => {
    await expect(service.projectRelativePath('p1', 'src/../src/app.ts', 'c')).resolves.toBe(
      'src/app.ts',
    )
  })

  it.each([
    '../outside.txt',
    'D:/outside.txt',
    'link-out',
    'node_modules/pkg.js',
    'missing.ts',
    '.',
    'src',
    'alias',
  ])('rejects %s like files:read', async (path) => {
    const error = await captureError(() => service.projectRelativePath('p1', path, 'c'))
    expect(error.code).toBe('not_found')
    expect(error.message).toBe('File not found.')
  })
})

describe('files:read — classification', () => {
  function fsWithFile(content: Uint8Array) {
    return createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/data.bin`]: { type: 'file', content },
      },
    })
  }

  it('previews a text file exactly at the 2 MB threshold', async () => {
    const content = new Uint8Array(PREVIEW_MAX_BYTES).fill(0x41) // 'A' * 2 MB
    const preview = await createService(fsWithFile(content)).read('p1', 'data.bin')
    expect(preview.kind).toBe('text')
    if (preview.kind === 'text') {
      expect(preview.content.length).toBe(PREVIEW_MAX_BYTES)
      expect(preview.language).toBeNull()
    }
  })

  it('falls back to too-large one byte over the threshold, with the size', async () => {
    const content = new Uint8Array(PREVIEW_MAX_BYTES + 1).fill(0x41)
    const fs = fsWithFile(content)
    const preview = await createService(fs).read('p1', 'data.bin')
    expect(preview).toEqual({ kind: 'too-large', size: PREVIEW_MAX_BYTES + 1 })
    // Too-large never reads the content.
    expect(fs.readCalls).toEqual([])
  })

  it('classifies a NUL byte in the first 8 KB as binary', async () => {
    const content = new Uint8Array(32)
    content[10] = 0x00
    content.fill(0x41, 0, 10)
    content.fill(0x41, 11)
    const preview = await createService(fsWithFile(content)).read('p1', 'data.bin')
    expect(preview).toEqual({ kind: 'binary' })
  })

  it('keeps a NUL byte past the 8 KB sniff window as text (spec Behaviour 10)', async () => {
    const content = new Uint8Array(9000).fill(0x41)
    content[8500] = 0x00
    const preview = await createService(fsWithFile(content)).read('p1', 'data.bin')
    expect(preview.kind).toBe('text')
  })

  it('classifies invalid UTF-8 as binary (fatal decode)', async () => {
    const content = Uint8Array.from([0x41, 0x42, 0xff, 0xfe, 0x43])
    const preview = await createService(fsWithFile(content)).read('p1', 'data.bin')
    expect(preview).toEqual({ kind: 'binary' })
  })

  it('previews an empty file as an empty text document', async () => {
    const preview = await createService(fsWithFile(new Uint8Array(0))).read('p1', 'data.bin')
    expect(preview).toEqual({ kind: 'text', content: '', language: null })
  })

  it('returns the not-found error for a missing file or a directory', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/dir`]: { type: 'dir' },
      },
    })
    const service = createService(fs)
    const missing = await captureError(() => service.read('p1', 'gone.txt'))
    expect(missing.code).toBe('not_found')
    const asFile = await captureError(() => service.read('p1', 'dir'))
    expect(asFile.code).toBe('not_found')
  })

  it('maps unknown projects to the not-found error', async () => {
    const fs = createFakeFs({ nodes: { [ROOT]: { type: 'dir' } } })
    const error = await captureError(() => createService(fs).list('p-missing', null))
    expect(error.code).toBe('not_found')
    expect(error.message).not.toContain(ROOT)
  })
})

describe('files:read: refused by the operating system (Behaviour 31)', () => {
  it.each(['EACCES', 'EPERM'])('names the missing permission on %s', async (code) => {
    const fs = createFakeFs({
      nodes: { [ROOT]: { type: 'dir' }, [`${ROOT}/a.ts`]: { type: 'file', content: encode('x') } },
    })
    fs.readFile = async () => {
      throw Object.assign(new Error(`${code}: D:/proj/a.ts`), { code })
    }
    const error = await captureError(() => createService(fs).read('p1', 'a.ts'))
    expect(error.code).toBe('io')
    expect(error.message).toBe(
      'Permission denied. Check that you can read this file, then try again.',
    )
  })

  // Windows refuses `realpath` of a file without the read right.
  it('names it also when the path cannot be resolved, but never for a link or a path outside', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/a.ts`]: { type: 'file', content: encode('x') },
        [`${ROOT}/link.ts`]: { type: 'symlink', target: 'D:/outside.ts' },
        'D:/outside.ts': { type: 'file', content: encode('secret') },
      },
    })
    const refused = async (path: string) => {
      throw Object.assign(new Error(`EPERM: ${path}`), { code: 'EPERM' })
    }
    const resolve = fs.realpath
    fs.realpath = async (path) => (path.endsWith('.ts') ? refused(path) : resolve(path))
    fs.readFile = refused
    const service = createService(fs)
    expect((await captureError(() => service.read('p1', 'a.ts'))).code).toBe('io')
    for (const path of ['link.ts', '../outside.ts', 'gone.ts']) {
      expect((await captureError(() => service.read('p1', path))).code).toBe('not_found')
    }
  })
})

describe('files — extension → language mapping', () => {
  it('maps known extensions to monaco language ids', () => {
    expect(mapExtensionToLanguage('App.tsx')).toBe('typescript')
    expect(mapExtensionToLanguage('main.ts')).toBe('typescript')
    expect(mapExtensionToLanguage('legacy.js')).toBe('javascript')
    expect(mapExtensionToLanguage('notes.md')).toBe('markdown')
    expect(mapExtensionToLanguage('script.py')).toBe('python')
    expect(mapExtensionToLanguage('lib.rs')).toBe('rust')
    expect(mapExtensionToLanguage('style.css')).toBe('css')
    expect(mapExtensionToLanguage('index.html')).toBe('html')
    expect(mapExtensionToLanguage('schema.sql')).toBe('sql')
  })

  it('is case-insensitive on the extension and handles special names', () => {
    expect(mapExtensionToLanguage('App.TS')).toBe('typescript')
    expect(mapExtensionToLanguage('Dockerfile')).toBe('dockerfile')
  })

  it('falls back to plain text (null) for unknown or missing extensions', () => {
    expect(mapExtensionToLanguage('archive.xyz')).toBeNull()
    expect(mapExtensionToLanguage('Makefile')).toBeNull()
    expect(mapExtensionToLanguage('.env')).toBeNull()
    expect(mapExtensionToLanguage('file.')).toBeNull()
  })

  it('carries the mapped language on the text preview', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/app.ts`]: { type: 'file', content: encode('const x = 1') },
      },
    })
    const preview = await createService(fs).read('p1', 'app.ts')
    expect(preview).toEqual({ kind: 'text', content: 'const x = 1', language: 'typescript' })
  })
})

describe('files:openHtml', () => {
  it('only hands contained regular HTML files to the default browser opener', async () => {
    const openHtmlInBrowser = vi.fn(async () => undefined)
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/page.HTM`]: { type: 'file', content: encode('<p>Hello</p>') },
        [`${ROOT}/folder.html`]: { type: 'dir' },
        [`${ROOT}/notes.txt`]: { type: 'file', content: encode('notes') },
        [`${ROOT}/alias.html`]: { type: 'symlink', target: `${ROOT}/notes.txt` },
        [`${ROOT}/outside.html`]: { type: 'symlink', target: 'D:/outside/page.html' },
        'D:/outside/page.html': { type: 'file', content: encode('<p>Outside</p>') },
      },
    })
    const service = createService(fs, undefined, projects, { openHtmlInBrowser })
    for (const path of ['folder.html', 'notes.txt', 'alias.html', 'outside.html', 'missing.html']) {
      const error = await captureError(() => service.openHtml('p1', path))
      expect(error.code).toBe('not_found')
    }
    await service.openHtml('p1', 'page.HTM')
    expect(openHtmlInBrowser).toHaveBeenCalledExactlyOnceWith(`${ROOT}/page.HTM`)
  })
})

describe('files:openExternal', () => {
  it('opens a contained path via the injected OS opener', async () => {
    const openExternal = vi.fn(async () => '')
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/doc.pdf`]: { type: 'file', content: encode('pdf') },
      },
    })
    await createService(fs, openExternal).openExternal('p1', 'doc.pdf')
    expect(openExternal).toHaveBeenCalledWith(`${ROOT}/doc.pdf`)
  })

  it('reports a failed OS open as a typed error', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/doc.pdf`]: { type: 'file', content: encode('pdf') },
      },
    })
    const error = await captureError(() =>
      createService(fs, async () => 'no application association').openExternal('p1', 'doc.pdf'),
    )
    expect(error.code).toBe('unknown')
  })

  it('never opens a path outside the root', async () => {
    const openExternal = vi.fn(async () => '')
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/link-out`]: { type: 'symlink', target: 'D:/outside/secret.txt' },
        'D:/outside/secret.txt': { type: 'file', content: encode('secret') },
      },
    })
    const error = await captureError(() =>
      createService(fs, openExternal).openExternal('p1', 'link-out'),
    )
    expect(error.code).toBe('not_found')
    expect(openExternal).not.toHaveBeenCalled()
  })
})

describe('terminal file open', () => {
  it('resolves WSL parent components in the registered distro before classifying a file', async () => {
    const root = '//wsl.localhost/Ubuntu/home/me/app'
    const lexicalFile = `${root}/document.txt`
    const resolvedFile = `${root}/linked-parent/document.txt`
    const fs = createFakeFs({
      nodes: {
        [root]: { type: 'dir' },
        [lexicalFile]: { type: 'file', content: encode('unrelated') },
        [resolvedFile]: { type: 'file', content: encode('actual target') },
      },
    })
    const ordinaryRealpath = fs.realpath
    const realpath = vi.fn<FilesFsAdapter['realpath']>(async (path, location) =>
      location === undefined
        ? ordinaryRealpath(path)
        : location.linuxPath === '/home/me/app/link/..'
          ? `${root}/linked-parent`
          : null,
    )
    const service = createService(
      { ...fs, realpath },
      undefined,
      {
        get: () => ({ path: root }),
      },
      { platform: 'win32' },
    )
    await expect(
      service.classifyTerminalLine('p1', '/home/me/app/missing/../document.txt'),
    ).resolves.toMatchObject({ links: [] })
    await expect(
      service.classifyTerminalLine('p1', '/home/me/app/link/../document.txt'),
    ).resolves.toMatchObject({
      links: [{ relativePath: 'linked-parent/document.txt', canonicalPath: resolvedFile }],
    })
    expect(realpath).toHaveBeenCalledWith(`${root}/link/..`, {
      distribution: 'Ubuntu',
      linuxPath: '/home/me/app/link/..',
    })
  })

  it('probes regular files, resolves links and rechecks the outside path before OS open', async () => {
    const outside = 'C:/outside.txt'
    const symlink = `${ROOT}/link-out`
    const inside = `${ROOT}/inside.txt`
    const openExternal = vi.fn(async () => '')
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [inside]: { type: 'file', content: encode('inside') },
        [outside]: { type: 'file', content: encode('outside') },
        [symlink]: { type: 'symlink', target: outside },
      },
    })
    const service = createService(fs, openExternal, projects, { platform: 'win32' })
    await expect(
      service.classifyTerminalLine('p1', `${inside}:7 ${symlink}`),
    ).resolves.toMatchObject({
      projectId: 'p1',
      links: [
        { disposition: 'inside', relativePath: 'inside.txt', position: { line: 7, column: 1 } },
        { disposition: 'outside', canonicalPath: outside },
      ],
    })
    for (const rejected of [inside, ROOT, `${ROOT}/missing.txt`]) {
      await expect(service.openHostPath('p1', rejected)).rejects.toMatchObject({
        code: 'not_found',
      })
    }
    expect(openExternal).not.toHaveBeenCalled()
    await service.openHostPath('p1', symlink)
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(outside)
  })

  it('uses the previewable alias for an in-project file whose canonical name is excluded', async () => {
    const canonical = `${ROOT}/node_modules/document.txt`
    const alias = `${ROOT}/document.txt`
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [canonical]: { type: 'file', content: encode('document') },
        [alias]: { type: 'symlink', target: canonical },
      },
    })
    const service = createService(fs, undefined, projects, { platform: 'win32' })
    await expect(service.classifyTerminalLine('p1', alias)).resolves.toMatchObject({
      links: [{ disposition: 'inside', relativePath: 'document.txt', canonicalPath: canonical }],
    })
    await expect(service.read('p1', 'document.txt')).resolves.toMatchObject({ kind: 'text' })
    await expect(service.openHostPath('p1', alias)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('keeps an existing link when another candidate directory has a symlink loop', async () => {
    const path = `${ROOT}/a.md`
    const loop = `${ROOT}/loop`
    const fs = createFakeFs({
      nodes: { [ROOT]: { type: 'dir' }, [path]: { type: 'file', content: encode('a') } },
    })
    const readdir = vi.fn<FilesFsAdapter['readdir']>(async (folder) => {
      if (folder === loop) throw Object.assign(new Error('symlink loop'), { code: 'ELOOP' })
      return fs.readdir(folder)
    })
    const service = createService({ ...fs, readdir }, undefined, projects, { platform: 'win32' })
    const result = await service.classifyTerminalLine('p1', `${path} ${loop}/child`)
    expect(readdir).toHaveBeenCalledWith(loop)
    expect(result.links).toMatchObject([{ text: path }])
  })
})

describe('files:openRoot', () => {
  it('opens the registered project root via the injected OS opener', async () => {
    const openExternal = vi.fn(async () => '')
    const fs = createFakeFs({ nodes: { [ROOT]: { type: 'dir' } } })
    await createService(fs, openExternal).openRoot('p1')
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith(ROOT)
  })

  it('reports a missing project as not_found without touching the OS', async () => {
    const openExternal = vi.fn(async () => '')
    const fs = createFakeFs({ nodes: { [ROOT]: { type: 'dir' } } })
    const error = await captureError(() => createService(fs, openExternal).openRoot('missing'))
    expect(error.code).toBe('not_found')
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('reports a vanished root directory as not_found without touching the OS', async () => {
    const openExternal = vi.fn(async () => '')
    const fs = createFakeFs({ nodes: {} })
    const error = await captureError(() => createService(fs, openExternal).openRoot('p1'))
    expect(error.code).toBe('not_found')
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('reports a failed OS open as a typed error', async () => {
    const fs = createFakeFs({ nodes: { [ROOT]: { type: 'dir' } } })
    const error = await captureError(() =>
      createService(fs, async () => 'no association').openRoot('p1'),
    )
    expect(error.code).toBe('unknown')
  })
})

describe('files — project root failures', () => {
  it('reports a missing/unreadable project root as the typed error (inline tree error)', async () => {
    const fs = createFakeFs({ nodes: {} })
    const service = createService(fs)
    const listError = await captureError(() => service.list('p1', null))
    expect(listError.code).toBe('not_found')
    const readError = await captureError(() => service.read('p1', 'x.txt'))
    expect(readError.code).toBe('not_found')
  })

  it('reports listing a non-directory and unreadable reads as the typed error', async () => {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/notes.txt`]: { type: 'file', content: encode('x') },
        [`${ROOT}/unreadable.txt`]: { type: 'file', content: encode('y') },
      },
      readErrorPaths: [`${ROOT}/unreadable.txt`],
    })
    const service = createService(fs)
    const notADirectory = await captureError(() => service.list('p1', 'notes.txt'))
    expect(notADirectory.code).toBe('not_found')
    const unreadable = await captureError(() => service.read('p1', 'unreadable.txt'))
    expect(unreadable.code).toBe('not_found')
  })
})

describe('files — drive-root projects and exclusion enforcement', () => {
  it('serves children of a project rooted at a drive root (realpath trailing separator)', async () => {
    // realpath returns 'D:/' (trailing separator) for a drive root; the
    // containment prefix must still admit its children (review F1).
    const driveRoot = 'D:/'
    const driveProjects: FilesProjectLookup = {
      get: (projectId) => (projectId === 'p2' ? { path: driveRoot } : null),
    }
    const fs = createFakeFs({
      nodes: {
        [driveRoot]: { type: 'dir' },
        [`${driveRoot}src`]: { type: 'dir' },
        [`${driveRoot}src/a.ts`]: { type: 'file', content: encode('const a = 1') },
      },
    })
    const service = createService(fs, undefined, driveProjects)
    const entries = await service.list('p2', 'src')
    expect(entries.map((entry) => entry.relativePath)).toEqual(['src/a.ts'])
    const preview = await service.read('p2', 'src/a.ts')
    expect(preview.kind).toBe('text')
    if (preview.kind === 'text') {
      expect(preview.content).toBe('const a = 1')
      expect(preview.language).toBe('typescript')
    }
  })

  it('never descends into excluded directories via direct requests', async () => {
    // Listings filter exclusion names (Behaviour 5); crafted requests must
    // not bypass the filter (review F2).
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/node_modules`]: { type: 'dir' },
        [`${ROOT}/node_modules/pkg.js`]: { type: 'file', content: encode('p') },
        // Case-variant node spellings model the case-insensitive Windows
        // filesystem so the case-folded guard is what rejects them.
        [`${ROOT}/NODE_MODULES`]: { type: 'dir' },
        [`${ROOT}/NODE_MODULES/pkg.js`]: { type: 'file', content: encode('p') },
        [`${ROOT}/Node_Modules`]: { type: 'dir' },
        [`${ROOT}/Node_Modules/pkg.js`]: { type: 'file', content: encode('p') },
        [`${ROOT}/dist`]: { type: 'dir' },
        [`${ROOT}/dist/config.json`]: { type: 'file', content: encode('{}') },
        [`${ROOT}/build`]: { type: 'dir' },
        [`${ROOT}/coverage`]: { type: 'file', content: encode('c') },
      },
    })
    const service = createService(fs)
    expect((await captureError(() => service.list('p1', 'node_modules'))).code).toBe('not_found')
    expect((await captureError(() => service.read('p1', 'node_modules/pkg.js'))).code).toBe(
      'not_found',
    )
    // Windows filesystems are case-insensitive: case-variant spellings must
    // not reach the excluded directory either (review R2-1).
    expect((await captureError(() => service.list('p1', 'NODE_MODULES'))).code).toBe('not_found')
    expect((await captureError(() => service.read('p1', 'Node_Modules/pkg.js'))).code).toBe(
      'not_found',
    )
    expect((await captureError(() => service.read('p1', 'dist/config.json'))).code).toBe(
      'not_found',
    )
    expect((await captureError(() => service.openExternal('p1', 'build'))).code).toBe('not_found')
    // The exclusion list filters directory names only — a same-named file
    // still previews (Behaviour 5).
    const file = await service.read('p1', 'coverage')
    expect(file.kind).toBe('text')
  })

  it('returns canonical relative paths even for crafted inputs that resolve inside the root', async () => {
    // The echoed relativePath must come from the canonical target (review
    // F3), so a follow-up read on it always resolves.
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/src`]: { type: 'dir' },
        [`${ROOT}/src/keep.ts`]: { type: 'file', content: encode('k') },
      },
    })
    const service = createService(fs)
    const entries = await service.list('p1', '../proj/src')
    expect(entries.map((entry) => entry.relativePath)).toEqual(['src/keep.ts'])
  })

  it('rejects NTFS alternate data stream forms as not-found', async () => {
    // ':' addresses a stream inside a file (file.txt:stream) — invisible to
    // the tree, so it resolves like every rejected shape (review F4). The
    // fixture models the stream node so the guard is what rejects it.
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/file.txt`]: { type: 'file', content: encode('f') },
        [`${ROOT}/file.txt:stream`]: { type: 'file', content: encode('stream') },
      },
    })
    const service = createService(fs)
    const error = await captureError(() => service.read('p1', 'file.txt:stream'))
    expect(error.code).toBe('not_found')
  })
})

describe('files:showInFolder and files:trash', () => {
  function shellFixture(): {
    fs: ReturnType<typeof createFakeFs>
    showInFolder: ReturnType<typeof vi.fn>
    trashItem: ReturnType<typeof vi.fn>
    service: FilesService
  } {
    const fs = createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/doc.pdf`]: { type: 'file', content: encode('pdf') },
        [`${ROOT}/src`]: { type: 'dir' },
        [`${ROOT}/src/app.ts`]: { type: 'file', content: encode('app') },
        [`${ROOT}/link`]: { type: 'symlink', target: `${ROOT}/doc.pdf` },
        [`${ROOT}/escape`]: { type: 'symlink', target: 'D:/outside/secret.txt' },
        'D:/outside/secret.txt': { type: 'file', content: encode('secret') },
        [`${ROOT}/node_modules`]: { type: 'dir' },
        [`${ROOT}/coverage`]: { type: 'file', content: encode('c') },
      },
    })
    const showInFolder = vi.fn()
    const trashItem = vi.fn(async () => undefined)
    // These cases pin the Windows shell contract (backslash paths for the COM
    // APIs), so the platform is fixed to win32 regardless of the test host.
    const service = createService(fs, async () => '', projects, {
      showInFolder,
      trashItem,
      platform: 'win32',
    })
    return { fs, showInFolder, trashItem, service }
  }

  it('passes the contained lexical path in Windows form', async () => {
    const { showInFolder, trashItem, service } = shellFixture()
    await service.showInFolder('p1', 'src/app.ts')
    await service.trash('p1', 'src')
    expect(showInFolder).toHaveBeenCalledWith('D:\\proj\\src\\app.ts')
    expect(trashItem).toHaveBeenCalledWith('D:\\proj\\src')
  })

  it('passes a WSL UNC path with backslashes', async () => {
    const root = '//wsl.localhost/Ubuntu/home/user/My Project'
    const fs = createFakeFs({
      nodes: {
        [root]: { type: 'dir' },
        [`${root}/nested/file.txt`]: { type: 'file', content: encode('WSL') },
        [`${root}/nested`]: { type: 'dir' },
      },
    })
    const showInFolder = vi.fn()
    const trashItem = vi.fn(async () => undefined)
    const service = createService(
      fs,
      async () => '',
      { get: () => ({ path: root.replace(/\//g, '\\') }) },
      { showInFolder, trashItem, platform: 'win32' },
    )
    await service.showInFolder('wsl', 'nested/file.txt')
    await service.trash('wsl', 'nested/file.txt')
    const windowsPath = '\\\\wsl.localhost\\Ubuntu\\home\\user\\My Project\\nested\\file.txt'
    expect(showInFolder).toHaveBeenCalledWith(windowsPath)
    expect(trashItem).toHaveBeenCalledWith(windowsPath)
  })

  it('passes the lexical POSIX path unchanged on Linux (no backslash conversion)', async () => {
    const root = '/home/u/proj'
    const fs = createFakeFs({
      nodes: {
        [root]: { type: 'dir' },
        [`${root}/src`]: { type: 'dir' },
        [`${root}/src/app.ts`]: { type: 'file', content: encode('app') },
      },
    })
    const showInFolder = vi.fn()
    const trashItem = vi.fn(async () => undefined)
    const service = createService(
      fs,
      async () => '',
      { get: () => ({ path: root }) },
      { showInFolder, trashItem, platform: 'linux' },
    )
    await service.showInFolder('p1', 'src/app.ts')
    await service.trash('p1', 'src')
    expect(showInFolder).toHaveBeenCalledWith('/home/u/proj/src/app.ts')
    expect(trashItem).toHaveBeenCalledWith('/home/u/proj/src')
  })

  it('passes a symlink link path and rejects a link that leaves the root', async () => {
    const { showInFolder, trashItem, service } = shellFixture()
    await service.trash('p1', 'link')
    expect(trashItem).toHaveBeenCalledWith('D:\\proj\\link')
    const error = await captureError(() => service.trash('p1', 'escape'))
    expect(error.code).toBe('not_found')
    expect(trashItem).toHaveBeenCalledTimes(1)
    expect(showInFolder).not.toHaveBeenCalled()
  })

  it('does not call the shell for a rejected path', async () => {
    const { showInFolder, trashItem, service } = shellFixture()
    for (const path of ['../outside', 'D:/outside/secret.txt', 'file.txt:stream', 'node_modules']) {
      expect((await captureError(() => service.trash('p1', path))).code).toBe('not_found')
      expect((await captureError(() => service.showInFolder('p1', path))).code).toBe('not_found')
    }
    expect((await captureError(() => service.trash('missing', 'doc.pdf'))).code).toBe('not_found')
    expect(showInFolder).not.toHaveBeenCalled()
    expect(trashItem).not.toHaveBeenCalled()
  })

  it('trashes a same-named file and surfaces a rejected trash without a second removal', async () => {
    const { trashItem, service } = shellFixture()
    await service.trash('p1', 'coverage')
    expect(trashItem).toHaveBeenCalledWith('D:\\proj\\coverage')
    trashItem.mockRejectedValueOnce(new Error('recycle bin unavailable'))
    const error = await captureError(() => service.trash('p1', 'doc.pdf'))
    expect(error.code).toBe('unknown')
    expect(error.message).toBe('Failed to move the item to the Recycle Bin.')
    expect(trashItem).toHaveBeenCalledTimes(2)
  })

  it('surfaces a thrown reveal as a typed error', async () => {
    const { showInFolder, service } = shellFixture()
    showInFolder.mockImplementationOnce(() => {
      throw new Error('explorer failed')
    })
    const error = await captureError(() => service.showInFolder('p1', 'doc.pdf'))
    expect(error.code).toBe('unknown')
    expect(error.message).toBe('Failed to show the item in the file explorer.')
  })
})

describe('FilesService preview window support (file-preview-window)', () => {
  function previewFs() {
    return createFakeFs({
      nodes: {
        [ROOT]: { type: 'dir' },
        [`${ROOT}/docs`]: { type: 'dir' },
        [`${ROOT}/docs/spec.md`]: { type: 'file', content: encode('# Spec'), mtimeMs: 1000 },
        'D:/outside': { type: 'dir' },
        'D:/outside/secret.md': { type: 'file', content: encode('x') },
        [`${ROOT}/link-out`]: { type: 'symlink', target: 'D:/outside/secret.md' },
      },
    })
  }

  it('resolves a contained file to its file name and rejects other shapes like read', async () => {
    const service = createService(previewFs())
    expect(await service.previewTarget('p1', 'docs/spec.md')).toEqual({ fileName: 'spec.md' })
    for (const path of ['docs', '../outside/secret.md', 'D:/outside/secret.md', 'link-out']) {
      const error = await captureError(() => service.previewTarget('p1', path))
      expect(error.code).toBe('not_found')
      expect(error.channel).toBe('files:openInWindow')
    }
    expect((await captureError(() => service.previewTarget('missing', 'docs/spec.md'))).code).toBe(
      'not_found',
    )
  })

  it('fingerprints size and mtime, and returns null for a missing or escaping file', async () => {
    const service = createService(previewFs())
    expect(await service.fingerprint('p1', 'docs/spec.md')).toBe('6:1000')
    expect(await service.fingerprint('p1', 'docs/gone.md')).toBeNull()
    expect(await service.fingerprint('p1', 'docs')).toBeNull()
    expect(await service.fingerprint('p1', 'link-out')).toBeNull()
    expect(await service.fingerprint('missing', 'docs/spec.md')).toBeNull()
  })
})

// Remote contract (spec ssh-projects Behaviour 10-11): the stored `ssh://`
// path selects the remote adapter, the service-level rules stay the same as
// for a local project, canonical remote paths enforce containment, and every
// local-only surface answers the explicit unsupported error. The adapter is a
// fake: the real scripts are covered in ssh-files-adapter.test.ts.

const SSH_PROJECT_PATH = 'ssh://tomek@minipc/srv/app'
const SSH_ROOT_PATH = '/srv/app'

interface RemoteStub {
  adapter: FilesRemoteAdapter
  listCalls: string[]
  readCalls: string[]
}

interface RemoteStubOptions {
  /** Directory listings by requested remote path. */
  listings?: Record<string, FilesFsEntry[]>
  /** File payloads by requested remote path. */
  files?: Record<string, { size: number; content: Uint8Array }>
  /** Canonical target the adapter reports, modelling a symlink jump. */
  canonicalTargets?: Record<string, string>
}

function createRemote(options: RemoteStubOptions = {}): RemoteStub {
  const listCalls: string[] = []
  const readCalls: string[] = []
  const listings = options.listings ?? {}
  const files = options.files ?? {}
  const canonicalTargets = options.canonicalTargets ?? {}
  return {
    listCalls,
    readCalls,
    adapter: {
      async list(dir: string): Promise<FilesRemoteListing | null> {
        listCalls.push(dir)
        const entries = listings[dir]
        if (entries === undefined) {
          return null
        }
        return { realRoot: SSH_ROOT_PATH, realTarget: canonicalTargets[dir] ?? dir, entries }
      },
      async read(path: string): Promise<FilesRemoteFile | null> {
        readCalls.push(path)
        const file = files[path]
        if (file === undefined) {
          return null
        }
        return {
          realRoot: SSH_ROOT_PATH,
          realTarget: canonicalTargets[path] ?? path,
          size: file.size,
          content: file.content,
        }
      },
    },
  }
}

const sshProjects: FilesProjectLookup = {
  get: (projectId) => (projectId === 'ssh-1' ? { path: SSH_PROJECT_PATH } : null),
}

function remoteService(remote: FilesRemoteAdapter): {
  service: FilesService
  openExternal: ReturnType<typeof vi.fn>
  showInFolder: ReturnType<typeof vi.fn>
  trashItem: ReturnType<typeof vi.fn>
} {
  const openExternal = vi.fn(async (_path: string) => '')
  const showInFolder = vi.fn()
  const trashItem = vi.fn(async () => undefined)
  const service = new FilesService({
    projects: sshProjects,
    fs: createFakeFs({ nodes: {} }),
    remote: () => remote,
    openHtmlInBrowser: async () => undefined,
    openExternal,
    showInFolder,
    trashItem,
    platform: 'win32',
  })
  return { service, openExternal, showInFolder, trashItem }
}

describe('files over SSH', () => {
  it('filters the default exclusions at any depth and keeps a same-named file', async () => {
    const remote = createRemote({
      listings: {
        [SSH_ROOT_PATH]: [
          { name: 'src', kind: 'directory' },
          { name: 'node_modules', kind: 'directory' },
          { name: 'vendor', kind: 'directory' },
          { name: '.git', kind: 'directory' },
          { name: 'dist', kind: 'directory' },
          { name: 'coverage', kind: 'file' },
          { name: 'README.md', kind: 'file' },
        ],
        [`${SSH_ROOT_PATH}/src`]: [
          { name: 'node_modules', kind: 'directory' },
          { name: 'keep.ts', kind: 'file' },
        ],
      },
    })
    const { service } = remoteService(remote.adapter)
    expect(await service.list('ssh-1', null)).toEqual([
      { name: 'src', relativePath: 'src', kind: 'directory' },
      { name: 'coverage', relativePath: 'coverage', kind: 'file' },
      { name: 'README.md', relativePath: 'README.md', kind: 'file' },
    ])
    expect(await service.list('ssh-1', 'src')).toEqual([
      { name: 'keep.ts', relativePath: 'src/keep.ts', kind: 'file' },
    ])
    expect(remote.listCalls).toEqual([SSH_ROOT_PATH, `${SSH_ROOT_PATH}/src`])
  })

  it('accepts a ":" in a remote name and passes the joined remote path', async () => {
    // The `:` name is a normal POSIX name on the remote host; only the NTFS
    // alternate-data-stream rule rejects it, and that rule stays local.
    const remote = createRemote({
      listings: { [`${SSH_ROOT_PATH}/odd:dir`]: [{ name: 'thing:file.txt', kind: 'file' }] },
      files: {
        [`${SSH_ROOT_PATH}/odd:dir/thing:file.txt`]: { size: 5, content: encode('colon') },
      },
    })
    const { service } = remoteService(remote.adapter)
    expect((await service.list('ssh-1', 'odd:dir')).map((entry) => entry.relativePath)).toEqual([
      'odd:dir/thing:file.txt',
    ])
    expect(await service.read('ssh-1', 'odd:dir/thing:file.txt')).toEqual({
      kind: 'text',
      content: 'colon',
      language: null,
    })
    expect(remote.listCalls).toEqual([`${SSH_ROOT_PATH}/odd:dir`])
    expect(remote.readCalls).toEqual([`${SSH_ROOT_PATH}/odd:dir/thing:file.txt`])
  })

  it('lists and reads a remote name that contains a backslash', async () => {
    // A backslash is an ordinary POSIX name character: the SSH-relative path is
    // passed through unchanged instead of the local Windows conversion, so a
    // name that lists can also be opened (spec Behaviour 10).
    const remote = createRemote({
      listings: { [`${SSH_ROOT_PATH}/odd\\dir`]: [{ name: 'a\\b.txt', kind: 'file' }] },
      files: {
        [`${SSH_ROOT_PATH}/odd\\dir/a\\b.txt`]: { size: 4, content: encode('back') },
      },
    })
    const { service } = remoteService(remote.adapter)
    expect((await service.list('ssh-1', 'odd\\dir')).map((entry) => entry.relativePath)).toEqual([
      'odd\\dir/a\\b.txt',
    ])
    expect(await service.read('ssh-1', 'odd\\dir/a\\b.txt')).toEqual({
      kind: 'text',
      content: 'back',
      language: null,
    })
    expect(remote.listCalls).toEqual([`${SSH_ROOT_PATH}/odd\\dir`])
    expect(remote.readCalls).toEqual([`${SSH_ROOT_PATH}/odd\\dir/a\\b.txt`])
  })

  it('builds remote targets from a registered root whose own name contains a backslash', async () => {
    // The registered root is a POSIX path, so a backslash in it is an ordinary
    // name character and `projects.path` keeps it. A target built with the
    // Windows-to-POSIX conversion rewrote the root as well, so the root listing
    // worked while every descent and read missed the registered directory
    // (spec Behaviour 10).
    const root = '/srv/odd\\root'
    const listCalls: string[] = []
    const readCalls: string[] = []
    const adapter: FilesRemoteAdapter = {
      async list(dir): Promise<FilesRemoteListing | null> {
        listCalls.push(dir)
        const entries: FilesFsEntry[] = dir === root ? [{ name: 'a\\b.txt', kind: 'file' }] : []
        return { realRoot: root, realTarget: dir, entries }
      },
      async read(path): Promise<FilesRemoteFile | null> {
        readCalls.push(path)
        if (path !== `${root}/a\\b.txt`) {
          return null
        }
        return { realRoot: root, realTarget: path, size: 4, content: encode('back') }
      },
    }
    const service = new FilesService({
      projects: {
        get: (projectId) => (projectId === 'ssh-1' ? { path: `ssh://tomek@minipc${root}` } : null),
      },
      fs: createFakeFs({ nodes: {} }),
      remote: () => adapter,
      openHtmlInBrowser: async () => undefined,
      openExternal: async () => '',
      showInFolder: () => undefined,
      trashItem: async () => undefined,
      platform: 'win32',
    })
    expect(await service.list('ssh-1', null)).toEqual([
      { name: 'a\\b.txt', relativePath: 'a\\b.txt', kind: 'file' },
    ])
    expect(await service.list('ssh-1', 'sub')).toEqual([])
    expect(await service.read('ssh-1', 'a\\b.txt')).toEqual({
      kind: 'text',
      content: 'back',
      language: null,
    })
    expect(listCalls).toEqual([root, `${root}/sub`])
    expect(readCalls).toEqual([`${root}/a\\b.txt`])
    // Containment still holds for a `..` request from such a root: the escape
    // never reaches the adapter (spec Errors).
    expect((await captureError(() => service.read('ssh-1', '../outside.txt'))).code).toBe(
      'not_found',
    )
    expect(readCalls).toEqual([`${root}/a\\b.txt`])
  })

  it('keeps a nested excluded directory unreachable', async () => {
    const remote = createRemote({
      listings: { [SSH_ROOT_PATH]: [{ name: 'src', kind: 'directory' }] },
    })
    const { service } = remoteService(remote.adapter)
    expect((await captureError(() => service.list('ssh-1', 'node_modules'))).code).toBe('not_found')
    expect((await captureError(() => service.read('ssh-1', 'src/node_modules/pkg.js'))).code).toBe(
      'not_found',
    )
    expect((await captureError(() => service.list('ssh-1', 'NODE_MODULES/pkg'))).code).toBe(
      'not_found',
    )
    expect(remote.listCalls).toEqual([])
    expect(remote.readCalls).toEqual([])
  })

  it('rejects absolute, NUL and ".." requests before any adapter call', async () => {
    const remote = createRemote({ listings: { [SSH_ROOT_PATH]: [] } })
    const { service } = remoteService(remote.adapter)
    for (const request of [
      '/etc/passwd',
      'a\u0000b',
      '../outside.txt',
      '../../etc',
      'src/../../etc',
    ]) {
      const error = await captureError(() => service.read('ssh-1', request))
      expect(error.code).toBe('not_found')
      expect(error.message).toBe('File not found.')
    }
    for (const request of ['/etc', '..', 'a\u0000b']) {
      expect((await captureError(() => service.list('ssh-1', request))).code).toBe('not_found')
    }
    expect(remote.listCalls).toEqual([])
    expect(remote.readCalls).toEqual([])
  })

  it('maps canonical remote paths outside the root to not_found', async () => {
    const remote = createRemote({
      listings: { [`${SSH_ROOT_PATH}/link`]: [{ name: 'secret.txt', kind: 'file' }] },
      files: { [`${SSH_ROOT_PATH}/link`]: { size: 6, content: encode('secret') } },
      canonicalTargets: {
        [`${SSH_ROOT_PATH}/link`]: '/srv/outside/secret.txt',
        [`${SSH_ROOT_PATH}/dir-link`]: '/srv/outside',
      },
    })
    const { service } = remoteService(remote.adapter)
    // The adapter resolves a symlink; the canonical target is what the
    // service checks, so content outside the project never reaches the tree.
    expect((await captureError(() => service.list('ssh-1', 'dir-link'))).code).toBe('not_found')
    expect((await captureError(() => service.read('ssh-1', 'link'))).code).toBe('not_found')
    expect(remote.listCalls).toEqual([`${SSH_ROOT_PATH}/dir-link`])
    expect(remote.readCalls).toEqual([`${SSH_ROOT_PATH}/link`])
  })

  it('classifies too-large from the size field and binary from NUL and invalid UTF-8', async () => {
    const nul = new Uint8Array(32).fill(0x41)
    nul[3] = 0x00
    const remote = createRemote({
      files: {
        [`${SSH_ROOT_PATH}/huge.bin`]: { size: PREVIEW_MAX_BYTES + 2, content: new Uint8Array(3) },
        [`${SSH_ROOT_PATH}/binary.bin`]: { size: 32, content: nul },
        [`${SSH_ROOT_PATH}/invalid.txt`]: {
          size: 3,
          content: Uint8Array.from([0x41, 0xff, 0xfe]),
        },
      },
    })
    const { service } = remoteService(remote.adapter)
    expect(await service.read('ssh-1', 'huge.bin')).toEqual({
      kind: 'too-large',
      size: PREVIEW_MAX_BYTES + 2,
    })
    expect(await service.read('ssh-1', 'binary.bin')).toEqual({ kind: 'binary' })
    expect(await service.read('ssh-1', 'invalid.txt')).toEqual({ kind: 'binary' })
  })

  it('previews remote text with the language mapping', async () => {
    const remote = createRemote({
      files: {
        [`${SSH_ROOT_PATH}/src/app.ts`]: { size: 11, content: encode('const a = 1') },
      },
    })
    const { service } = remoteService(remote.adapter)
    expect(await service.read('ssh-1', 'src/app.ts')).toEqual({
      kind: 'text',
      content: 'const a = 1',
      language: 'typescript',
    })
    expect(remote.readCalls).toEqual([`${SSH_ROOT_PATH}/src/app.ts`])
  })

  it('rejects a directory for a contained path and keeps a file', async () => {
    const remote = createRemote({
      listings: {
        [SSH_ROOT_PATH]: [
          { name: 'src', kind: 'directory' },
          { name: 'README.md', kind: 'file' },
        ],
      },
    })
    const { service } = remoteService(remote.adapter)
    const directory = await captureError(() => service.projectRelativePath('ssh-1', 'src', 'c'))
    expect(directory.code).toBe('not_found')
    expect(directory.message).toBe('File not found.')
    await expect(service.projectRelativePath('ssh-1', 'README.md', 'c')).resolves.toBe('README.md')
    const unlisted = createRemote({ listings: {} })
    const { service: blind } = remoteService(unlisted.adapter)
    await expect(blind.projectRelativePath('ssh-1', 'README.md', 'c')).resolves.toBe('README.md')
  })

  it('rejects every local-only action as unsupported with its own channel', async () => {
    const remote = createRemote({ listings: { [SSH_ROOT_PATH]: [] } })
    const { service, openExternal, showInFolder, trashItem } = remoteService(remote.adapter)
    const cases: Array<[() => Promise<unknown>, string]> = [
      [() => service.openExternal('ssh-1', 'notes.md'), 'files:openExternal'],
      [() => service.openRoot('ssh-1'), 'files:openRoot'],
      [() => service.showInFolder('ssh-1', 'notes.md'), 'files:showInFolder'],
      [() => service.trash('ssh-1', 'notes.md'), 'files:trash'],
      [() => service.previewTarget('ssh-1', 'notes.md'), 'files:openInWindow'],
      [() => service.fingerprint('ssh-1', 'notes.md'), 'preview:read'],
    ]
    for (const [run, channel] of cases) {
      const error = await captureError(run)
      expect(error.code).toBe('unsupported')
      expect(error.channel).toBe(channel)
      expect(error.message).toBe('This action is not available for SSH projects.')
    }
    expect(openExternal).not.toHaveBeenCalled()
    expect(showInFolder).not.toHaveBeenCalled()
    expect(trashItem).not.toHaveBeenCalled()
    expect(remote.listCalls).toEqual([])
    expect(remote.readCalls).toEqual([])
  })

  it('reports list and read as unsupported when no remote adapter is wired', async () => {
    const service = new FilesService({
      projects: sshProjects,
      fs: createFakeFs({ nodes: {} }),
      openHtmlInBrowser: async () => undefined,
      openExternal: async () => '',
      showInFolder: () => undefined,
      trashItem: async () => undefined,
    })
    const listError = await captureError(() => service.list('ssh-1', null))
    expect(listError.code).toBe('unsupported')
    expect(listError.channel).toBe('files:list')
    const readError = await captureError(() => service.read('ssh-1', 'notes.md'))
    expect(readError.code).toBe('unsupported')
    expect(readError.channel).toBe('files:read')
  })
})
