// Classifies absolute paths on one terminal logical line
// (docs/features/terminal-file-links/spec.md rules 5-9). The probe is
// injectable so tests never touch the real filesystem.

import { posix } from 'node:path'
import { projectEnvironment } from '@shared/project-environment'
import {
  type ClassifiedLine,
  type ClassifiedLink,
  findPathSpans,
  parseFileUrl,
  type SourcePosition,
  splitPositionSuffix,
  type TerminalOscSpan,
} from '@shared/terminal-file-link'

// Terminal output is untrusted. One hover may check multiple candidates, but
// a missing path must not issue an FS request for every prefix of a log line.
const MAX_FILE_PROBES_PER_LINE = 128
const MAX_PREFIXES_PER_LINE = 1024

interface LineProbe {
  cache: Map<string, PathProbeResult>
  directories: Map<string, readonly string[] | null>
  prefixesLeft: number
}

export interface PathProbeResult {
  kind: 'file' | 'directory' | 'missing' | 'denied'
  /** Canonical absolute path when the probe resolved a file or directory. */
  canonical?: string
}

export interface ClassifyDeps {
  projectPath: string
  projectId: string | null
  /** Canonical project root, or null when the root does not resolve. */
  projectCanonical: string | null
  /** Same directory names `files:read` refuses to enter. */
  excludedDirectoryNames: ReadonlySet<string>
  probe(absolutePath: string): Promise<PathProbeResult>
  listFileNames(absoluteDirectory: string): Promise<readonly string[] | null>
}

export function canonicalPosix(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/^([a-zA-Z]):/, (_, letter: string) => `${letter.toUpperCase()}:`)
    .replace(
      /^\/\/wsl(?:\$|\.localhost)\/([^/]+)/i,
      (_, distro: string) => `//wsl.localhost/${distro.toLowerCase()}`,
    )
}

/** Same containment as `files:read`: the target equals the root or sits below it. */
export function isContained(root: string, target: string): boolean {
  const rootPrefix = root.replace(/\/+$/, '')
  const targetPrefix = target.replace(/\/+$/, '')
  return targetPrefix === rootPrefix || targetPrefix.startsWith(`${rootPrefix}/`)
}

function relativePosix(root: string, target: string): string {
  const rootPrefix = root.replace(/\/+$/, '')
  if (target === rootPrefix) return ''
  const prefix = rootPrefix.length === 0 ? '/' : `${rootPrefix}/`
  return target.startsWith(prefix) ? target.slice(prefix.length) : ''
}

function windowsSpelling(text: string): string | null {
  const slashes = text.replace(/\\/g, '/')
  const mounted = /^\/mnt\/([a-zA-Z])\/(.*)$/.exec(slashes)
  if (mounted) return `${mounted[1].toUpperCase()}:/${mounted[2]}`
  const drive = /^([a-zA-Z]):\/(.*)$/.exec(slashes)
  if (drive) return `${drive[1].toUpperCase()}:/${drive[2]}`
  return null
}

/**
 * Absolute paths this project may probe for one candidate. An empty list means
 * the text is not a link here: a local Windows project does not probe a bare
 * Linux path or a UNC path, and a UNC path of another WSL distribution is not
 * probed at all.
 */
export function spellingsFor(text: string, projectPath: string): string[] {
  const environment = projectEnvironment(projectPath)
  if (environment.kind === 'ssh' || environment.kind === 'malformed') return []
  if (text.includes('\u0000')) return []
  const windows = windowsSpelling(text)
  if (windows !== null) {
    // Alternate data streams are not independent files. Win32 also accepts
    // trailing dots and spaces as aliases, which must not extend the link.
    return /[:]|[ .]$/.test(windows.slice(2)) ? [] : [windows]
  }
  const slashes = text.replace(/\\/g, '/')
  const unc = /^\/\/wsl(?:\$|\.localhost)\/([^/]+)(\/.*)$/i.exec(slashes)
  if (unc !== null) {
    if (
      environment.kind !== 'wsl' ||
      unc[1].toLowerCase() !== environment.distribution.toLowerCase()
    ) {
      return []
    }
  }
  const linuxPath = unc?.[2] ?? text
  if (!linuxPath.startsWith('/') || linuxPath.startsWith('//')) return []
  if (environment.kind === 'wsl') {
    if (linuxPath.includes('\\') || [...linuxPath].some((char) => char.charCodeAt(0) < 32))
      return []
    return [`//wsl.localhost/${environment.distribution}${linuxPath}`]
  }
  if (environment.kind === 'local' && projectPath.startsWith('/') && !text.startsWith('//'))
    return [text]
  return []
}

export function containmentOf(
  canonical: string,
  spelling: string,
  deps: ClassifyDeps,
): { disposition: 'inside' | 'outside'; relativePath: string | null } {
  if (deps.projectId === null || deps.projectCanonical === null) {
    return { disposition: 'outside', relativePath: null }
  }
  const root = canonicalPosix(deps.projectCanonical)
  const target = canonicalPosix(canonical)
  if (!isContained(root, target)) return { disposition: 'outside', relativePath: null }
  const lexicalRoot = canonicalPosix(deps.projectPath)
  const lexicalTarget = canonicalPosix(spelling)
  const canonicalRelative = relativePosix(root, target)
  const allowsPreview = (path: string): boolean =>
    !path.startsWith('../') &&
    !path.includes(':') &&
    !hasExcludedDirectory(path, deps.excludedDirectoryNames)
  if (allowsPreview(canonicalRelative)) {
    return { disposition: 'inside', relativePath: canonicalRelative }
  }
  if (isContained(lexicalRoot, lexicalTarget)) {
    const spellingRelative = relativePosix(lexicalRoot, lexicalTarget)
    if (!spellingRelative.split('/').includes('..')) {
      const alias = posix.normalize(spellingRelative)
      if (allowsPreview(alias)) return { disposition: 'inside', relativePath: alias }
    }
  }
  return { disposition: 'outside', relativePath: null }
}

export function hasExcludedDirectory(path: string, names: ReadonlySet<string>): boolean {
  return path
    .split('/')
    .slice(0, -1)
    .some((part) => names.has(part.toLowerCase()))
}

interface FileHit {
  canonical: string
  spelling: string
}

async function asFile(
  text: string,
  deps: ClassifyDeps,
  probe: LineProbe,
): Promise<FileHit | 'other' | 'skip'> {
  const spellings = spellingsFor(text, deps.projectPath)
  if (spellings.length === 0) return 'skip'
  for (const spelling of spellings) {
    let result = probe.cache.get(spelling)
    if (result === undefined) {
      if (!hasFilesystemBudget(probe)) return 'skip'
      result = await deps.probe(spelling)
      probe.cache.set(spelling, result)
    }
    if (result.kind === 'file' && result.canonical !== undefined)
      return { canonical: result.canonical, spelling }
  }
  return 'other'
}

interface PathMatch extends FileHit {
  text: string
  position: SourcePosition | null
}

async function matchDecoded(
  decoded: string,
  display: string,
  deps: ClassifyDeps,
  probe: LineProbe,
): Promise<PathMatch | null> {
  const direct = await asFile(decoded, deps, probe)
  if (typeof direct === 'object') return { text: display, position: null, ...direct }
  const split = splitPositionSuffix(decoded)
  if (split.position === null) return null
  const base = await asFile(split.path, deps, probe)
  if (typeof base !== 'object') return null
  return { text: display, position: split.position, ...base }
}

async function longestFileUrl(
  text: string,
  deps: ClassifyDeps,
  probe: LineProbe,
): Promise<PathMatch | null> {
  // A later malformed escape cannot be part of a valid URL prefix.
  const malformedEscape = text.search(/%(?![\da-f]{2})/i)
  const searchText = malformedEscape === -1 ? text : text.slice(0, malformedEscape)
  const full = parseFileUrl(searchText)
  const candidate = full.kind === 'malformed' ? recoverUrlPrefix(searchText) : searchText
  const parsed = candidate === searchText ? full : parseFileUrl(candidate)
  if (parsed.kind === 'ok') {
    const match = await longestPath(parsed.path, deps, probe)
    if (match !== null) {
      if (match.text === parsed.path) return { ...match, text: candidate }
      let end = rawUrlPrefixEnd(candidate, parsed.path.slice(match.text.length))
      while (candidate.charCodeAt(end) <= 32) end += 1
      const prefix = candidate.slice(0, end)
      const verified = parseFileUrl(prefix)
      if (verified.kind === 'ok' && verified.path === match.text) return { ...match, text: prefix }
    }
  }
  // Only normalization can still hide an earlier spelling. Skip the invalid tail.
  for (let end = candidate.length - 1; end >= 5 && hasProbeBudget(probe); end -= 1) {
    probe.prefixesLeft -= 1
    const prefix = candidate.slice(0, end)
    const parsed = parseFileUrl(prefix)
    if (parsed.kind !== 'ok') continue
    const match = await matchDecoded(parsed.path, prefix, deps, probe)
    if (match !== null) return match
  }
  return null
}

function recoverUrlPrefix(text: string): string {
  // Mark bad bytes with their original offsets. A single URL normalization
  // removes markers in discarded segments too. The earlier syntax check
  // excludes literal %! markers in the input.
  const parts: string[] = []
  let copied = 0
  let start = text.indexOf('%')
  while (start !== -1) {
    const byte = Number.parseInt(text.slice(start + 1, start + 3), 16)
    const size = byte < 0x80 ? 1 : byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4
    let end = start + 3 * size
    let invalid = byte === 0
    try {
      decodeURIComponent(text.slice(start, end))
    } catch (error) {
      if (!(error instanceof URIError)) throw error
      invalid = true
      end = start + 3
    }
    if (invalid) {
      parts.push(text.slice(copied, start), `%!${start}!`)
      copied = start + 3
    }
    start = text.indexOf('%', end)
  }
  if (copied === 0) return text
  parts.push(text.slice(copied))
  const marked = parts.join('')
  if (!URL.canParse(marked)) return text
  const first = /%!(\d+)!/.exec(new URL(marked).pathname)
  return first === null ? text : text.slice(0, Number(first[1]))
}

function rawUrlPrefixEnd(text: string, decodedSuffix: string): number {
  const rawPath = text.split(/[?#]/, 1)[0]
  let end = rawPath.length
  while (rawPath.charCodeAt(end - 1) <= 32) end -= 1
  const pathname = rawPath.slice(0, end)
  const tokens = Array.from(pathname.matchAll(/%[\da-f]{2}|./giu))
  let bytes = Buffer.byteLength(decodedSuffix)
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index]
    bytes -= token[0].startsWith('%') && token[0].length === 3 ? 1 : Buffer.byteLength(token[0])
    if (bytes <= 0) return token.index
  }
  return 0
}

async function longestPath(
  text: string,
  deps: ClassifyDeps,
  probe: LineProbe,
): Promise<PathMatch | null> {
  const direct = await matchDecoded(text, text, deps, probe)
  if (direct !== null) return direct
  const windows = /^(?:[a-z]:|\/mnt\/[a-z]\/)/i.test(text)
  const separators = Array.from(
    text.matchAll(windows || /^[\\/]{2}wsl(?:\$|\.localhost)[\\/]/i.test(text) ? /[\\/]/g : /\//g),
  )
  let end = text.length
  for (let index = separators.length - 1; index >= 0 && hasProbeBudget(probe); index -= 1) {
    const start = separators[index].index + 1
    if (start >= end) continue
    const parent = text.slice(0, start)
    const [directory] = spellingsFor(parent, deps.projectPath)
    const leaf = text.slice(start, end)
    end = start - 1
    if (directory === undefined) continue
    let names = probe.directories.get(directory)
    if (names === undefined) {
      names = await deps.listFileNames(directory)
      probe.directories.set(directory, names)
    }
    const ends = names === null ? null : filePrefixEnds(leaf, names, windows)
    const match = await probeLeafPrefixes(parent, leaf, ends, deps, probe)
    if (match !== null) return match
  }
  return null
}

function filePrefixEnds(leaf: string, names: readonly string[], windows: boolean): number[] {
  const comparable = windows ? leaf.toLowerCase() : leaf
  const ends = new Set<number>()
  for (const name of names) {
    if (!comparable.startsWith(windows ? name.toLowerCase() : name)) continue
    ends.add(name.length)
    const trailing = /^:([1-9]\d{0,15})(?::([1-9]\d{0,15}))?/.exec(leaf.slice(name.length))
    if (trailing === null) continue
    const line = trailing[1]
    if (!Number.isSafeInteger(Number(line))) {
      ends.add(name.length + line.length)
      continue
    }
    const lineEnd = name.length + 1 + line.length
    ends.add(lineEnd)
    const column = trailing[2]
    if (column !== undefined) {
      ends.add(lineEnd + (Number.isSafeInteger(Number(column)) ? 1 : 0) + column.length)
    }
  }
  return [...ends].sort((a, b) => b - a)
}

async function probeLeafPrefixes(
  parent: string,
  leaf: string,
  ends: number[] | null,
  deps: ClassifyDeps,
  probe: LineProbe,
): Promise<PathMatch | null> {
  for (let index = 0; index < (ends?.length ?? leaf.length) && hasProbeBudget(probe); index += 1) {
    probe.prefixesLeft -= 1
    const prefix = parent + leaf.slice(0, ends?.[index] ?? leaf.length - index)
    const match = await matchDecoded(prefix, prefix, deps, probe)
    if (match !== null) return match
  }
  return null
}

function hasFilesystemBudget(probe: LineProbe): boolean {
  return probe.cache.size + probe.directories.size < MAX_FILE_PROBES_PER_LINE
}

function hasProbeBudget(probe: LineProbe): boolean {
  return probe.prefixesLeft > 0 && hasFilesystemBudget(probe)
}

/** Confirmed file links on one logical line. Nothing is returned until the probe confirms a regular file. */
export async function classifyTerminalLine(
  line: string,
  deps: ClassifyDeps,
  osc: TerminalOscSpan[] = [],
): Promise<ClassifiedLine> {
  const environment = projectEnvironment(deps.projectPath)
  if (environment.kind === 'ssh' || environment.kind === 'malformed') {
    return { projectId: null, links: [] }
  }
  const probe: LineProbe = {
    cache: new Map(),
    directories: new Map(),
    prefixesLeft: MAX_PREFIXES_PER_LINE,
  }
  const links: ClassifiedLink[] = []
  let start = 0
  for (const span of osc) {
    await classifyPlainSpan(line.slice(start, span.start), start, deps, probe, links)
    if (!hasProbeBudget(probe)) break
    if (span.url !== undefined) {
      const label = line.slice(span.start, span.end)
      const {
        links: [link],
      } = await classifyTerminalFileUrl(span.url, label, deps, probe)
      if (link !== undefined) links.push({ ...link, start: span.start, end: span.end })
    }
    start = span.end
  }
  if (hasProbeBudget(probe)) {
    await classifyPlainSpan(line.slice(start), start, deps, probe, links)
  }
  return { projectId: deps.projectId, links }
}

async function classifyPlainSpan(
  line: string,
  offset: number,
  deps: ClassifyDeps,
  probe: LineProbe,
  links: ClassifiedLink[],
): Promise<void> {
  let coveredUntil = 0
  for (const span of findPathSpans(line)) {
    if (!hasProbeBudget(probe)) break
    if (span.start < coveredUntil) continue
    const text = line.slice(span.start, span.scanEnd)
    const match = /^file:/i.test(text)
      ? await longestFileUrl(text, deps, probe)
      : await longestPath(text, deps, probe)
    if (match === null) continue
    const containment = containmentOf(match.canonical, match.spelling, deps)
    const end = span.start + match.text.length
    links.push({
      start: offset + span.start,
      end: offset + end,
      text: match.text,
      disposition: containment.disposition,
      relativePath: containment.relativePath,
      canonicalPath: match.canonical,
      position: match.position,
    })
    coveredUntil = end
  }
}

/** OSC 8 supplies a complete URL, independently of the visible label. */
export async function classifyTerminalFileUrl(
  url: string,
  label: string,
  deps: ClassifyDeps,
  probe: LineProbe = {
    cache: new Map(),
    directories: new Map(),
    prefixesLeft: MAX_PREFIXES_PER_LINE,
  },
): Promise<ClassifiedLine> {
  const parsed = parseFileUrl(url)
  if (parsed.kind !== 'ok') return { projectId: deps.projectId, links: [] }
  const match = await matchDecoded(parsed.path, label, deps, probe)
  if (match === null) return { projectId: deps.projectId, links: [] }
  return {
    projectId: deps.projectId,
    links: [
      {
        start: 0,
        end: label.length,
        text: label,
        ...containmentOf(match.canonical, match.spelling, deps),
        canonicalPath: match.canonical,
        position: match.position ?? splitPositionSuffix(label.trimEnd()).position,
      },
    ],
  }
}
