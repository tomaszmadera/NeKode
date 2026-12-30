import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = process.cwd()
const [designExport, runName, ...flags] = process.argv.slice(2)
const extended = flags.includes('--extended')
const scaleFlag = flags.find((flag) => /^--scale=(1|1\.25|1\.5|1\.75|2)$/.test(flag))
const rendererScale = scaleFlag ? Number(scaleFlag.slice('--scale='.length)) : null
if (
  process.platform !== 'win32' ||
  !designExport ||
  !/^[a-z0-9][a-z0-9-]*$/.test(runName ?? '') ||
  flags.length !== Number(extended) + Number(Boolean(scaleFlag))
) {
  throw new Error(
    'Run from the NeKode root on Windows: node scripts/visual-parity/capture.mjs <export-root> <new-run-name> [--extended] [--scale=1|1.25|1.5|1.75|2]',
  )
}
const scripts = path.dirname(fileURLToPath(import.meta.url))
const artifactRoot = path.join(repo, 'tmp', 'visual-parity')
const artifacts = path.join(artifactRoot, runName)
const referenceFile = path.join(scripts, 'reference.cjs')
const fixtureFile = path.join(scripts, 'fixture.json')
const electron = path.join(repo, 'node_modules', 'electron', 'dist', 'electron.exe')
await fs.access(electron)
await fs.access(path.join(repo, 'out', 'main', 'index.js'))
await fs.mkdir(artifactRoot, { recursive: true })
await fs.mkdir(artifacts)
execFileSync(
  'python',
  [path.join(scripts, 'reference.py'), path.resolve(designExport), artifacts, fixtureFile],
  { stdio: 'inherit' },
)
const width = 1280
const height = 800
const windows = []
const baselineCases = [
  'projects',
  'sessions',
  'sessions-hidden',
  'sessions-empty',
  'projects-row-focus',
  'projects-960x640',
  'sessions-hidden-960x640',
  'projects-900x640',
  'sessions-hidden-900x640',
]
const evidence = {
  cases: extended
    ? [
        'projects-long',
        'projects-long-960x640',
        'sessions-long-box',
        'sessions-long-box-960x640',
        'sessions-all-hidden',
        'sessions-all-hidden-open',
      ]
    : baselineCases,
  launchScale: { rendererOverride: rendererScale },
  measurements: {},
  behavior: {},
  cleanup: [],
}
const fixture = JSON.parse(await fs.readFile(fixtureFile, 'utf8'))
const profilePrefix = 'nekode-visual-parity-'
const tempRoot = await fs.realpath(os.tmpdir())
const profiles = await fs.mkdtemp(path.join(tempRoot, profilePrefix))
const env = { ...process.env }
const pathVariable = Object.keys(env).find((key) => key.toUpperCase() === 'PATH')
for (const key of Object.keys(env)) {
  if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key]
  if (key !== pathVariable && key.toUpperCase() === 'PATH') delete env[key]
}
delete env.NODE_OPTIONS

async function retry(query, label) {
  let latest
  for (let i = 0; i < 70; i++) {
    try {
      const result = await query()
      if (result) return result
    } catch (error) {
      latest = error
    }
    await delay(150)
  }
  throw new Error(`${label}: ${latest?.message || 'condition not met'}`)
}

async function connection(url) {
  const socket = new WebSocket(url)
  const pending = new Map()
  let next = 0
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    const handler = pending.get(message.id)
    if (!handler) return
    if (message.error) handler.reject(new Error(message.error.message))
    else handler.resolve(message.result)
  })
  const call = (method, params = {}) => {
    const id = ++next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`${method} timeout`))
      }, 2600)
      const finish = (callback) => (value) => {
        clearTimeout(timer)
        pending.delete(id)
        callback(value)
      }
      pending.set(id, { resolve: finish(resolve), reject: finish(reject) })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  return { call, close: () => socket.close() }
}

function findLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function launch(name, reference = false) {
  const port = await findLoopbackPort()
  const data = path.join(profiles, name)
  await fs.mkdir(data)
  const argv = [
    reference ? referenceFile : '.',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${data}`,
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ]
  if (rendererScale !== null) argv.push(`--force-device-scale-factor=${rendererScale}`)
  const options = {
    cwd: repo,
    env: { ...env, NEKODE_USER_DATA: data },
    stdio: ['ignore', 'pipe', 'pipe'],
  }
  if (reference) options.env.NEKODE_VISUAL_REFERENCE_HTML = path.join(artifacts, 'projects.html')
  const child = spawn(electron, argv, options)
  const run = { child, data, name, log: '', endpoint: `http://127.0.0.1:${port}` }
  for (const stream of [child.stderr, child.stdout])
    stream.on('data', (chunk) => {
      run.log = (run.log + chunk).slice(-6000)
    })
  run.exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
    child.once('error', (error) => resolve({ error: error.message }))
  })
  windows.push(run)
  const version = await retry(
    async () => (await fetch(`${run.endpoint}/json/version`)).json(),
    `${name} browser`,
  )
  run.browser = await connection(version.webSocketDebuggerUrl)
  const target = await retry(
    async () =>
      (await (await fetch(`${run.endpoint}/json/list`)).json()).find(
        (entry) => entry.type === 'page',
      ),
    `${name} page`,
  )
  run.page = await connection(target.webSocketDebuggerUrl)
  await run.page.call('Page.enable')
  return run
}

async function evaluate(run, fn, ...args) {
  const response = await run.page.call('Runtime.evaluate', {
    expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
    awaitPromise: true,
    returnByValue: true,
  })
  if (response.exceptionDetails)
    throw new Error(
      response.exceptionDetails.exception?.description || response.exceptionDetails.text,
    )
  return response.result.value
}

async function resizeNative(run, w, h) {
  const nativeWidth = await evaluate(run, () => innerWidth)
  const resize = spawn(
    'pwsh.exe',
    [
      '-NoProfile',
      '-File',
      path.join(scripts, 'native-resize.ps1'),
      '-ElectronPid',
      String(run.child.pid),
      '-ViewportWidth',
      String(nativeWidth),
      '-ResizeWidth',
      String(w),
      '-ResizeHeight',
      String(h),
    ],
    { cwd: repo, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  )
  let errorLog = ''
  resize.stderr.on('data', (chunk) => {
    errorLog += chunk
  })
  const status = await new Promise((resolve, reject) => {
    resize.once('exit', resolve)
    resize.once('error', reject)
  })
  assert.equal(status, 0, `Native resize ${errorLog}`)
  await retry(
    () => evaluate(run, (w, h) => innerWidth === w && innerHeight === h, w, h),
    `${w}x${h} native client viewport`,
  )
}

async function initialize(run, withSessions, projects = fixture) {
  await retry(
    () => evaluate(run, () => Boolean(document.querySelector('[data-testid="project-list"]'))),
    'empty project list',
  )
  const seed = new DatabaseSync(path.join(run.data, 'nekode.db'))
  const projectInsert = seed.prepare(
    'INSERT INTO projects (id, name, path, path_identity, runtime_label, created_at) VALUES (?, ?, ?, ?, NULL, ?)',
  )
  const chatInsert = seed.prepare(
    'INSERT INTO chats (id, project_id, name, created_at, task_ref, agent_name, custom_name, hidden) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
  )
  const stateInsert = seed.prepare(
    'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  )
  try {
    seed.exec('PRAGMA busy_timeout = 5000;')
    for (const project of projects) {
      const directory = path.join(run.data, 'projects', project.id)
      await fs.mkdir(directory, { recursive: true })
      projectInsert.run(
        project.id,
        project.name,
        directory,
        directory.toLowerCase(),
        '2026-01-01T00:00:00Z',
      )
      stateInsert.run(`project.color:${project.id}`, project.color)
      if (project.favorite) stateInsert.run(`project.favorite:${project.id}`, 'true')
      if (!withSessions) continue
      for (const [order, session] of project.sessions.entries()) {
        chatInsert.run(
          session.id,
          project.id,
          `[PS5] ${session.agent ?? 'Terminal'}`,
          new Date(Date.UTC(2026, 0, 1, 0, order)).toISOString(),
          session.agent,
          session.name,
          Number(Boolean(session.hidden)),
        )
        if (session.selected) {
          stateInsert.run('selection.projectId', project.id)
          stateInsert.run('selection.chatId', session.id)
        }
      }
    }
    stateInsert.run('region.left.width', '264')
  } finally {
    seed.close()
  }
  await run.page.call('Page.reload')
  await retry(
    () =>
      evaluate(
        run,
        (projectCount) =>
          document.querySelectorAll('.nk-project-row').length === projectCount &&
          Array.from(document.querySelectorAll('button')).some((button) =>
            button.textContent.trim().startsWith('Favorites'),
          ),
        projects.length,
      ),
    'seeded Projects and favorites',
  )
  await resizeNative(run, width, height)
  await evaluate(run, () => document.querySelector('[aria-label="Hide mascot"]')?.click())
  await retry(
    () => evaluate(run, () => !document.querySelector('[data-testid="panel-mascot"]')),
    'live mascot hidden through footer toggle',
  )
}

const appKeys = {
  sidebar: '[data-testid="region-left"]',
  header: '[data-testid="projects-header"]',
  panel: '[data-testid="project-list"], .nk-session-groups',
  project: '.nk-project-row',
  projectToggle: '.nk-project-toggle',
  projectName: '.nk-project-name, [data-testid^="project-select-"]:not(:has(.nk-project-name))',
  sections: '[data-project-section]',
  heading: '.nk-recent-sessions-heading',
  list: '.nk-project-sessions',
  newAction: '.nk-new-session-action',
  rowAction: '[data-testid="new-chat-button"]',
  collapse: '.nk-collapse-all',
  card: '.nk-session-tile',
  name: '.nk-session-name, .nk-session-title',
  meta: '.nk-session-meta',
  mark: '.nk-session-status',
  group: '.nk-session-group',
  empty: '.nk-project-empty, .nk-all-hidden, [data-testid="region-left"] p',
  hiddenHeading: '[data-testid="hidden-sessions-heading"]',
}
const designKeys = {
  sidebar: '.sidebar',
  header: '.segmented',
  panel: '.sidebar__panel:not([hidden])',
  project: '.project__row',
  projectToggle: '.project__toggle',
  projectName: '.project__name',
  sections: '.project-section__head',
  heading: '.unused-by-source',
  list: '.project__sessions',
  newAction: '.unused-by-source',
  rowAction: '.project__row [data-new-session]',
  collapse: '#collapse-projects',
  card: '.session-card',
  name: '.session-card__name',
  meta: '.session-card__app, .session-card__parts',
  mark: '.session-card__dot',
  group: '.session-group',
  empty: '.project__empty',
  hiddenHeading: '[data-section="Hidden"]',
}

async function capture(run, name, design = false) {
  await evaluate(run, () => document.fonts.ready.then(() => true))

  await delay(190)
  const result = await evaluate(
    run,
    (elements) => {
      const captureNode = (element) => {
        const rect = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return {
          bounds: ['x', 'y', 'width', 'height'].map((key) => Math.round(rect[key] * 100) / 100),
          text: element.innerText?.trim().replace(/\s+/g, ' '),
          name: element.getAttribute('aria-label'),
          selection: element.getAttribute('aria-current') ?? element.getAttribute('data-selected'),
          color: style.color,
          background: style.backgroundColor,
          backgroundImage: style.backgroundImage,
          padding: style.padding,
          gap: style.gap,
          stroke: style.borderColor,
          border: style.borderWidth,
          radius: style.borderRadius,
          family: style.fontFamily,
          tracking: style.letterSpacing,
          variants: style.fontVariationSettings,
          size: style.fontSize,
          line: style.lineHeight,
          weight: style.fontWeight,
          opacity: style.opacity,
          textOverflow: style.textOverflow,
          whiteSpace: style.whiteSpace,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }
      }
      return {
        viewport: [innerWidth, innerHeight],
        screen: [screen.width, screen.height],
        dpr: devicePixelRatio,
        theme: document.documentElement.dataset.theme,
        locale: document.documentElement.lang,
        processingFonts: [...document.fonts].map((font) => [font.family, font.status]),
        focus: document.activeElement?.outerHTML?.slice(0, 130),
        content: Object.fromEntries(
          Object.entries(elements).map(([name, selector]) => [
            name,
            [...document.querySelectorAll(selector)]
              .filter((element) => element.getClientRects().length > 0)
              .map(captureNode),
          ]),
        ),
      }
    },
    design ? designKeys : appKeys,
  )
  if (rendererScale !== null) assert.equal(result.dpr, rendererScale, 'renderer display scale')
  evidence.measurements[name] = result
  const shot = await run.page.call('Page.captureScreenshot', { format: 'png', fromSurface: true })
  await fs.writeFile(path.join(artifacts, `${name}.png`), Buffer.from(shot.data, 'base64'))
  console.log(name, result.viewport, result.dpr, result.content.sidebar[0]?.bounds)
}

const selectProjectView = '[data-testid="projects-header"]'
const appToggle = (id) => `[data-project-toggle="${id}"]`
const click = (run, selector) =>
  evaluate(
    run,
    (css) => {
      const node = document.querySelector(css)
      if (!node?.getClientRects().length) throw new Error(`Missing visible control ${css}`)
      node.click()
    },
    selector,
  )
const chooseSessions = (run) =>
  evaluate(run, () => {
    const node = document.querySelector('[data-testid="projects-header"]')?.nextElementSibling
    if (!node) throw new Error('Missing Sessions button')
    node.click()
  })
const appChatCount = (run, id) =>
  evaluate(run, async (project) => (await window.app.chats.list(project)).length, id)
async function showProjectsFixture(run) {
  await retry(
    () =>
      evaluate(
        run,
        () =>
          document.querySelector('[data-project-toggle="four"]')?.getAttribute('aria-expanded') ===
          'true',
      ),
    'expanded selected project',
  )
  if (
    await evaluate(
      run,
      (selector) => document.querySelector(selector)?.getAttribute('aria-expanded') !== 'true',
      appToggle('empty'),
    )
  )
    await click(run, appToggle('empty'))
  await retry(
    () =>
      evaluate(
        run,
        () =>
          document.querySelector('[data-testid="project-chats-empty"]') &&
          document.querySelectorAll('[data-testid="project-chats-four"] .nk-session-tile')
            .length === 4,
      ),
    'four seeded tiles and expanded empty project',
  )
}

async function loadCollapsedProject(run, shownCount) {
  await click(run, appToggle('new'))
  await retry(
    () =>
      evaluate(run, () =>
        Array.from(document.querySelectorAll('.nk-session-tile')).some((card) =>
          card.textContent.includes('Untitled session'),
        ),
      ),
    'new session project is loaded',
  )
  await click(run, appToggle('new'))
  if (shownCount === 0) return
  await retry(
    () =>
      evaluate(
        run,
        (expected) =>
          document
            .querySelector('[data-testid="projects-header"]')
            ?.nextElementSibling?.innerText.includes(String(expected)),
        shownCount,
      ),
    `visible session count of ${shownCount}`,
  )
}

async function referencePage(run, name, navigate = true) {
  if (navigate) {
    await run.page.call('Page.navigate', {
      url: pathToFileURL(path.join(artifacts, `${name}.html`)).href,
    })
  }
  await retry(
    () =>
      evaluate(
        run,
        (expected) =>
          document.readyState === 'complete' &&
          location.pathname.endsWith(`/${expected}.html`) &&
          Boolean(document.querySelector('.sidebar')),
        name,
      ),
    `${name} static page`,
  )
}

async function nativeKey(run, key, keyCode, modifiers = 0) {
  await run.page.call('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key,
    code: key,
    windowsVirtualKeyCode: keyCode,
    modifiers,
  })
  await run.page.call('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code: key,
    windowsVirtualKeyCode: keyCode,
    modifiers,
  })
}

async function behavior(run) {
  await click(run, selectProjectView)
  const id = 'empty'
  const emptyRow = '[data-testid="project-row-empty"] [data-testid="new-chat-button"]'
  const inline = '[data-testid="project-chats-empty"] .nk-new-session-action'
  evidence.behavior.initial = await evaluate(
    run,
    (selectors) =>
      selectors.map((selector) => {
        const node = document.querySelector(selector)
        return {
          selector,
          visible: Boolean(node?.getClientRects().length),
          opacity: node ? getComputedStyle(node).opacity : null,
          label: node?.getAttribute('aria-label'),
          text: node?.innerText,
        }
      }),
    [emptyRow, inline],
  )
  assert.equal(await appChatCount(run, id), 0)
  await evaluate(run, (selector) => document.querySelector(selector).focus(), appToggle(id))
  await nativeKey(run, 'ArrowRight', 39)
  await retry(
    () => evaluate(run, (selector) => document.activeElement.matches(selector), emptyRow),
    'ArrowRight focuses New session icon',
  )
  evidence.behavior.arrowRightFocus = true
  await capture(run, 'app-projects-row-focus')
  await nativeKey(run, 'F10', 121, 8)
  await retry(
    () =>
      evaluate(run, () => Boolean(document.querySelector('[data-testid="new-chat-agent-menu"]'))),
    'Shift+F10 opens row action menu',
  )
  evidence.behavior.shiftF10Menu = await evaluate(
    run,
    () => document.querySelector('[data-testid="new-chat-agent-menu"]').innerText,
  )
  await capture(run, 'app-projects-row-menu')
  await nativeKey(run, 'Escape', 27)
  await retry(
    () =>
      evaluate(run, () => document.querySelector('[data-testid="new-chat-agent-menu"]') === null),
    'Esc closes row action menu',
  )
  await click(run, emptyRow)
  await retry(
    async () => (await appChatCount(run, id)) === 1,
    'row action creates own local project terminal',
  )
  evidence.behavior.afterIcon = await appChatCount(run, id)
  await click(run, selectProjectView)
  await click(run, appToggle(id))
  await retry(
    () =>
      evaluate(
        run,
        (selector) => document.querySelector(selector)?.getAttribute('aria-expanded') === 'false',
        appToggle(id),
      ),
    'close populated project',
  )
  await click(run, emptyRow)
  await retry(
    async () => (await appChatCount(run, id)) === 2,
    'row action also starts session on collapsed row',
  )
  evidence.behavior.afterCollapsedIcon = await appChatCount(run, id)
}

async function clean(run) {
  run.page?.close()
  try {
    await run.browser?.call('Browser.close')
  } catch (error) {
    run.log += `\nBrowser.close: ${error.message}`
  } finally {
    run.browser?.close()
  }
  const timedOut = await Promise.race([run.exited.then(() => false), delay(4400, true)])
  if (timedOut && run.child.exitCode === null && run.child.signalCode === null) {
    // The PID is held by this child process until exit; taskkill is limited to that process tree.
    try {
      execFileSync('taskkill.exe', ['/PID', String(run.child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'pipe',
      })
    } catch (error) {
      run.log += `\ntaskkill: ${error.message}`
    }
  }
  const exit = await Promise.race([run.exited, delay(4400, { timeout: true })])
  evidence.cleanup.push({ name: run.name, pid: run.child.pid, exit })
  await fs.writeFile(path.join(artifacts, `${run.name}-electron.log`), run.log)
}

function processSnapshot() {
  const command =
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate,Name | ConvertTo-Json -Compress'
  return JSON.parse(
    execFileSync('pwsh.exe', ['-NoProfile', '-Command', command], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  )
}

function spawnedProcesses(roots, observed) {
  const children = new Set(roots)
  while (true) {
    const size = children.size
    for (const process of observed) {
      if (children.has(process.ParentProcessId)) children.add(process.ProcessId)
    }
    if (children.size === size) return observed.filter((process) => children.has(process.ProcessId))
  }
}

async function captureBaseline() {
  const app = await launch('populated')
  await initialize(app, true)
  await showProjectsFixture(app)
  await loadCollapsedProject(app, 4)
  const design = await launch('static-reference', true)
  await referencePage(design, 'projects', false)
  await resizeNative(design, width, height)
  await capture(app, 'app-projects')
  await capture(design, 'design-projects', true)
  await referencePage(design, 'projects-source-example')
  await capture(design, 'design-projects-source-example', true)
  await chooseSessions(app)
  await retry(
    () =>
      evaluate(
        app,
        () => document.querySelectorAll('.nk-session-groups .nk-session-tile').length === 4,
      ),
    'show four sessions, one hidden',
  )
  await referencePage(design, 'sessions')
  await capture(app, 'app-sessions')
  await capture(design, 'design-sessions', true)
  await click(app, '[data-testid="hidden-sessions-heading"]')
  await referencePage(design, 'sessions-hidden')
  await capture(app, 'app-sessions-hidden')
  await capture(design, 'design-sessions-hidden', true)
  await resizeNative(app, 900, 640)
  await resizeNative(design, 900, 640)
  const drawer = '[data-testid="left-panel-drawer-toggle"]'
  const drawerInitiallyOpen = await evaluate(app, () =>
    Boolean(document.querySelector('[data-testid="region-left"]')?.getClientRects().length),
  )
  evidence.behavior.narrowSidebarInitiallyVisible = drawerInitiallyOpen
  await capture(app, 'app-drawer-initial-900x640')
  if (!drawerInitiallyOpen) {
    await click(app, drawer)
    await retry(
      () =>
        evaluate(app, () =>
          Boolean(document.querySelector('[data-testid="region-left"]')?.getClientRects().length),
        ),
      'open the application Projects drawer',
    )
  }
  await click(app, selectProjectView)
  await referencePage(design, 'projects')
  await capture(design, 'design-drawer-closed-900x640', true)
  await referencePage(design, 'projects-drawer')
  await capture(app, 'app-projects-900x640')
  await capture(design, 'design-projects-900x640', true)
  await chooseSessions(app)
  await referencePage(design, 'sessions-hidden-drawer')
  await capture(app, 'app-sessions-hidden-900x640')
  await capture(design, 'design-sessions-hidden-900x640', true)
  await resizeNative(app, 960, 640)
  await resizeNative(design, 960, 640)
  await capture(app, 'app-sessions-hidden-960x640')
  await referencePage(design, 'sessions-hidden')
  await capture(design, 'design-sessions-hidden-960x640', true)
  await click(app, selectProjectView)
  await referencePage(design, 'projects')
  await capture(app, 'app-projects-960x640')
  await capture(design, 'design-projects-960x640', true)
  await resizeNative(app, width, height)
  await resizeNative(design, width, height)
  const empty = await launch('empty')
  await initialize(empty, false)
  await chooseSessions(empty)
  await referencePage(design, 'sessions-empty')
  await capture(empty, 'app-sessions-empty')
  await capture(design, 'design-sessions-empty', true)
  await app.page.call('Page.bringToFront')
  await behavior(app)
  await referencePage(design, 'projects')
  await design.page.call('Page.bringToFront')
  await design.page.call('Emulation.setFocusEmulationEnabled', { enabled: true })
  await nativeKey(design, 'Tab', 9)
  const focused = await evaluate(design, () => {
    const element = document.querySelector('[data-new-session="empty"]')
    element.focus()
    return element.matches(':focus-visible')
  })
  assert.equal(focused, true, 'static reference project row action focus')
  await capture(design, 'design-projects-row-focus', true)
}

async function capturePair(app, design, name, reference = name) {
  await referencePage(design, reference)
  await capture(app, `app-${name}`)
  await capture(design, `design-${name}`, true)
}

async function captureExtended() {
  const longFixture = fixture.map((project) => ({
    ...project,
    name: project.longName ?? project.name,
    sessions: project.sessions.map((session) => ({
      ...session,
      name: session.longName ?? session.name,
    })),
  }))
  const allHiddenFixture = fixture.map((project) => ({
    ...project,
    sessions: project.sessions.map((session) => ({ ...session, hidden: true })),
  }))
  const app = await launch('long-names')
  await initialize(app, true, longFixture)
  await showProjectsFixture(app)
  await loadCollapsedProject(app, 4)
  const design = await launch('static-reference', true)
  await referencePage(design, 'projects', false)
  await resizeNative(design, width, height)
  await capturePair(app, design, 'projects-long')
  await resizeNative(app, 960, 640)
  await resizeNative(design, 960, 640)
  await capturePair(app, design, 'projects-long-960x640', 'projects-long')
  await resizeNative(app, width, height)
  await resizeNative(design, width, height)

  await click(app, '[data-testid="app-settings-button"]')
  const groupSetting = '[data-testid="settings-session-groups"]'
  await retry(
    () => evaluate(app, (selector) => Boolean(document.querySelector(selector)), groupSetting),
    'Settings session groups control',
  )
  await evaluate(
    app,
    (selector) => {
      const select = document.querySelector(selector)
      const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
      setValue.call(select, 'box')
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
    },
    groupSetting,
  )
  await click(app, '[aria-label="Close app settings"]')
  await chooseSessions(app)
  await retry(
    () =>
      evaluate(app, () => Boolean(document.querySelector('.nk-session-groups[data-groups="box"]'))),
    'Box grouping applied through App Settings',
  )
  await click(app, '[data-testid="hidden-sessions-heading"]')
  await capturePair(app, design, 'sessions-long-box')
  await resizeNative(app, 960, 640)
  await resizeNative(design, 960, 640)
  await capturePair(app, design, 'sessions-long-box-960x640', 'sessions-long-box')
  await resizeNative(design, width, height)

  const hidden = await launch('all-hidden')
  await initialize(hidden, true, allHiddenFixture)
  await showProjectsFixture(hidden)
  await loadCollapsedProject(hidden, 0)
  await chooseSessions(hidden)
  await retry(
    () =>
      evaluate(
        hidden,
        () =>
          document.querySelector('.nk-all-hidden')?.textContent === 'All sessions are hidden' &&
          document
            .querySelector('[data-testid="hidden-sessions-heading"]')
            ?.getAttribute('aria-expanded') === 'false',
      ),
    'all-hidden Sessions with collapsed Hidden section',
  )
  await capturePair(hidden, design, 'sessions-all-hidden')
  await click(hidden, '[data-testid="hidden-sessions-heading"]')
  await retry(
    () =>
      evaluate(
        hidden,
        () => document.querySelectorAll('.nk-session-groups .nk-session-tile').length === 5,
      ),
    'all five hidden sessions revealed in their groups',
  )
  await capturePair(hidden, design, 'sessions-all-hidden-open')
}

async function removeProfiles() {
  const actual = await fs.realpath(profiles)
  assert.ok(
    actual === profiles &&
      path.dirname(actual) === tempRoot &&
      path.basename(actual).startsWith(profilePrefix) &&
      (await fs.lstat(profiles)).isDirectory(),
    `Refusing to remove unexpected isolated profile root: ${actual}`,
  )
  await fs.rm(actual, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}

let failure
try {
  await (extended ? captureExtended() : captureBaseline())
} catch (error) {
  evidence.error = error.stack
  failure = error
} finally {
  const roots = windows.map((run) => run.child.pid)
  try {
    let observed
    try {
      observed = spawnedProcesses(roots, processSnapshot())
    } finally {
      for (const run of windows.reverse()) await clean(run)
    }
    const alive = processSnapshot()
    const survivors = observed.filter((before) =>
      alive.some(
        (after) =>
          before.ProcessId === after.ProcessId && before.CreationDate === after.CreationDate,
      ),
    )
    evidence.cleanupAudit = { profiles, processes: observed, survivors }
    if (survivors.length > 0) {
      evidence.cleanupError = 'Isolated Electron processes survived teardown.'
    } else {
      await removeProfiles()
    }
  } catch (error) {
    evidence.cleanupError = error.message
  } finally {
    await fs.writeFile(path.join(artifacts, 'measurements.json'), JSON.stringify(evidence, null, 2))
  }
}
if (failure) throw failure
if (evidence.cleanupError) throw new Error(evidence.cleanupError)
