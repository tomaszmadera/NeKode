// Pure Docker logic of the bundled plugin (plugin-system spec rules 29-33).

import { createHash } from 'node:crypto'

export type Tone = 'neutral' | 'ok' | 'warning' | 'error'

export interface ViewAction {
  id: string
  label: string
  icon?: 'play' | 'stop' | 'restart' | 'open'
}

export interface ViewItem {
  id: string
  title: string
  subtitle?: string
  status?: { label: string; tone: Tone }
  badges?: Array<{ label: string; href?: string }>
  actions?: ViewAction[]
}

export interface ViewSection {
  id: string
  title: string
  actions?: ViewAction[]
  items: ViewItem[]
}

export interface View {
  summary?: { text: string; tone: Tone; tooltip?: string; short?: string }
  notice?: { text: string; tone: Tone }
  sections: ViewSection[]
  emptyText?: string
}

export interface DockerConfig {
  source: string
  refreshSeconds: number
  filter: string
  context: string
  host: string
}

export interface Container {
  id: string
  name: string
  image: string
  state: string
  status: string
  ports: number[]
  project: string | null
}

/**
 * One JSON object per container. Compose project comes from a template field,
 * because the `Labels` string joins labels with commas and label values may
 * contain commas.
 */
export const PS_FORMAT =
  '{"id":{{json .ID}},"names":{{json .Names}},"image":{{json .Image}},"state":{{json .State}},' +
  '"status":{{json .Status}},"ports":{{json .Ports}},' +
  '"project":{{json (.Label "com.docker.compose.project")}}}'

export const STANDALONE_SECTION = 'standalone'
const MAX_SECTIONS = 50
const MAX_ITEMS = 500
const MAX_BADGES = 10
const MESSAGE_MAX = 200

export function parseConfig(raw: unknown): DockerConfig {
  const c = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  const seconds = typeof c.refreshSeconds === 'number' ? c.refreshSeconds : 5
  return {
    source: text(c.source) || 'local',
    refreshSeconds: Math.min(300, Math.max(2, seconds)),
    filter: text(c.filter),
    context: text(c.context),
    host: text(c.host),
  }
}

/** Spec rule 29: `context` and `host` together are a configuration error. */
export function configError(config: DockerConfig): string | null {
  return config.context && config.host
    ? 'Set either Docker context or Docker host, not both.'
    : null
}

export function dockerArgs(config: DockerConfig, args: string[]): string[] {
  if (config.context) return ['--context', config.context, ...args]
  if (config.host) return ['--host', config.host, ...args]
  return args
}

export function psArgs(config: DockerConfig): string[] {
  return dockerArgs(config, ['ps', '--all', '--no-trunc', '--format', PS_FORMAT])
}

/**
 * Published TCP host ports of a `Ports` string, deduplicated across IPv4 and
 * IPv6 bindings. Exposed-only ports (`9000/tcp`) have no `->` and are skipped.
 */
export function parsePorts(ports: string): number[] {
  const found = new Set<number>()
  for (const entry of ports.split(',')) {
    const binding = entry.trim()
    const arrow = binding.indexOf('->')
    if (arrow < 0 || !binding.endsWith('/tcp')) continue
    const host = binding.slice(0, arrow)
    const range = host.slice(host.lastIndexOf(':') + 1)
    const match = /^(\d+)(?:-(\d+))?$/.exec(range)
    if (!match) continue
    const first = Number(match[1])
    const last = match[2] ? Number(match[2]) : first
    for (let port = first; port <= last && port - first < MAX_BADGES; port++)
      if (port > 0 && port <= 65535) found.add(port)
  }
  return [...found].sort((a, b) => a - b)
}

/** Parses `docker ps` output in PS_FORMAT. Throws on a malformed line. */
export function parsePs(stdout: string): Container[] {
  return stdout
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const raw = JSON.parse(line) as Record<string, unknown>
      const text = (value: unknown) => (typeof value === 'string' ? value : '')
      const id = text(raw.id)
      if (!/^[A-Za-z0-9]{1,128}$/.test(id))
        throw new Error('docker ps returned a container without an id')
      const name = text(raw.names).split(',')[0]?.trim() || id.slice(0, 12)
      const project = text(raw.project).trim()
      return {
        id,
        name,
        image: text(raw.image),
        state: text(raw.state).toLowerCase(),
        status: text(raw.status),
        ports: parsePorts(text(raw.ports)),
        project: project || null,
      }
    })
}

export function filterContainers(containers: Container[], filter: string): Container[] {
  const needle = filter.trim().toLowerCase()
  if (!needle) return containers
  return containers.filter((c) =>
    [c.name, c.image, c.project ?? ''].some((value) => value.toLowerCase().includes(needle)),
  )
}

export function isRunning(container: Container): boolean {
  return container.state === 'running'
}

function health(container: Container): string | null {
  return (
    /\((healthy|unhealthy|health: starting)\)/i.exec(container.status)?.[1]?.toLowerCase() ?? null
  )
}

export function containerStatus(container: Container): { label: string; tone: Tone } {
  const state = container.state || 'unknown'
  const h = health(container)
  const label = isRunning(container) && h ? `${state} (${h})` : state
  if (h === 'unhealthy' || state === 'restarting' || state === 'paused')
    return { label, tone: 'warning' }
  if (isRunning(container)) return { label, tone: 'ok' }
  return { label, tone: 'neutral' }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`
}

function item(container: Container): ViewItem {
  return {
    id: container.id,
    title: clip(container.name, 120),
    subtitle: clip([container.image, container.status].filter(Boolean).join(' - '), 200),
    status: containerStatus(container),
    badges: container.ports.slice(0, MAX_BADGES).map((port) => ({
      label: String(port),
      href: `http://localhost:${port}`,
    })),
    actions: isRunning(container)
      ? [
          { id: 'stop', label: 'Stop', icon: 'stop' },
          { id: 'restart', label: 'Restart', icon: 'restart' },
        ]
      : [{ id: 'start', label: 'Start', icon: 'play' }],
  }
}

/**
 * Section id of a compose project. A project label can hold any text, so a
 * name outside the view id pattern (spec rule 17) gets a stable hash id.
 */
export function sectionId(project: string | null): string {
  if (project === null) return STANDALONE_SECTION
  if (/^[A-Za-z0-9._-]{1,100}$/.test(project)) return `project:${project}`
  return `project-hash:${createHash('sha256').update(project).digest('hex').slice(0, 32)}`
}

/** Compose groups sorted by name, then `Standalone` (spec rule 31). */
export function groupContainers(
  containers: Container[],
): Array<{ project: string | null; containers: Container[] }> {
  const groups = new Map<string | null, Container[]>()
  for (const container of containers) {
    const list = groups.get(container.project) ?? []
    list.push(container)
    groups.set(container.project, list)
  }
  const named = [...groups.keys()]
    .filter((key): key is string => key !== null)
    .sort((a, b) => a.localeCompare(b))
  const ordered: Array<string | null> = groups.has(null) ? [...named, null] : named
  return ordered.map((project) => ({
    project,
    containers: (groups.get(project) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
  }))
}

export function summary(containers: Container[]): {
  text: string
  tone: Tone
  tooltip?: string
  short: string
} {
  if (containers.length === 0) return { text: 'Docker 0', tone: 'neutral', short: '0 containers' }
  const running = containers.filter(isRunning).length
  const unhealthy = containers.filter((container) => health(container) === 'unhealthy').length
  return {
    text: `Docker ${running}/${containers.length}`,
    tone: unhealthy > 0 ? 'warning' : running === containers.length ? 'ok' : 'neutral',
    ...(unhealthy > 0 ? { tooltip: `${unhealthy} unhealthy` } : {}),
    short: `${running}/${containers.length} running`,
  }
}

/** The view of a successful read; `notice` carries a refresh failure over the last list. */
export function containersView(
  all: Container[],
  config: DockerConfig,
  notice?: { text: string; tone: Tone },
): View {
  const visible = filterContainers(all, config.filter)
  const sections: ViewSection[] = []
  let items = 0
  for (const group of groupContainers(visible)) {
    if (sections.length >= MAX_SECTIONS || items >= MAX_ITEMS) break
    const list = group.containers.slice(0, MAX_ITEMS - items)
    items += list.length
    sections.push({
      id: sectionId(group.project),
      title: clip(group.project ?? 'Standalone', 80),
      ...(group.project === null
        ? {}
        : {
            actions: [
              { id: 'start-all', label: 'Start all', icon: 'play' },
              { id: 'stop-all', label: 'Stop all', icon: 'stop' },
              { id: 'restart-all', label: 'Restart all', icon: 'restart' },
            ],
          }),
      items: list.map(item),
    })
  }
  const truncated = items < visible.length
  const shownNotice =
    notice ??
    (truncated
      ? { text: `Showing ${items} of ${visible.length} containers.`, tone: 'neutral' as Tone }
      : undefined)
  return {
    summary: summary(visible),
    ...(shownNotice ? { notice: shownNotice } : {}),
    sections,
    emptyText: config.filter ? 'No containers match the filter.' : 'No containers.',
  }
}

export const REASON_CLI_MISSING = 'Docker CLI not found'
export const REASON_DAEMON_DOWN = 'Docker daemon is not running'
export const REASON_PERMISSION = 'Permission denied for the Docker socket'

const UNAVAILABLE_HELP: Record<string, string> = {
  [REASON_CLI_MISSING]: 'Install Docker or add it to PATH. The list loads by itself.',
  [REASON_DAEMON_DOWN]: 'Start Docker. The list loads by itself.',
  [REASON_PERMISSION]: 'Add your user to the docker group and sign in again.',
}

export function unavailableView(reason: string): View {
  const help = UNAVAILABLE_HELP[reason]
  return {
    summary: { text: 'Docker unavailable', tone: 'neutral', short: 'Unavailable' },
    notice: { text: reason, tone: 'neutral' },
    sections: [],
    ...(help ? { emptyText: help } : {}),
  }
}

/** Classifies a failed `docker` run into an unavailable reason (spec rule 33), or null. */
export function unavailableReason(stderr: string): string | null {
  if (
    /execvpe\(docker\) failed|docker: (command )?not found|command not found: docker/i.test(stderr)
  )
    return REASON_CLI_MISSING
  if (/permission denied/i.test(stderr)) return REASON_PERMISSION
  if (
    /cannot connect to the docker daemon|is the docker daemon running|failed to connect to the docker api|error during connect|docker_engine: the system cannot find the file specified/i.test(
      stderr,
    )
  )
    return REASON_DAEMON_DOWN
  return null
}

/** A short, plain-text failure reason from command output. */
export function shortReason(stderr: string, fallback: string, max = MESSAGE_MAX): string {
  const text = stderr.replace(/\s+/g, ' ').trim()
  return clip(text || fallback, max)
}

export type ContainerAction = 'start' | 'stop' | 'restart'

/** Resolves an action id and target to `docker <action> <ids...>` (spec rule 32). */
export function actionCommand(
  actionId: string,
  targetId: string,
  containers: Container[],
  config: DockerConfig,
): string[] {
  const visible = filterContainers(containers, config.filter)
  const single = /^(start|stop|restart)$/.exec(actionId)
  if (single) {
    const container = visible.find((c) => c.id === targetId)
    if (!container) throw new Error('This container is no longer listed.')
    return dockerArgs(config, [single[1] as ContainerAction, container.id])
  }
  const group = /^(start|stop|restart)-all$/.exec(actionId)
  if (group) {
    const members = visible.filter((c) => c.project !== null && sectionId(c.project) === targetId)
    if (members.length === 0) throw new Error('This compose project has no listed containers.')
    return dockerArgs(config, [group[1] as ContainerAction, ...members.map((c) => c.id)])
  }
  throw new Error(`Unknown action ${actionId}.`)
}
