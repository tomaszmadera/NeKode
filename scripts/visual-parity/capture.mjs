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
const menus = flags.includes('--menus')
const settings = flags.includes('--settings')
const scaleFlag = flags.find((flag) => /^--scale=(1|1\.25|1\.75|2)$/.test(flag))
const rendererScale = scaleFlag ? Number(scaleFlag.slice('--scale='.length)) : null
if (
  process.platform !== 'win32' ||
  !designExport ||
  !/^[a-z0-9][a-z0-9-]*$/.test(runName ?? '') ||
  [extended, menus, settings].filter(Boolean).length > 1 ||
  flags.length !== Number(extended || menus || settings) + Number(Boolean(scaleFlag))
) {
  throw new Error(
    'Run from the NeKode root on Windows: node scripts/visual-parity/capture.mjs <export-root> <new-run-name> [--extended|--menus|--settings] [--scale=1|1.25|1.75|2]',
  )
}
const scripts = path.dirname(fileURLToPath(import.meta.url))
const artifactRoot = path.join(repo, 'tmp', 'visual-parity')
const artifacts = path.join(artifactRoot, runName)
const referenceFile = path.join(scripts, 'reference.cjs')
const fixtureFile = path.join(scripts, 'fixture.json')
const electron = path.join(repo, 'node_modules', 'electron', 'dist', 'electron.exe')
const { version: appVersion } = JSON.parse(
  await fs.readFile(path.join(repo, 'package.json'), 'utf8'),
)
await fs.access(electron)
await fs.access(path.join(repo, 'out', 'main', 'index.js'))
await fs.mkdir(artifactRoot, { recursive: true })
await fs.mkdir(artifacts)
execFileSync(
  'python',
  [
    path.join(scripts, 'reference.py'),
    path.resolve(designExport),
    artifacts,
    fixtureFile,
    appVersion,
    ...(settings ? ['--settings'] : []),
  ],
  { stdio: 'inherit' },
)
const width = 1280
const height = 800
const windows = []
const baselineCases = [
  'projects',
  'projects-close-hover',
  'sessions',
  'sessions-hidden',
  'sessions-empty',
  'projects-row-focus',
  'projects-row-menu',
  'projects-960x640',
  'sessions-hidden-960x640',
  'projects-900x640',
  'sessions-hidden-900x640',
]
const menuRegions = {
  'projects-project-menu': 'menu',
  'projects-session-menu': 'menu',
  'sessions-hidden-menu': 'menu',
  'projects-row-menu-profiles': 'menu',
}
const menuCases = [
  ...Object.keys(menuRegions),
  'projects-rename',
  'sessions-rename',
  'projects-background-menu',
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
        'projects-local-branch',
        'projects-waiting',
        'sessions-waiting',
        'projects-failed',
        'sessions-failed',
        'projects-worktrees',
        'projects-tags',
        'sessions-tags',
      ]
    : menus
      ? menuCases
      : baselineCases,
  launchScale: { rendererOverride: rendererScale },
  regions: extended ? {} : menus ? menuRegions : { 'projects-row-menu': 'menu' },
  appVersion,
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
  if (settings && !reference) {
    const example = path.join(data, 'plugins', 'example')
    await fs.mkdir(example, { recursive: true })
    for (const file of ['plugin.json', 'index.cjs']) {
      await fs.copyFile(path.join(repo, 'plugins', 'example', file), path.join(example, file))
    }
  }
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
  const startedAt = Date.now()
  const child = spawn(electron, argv, options)
  const run = { child, data, name, startedAt, log: '', endpoint: `http://127.0.0.1:${port}` }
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
  await run.page.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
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

const runFixtureGit = (cwd, args, input) =>
  execFileSync('git', args, {
    cwd,
    env: Object.fromEntries(
      Object.entries(env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')),
    ),
    input,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim()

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
  run.worktrees = new Map()
  try {
    seed.exec('PRAGMA busy_timeout = 5000;')
    for (const project of projects) {
      const directory = project.location ?? path.join(run.data, 'projects', project.id)
      if (!project.location && !project.missingDirectory) {
        await fs.mkdir(directory, { recursive: true })
      }
      if (project.branch !== undefined) {
        runFixtureGit(directory, ['init', '--template=', `--initial-branch=${project.branch}`])
      }
      if (project.worktrees !== undefined) {
        const emptyTree = runFixtureGit(directory, ['mktree'], '')
        const base = runFixtureGit(directory, [
          '-c',
          'user.name=NeKode fixture',
          '-c',
          'user.email=fixture@example.invalid',
          '-c',
          'commit.gpgSign=false',
          'commit-tree',
          emptyTree,
          '-m',
          'Visual parity fixture',
        ])
        runFixtureGit(directory, ['update-ref', 'HEAD', base])
        for (const [index, branch] of project.worktrees.entries()) {
          const checkout = path.join(run.data, `worktree-${index}`)
          runFixtureGit(directory, ['worktree', 'add', '-b', branch, checkout])
          run.worktrees.set(branch, checkout)
        }
      }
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
  const liveVersion = await evaluate(
    run,
    () => document.querySelector('[data-testid="panel-app-version"]')?.textContent,
  )
  assert.equal(liveVersion, `v${appVersion}`, 'Electron build and checkout versions')
}

const appKeys = {
  dialog: '.nk-settings-shell',
  navigation: '.nk-settings-navigation',
  tabs: '.nk-settings-nav',
  settingsPanel: '.nk-settings-shell [role=tabpanel]:not([hidden])',
  swatches: '.nk-shell-colors input[aria-label] + span',
  dictionaryEmpty: '.nk-dictionary-empty',
  previewLines: '.nk-font-preview section p',
  settingsHeading: '.nk-settings-shell [role=tabpanel] h2',
  settingsIcons: '.nk-settings-shell > header svg, .nk-settings-nav svg',
  sectionLabel: '.nk-settings-shell h3',
  switches: '.nk-settings-switch-track',
  controls: '.nk-settings-shell [role=tabpanel] :is(button,input,textarea)',
  alerts: '.nk-settings-shell [role=alert], #text-font-error',
  fields: '.nk-settings-shell select',
  sidebar: '[data-testid="region-left"]',
  header: '.nk-sidebar-segmented',
  headerTab: '.nk-sidebar-view',
  headerActions: '.nk-header-actions button',
  panel: '[data-testid="project-list"], .nk-session-groups',
  project: '.nk-project-row',
  projectToggle: '.nk-project-toggle',
  projectAvatar: '.nk-project-avatar',
  projectBranch: '.nk-project-branch',
  projectBranchName: '.nk-project-branch-name',
  projectTag: '.nk-project-env-badge',
  projectName: '.nk-project-name, [data-testid^="project-select-"]:not(:has(.nk-project-name))',
  counter: '.nk-project-count',
  counterMark: '.nk-project-count .nk-session-status',
  sections: '[data-project-section]',
  heading: '.nk-recent-sessions-heading',
  list: '.nk-project-sessions',
  newAction: '.nk-new-session-action',
  rowAction: '[data-testid="new-chat-button"]',
  menu: '[data-testid="new-chat-agent-menu"], [data-testid="project-context-menu"], [data-testid="session-context-menu"]',
  menuItem: '[role="menuitem"]',
  menuIcon: '.nk-sidebar-menu-icon, [role="menuitem"] [data-program]',
  rename: '.nk-session-rename-input',
  collapse: '.nk-collapse-all',
  card: '.nk-session-tile',
  selectedClose: '.nk-session-tile[aria-current="true"] + .nk-chat-close',
  name: '.nk-session-name, .nk-session-title',
  meta: '.nk-session-where, .nk-session-meta',
  metaProject: '.nk-session-where .nk-session-project',
  mark: '.nk-session-leading .nk-session-status',
  group: '.nk-session-group',
  empty: '.nk-project-empty, .nk-all-hidden, [data-testid="region-left"] p',
  hiddenHeading: '[data-testid="hidden-sessions-heading"]',
  footer: '.nk-panel-footer',
  footerActions: '.nk-panel-footer button',
}
const designKeys = {
  dialog: '.settings[open]',
  navigation: '.set-nav',
  tabs: '.set-tab',
  settingsPanel: '.set-panel',
  swatches: '.set-colors .set-swatch',
  dictionaryEmpty: '.dictation-empty',
  previewLines: '.font-preview p',
  settingsHeading: '.set-intro h2',
  settingsIcons: '.set-top svg, .set-tab svg',
  sectionLabel: '.set-group h3',
  switches: '.set-panel .switch__input',
  controls: '.set-panel :is(button,input,textarea)',
  alerts: '.set-panel [role=alert], .set-panel .field__error',
  fields: '.set-panel select',
  sidebar: '.sidebar',
  header: '.segmented',
  headerTab: '.segmented__tab',
  headerActions: '.sidebar__actions button',
  panel: '.sidebar__panel:not([hidden])',
  project: '.project__row',
  projectToggle: '.project__toggle',
  projectAvatar: '.project__toggle .badge',
  projectBranch: '.project__branch',
  projectBranchName: '.project__branch-name',
  projectTag: '.project__toggle .tag',
  projectName: '.project__name',
  counter: '.project__count',
  counterMark: '.project__count .state-mark',
  sections: '.project-section__head',
  heading: '.unused-by-source',
  list: '.project__sessions',
  newAction: '.unused-by-source',
  rowAction: '.project__row [data-new-session]',
  menu: '.context-menu',
  menuItem: '.context-menu__item',
  menuIcon: '.context-menu__icon',
  rename: '[data-rename]',
  collapse: '#collapse-projects',
  card: '.session-card',
  selectedClose: '.session-card[aria-current="true"] + .session-close',
  name: '.session-card__name',
  meta: '.session-card__app, .session-card__parts',
  metaProject: '.session-card__parts .session-card__project',
  mark: '.session-card__dot',
  group: '.session-group',
  empty: '.project__empty',
  hiddenHeading: '[data-section="Hidden"]',
  footer: '.sidebar__foot',
  footerActions: '.sidebar__foot button',
}

async function capture(run, name, design = false) {
  await evaluate(run, () => document.fonts.ready.then(() => true))

  await delay(190)
  const result = await evaluate(
    run,
    (elements) => {
      const captureNode = (element) => {
        const rect = element.getBoundingClientRect()
        const svg = element instanceof SVGSVGElement
        const symbol = svg && element.querySelector('use')?.getAttribute('href')
        const geometry = (node) => [
          node.localName,
          [...node.attributes].map((a) => [a.name, a.value]).sort(),
          [...node.children].map(geometry),
        ]
        const style = getComputedStyle(element)
        const before = getComputedStyle(element, '::before').content
        const after = getComputedStyle(element, '::after').content
        return {
          bounds: [rect.x, rect.y, rect.width, rect.height],
          geometry: svg
            ? [...(symbol ? document.querySelector(symbol) : element).children].map(geometry)
            : undefined,
          text: element.innerText?.trim().replace(/\s+/g, ' '),
          pseudoText: [before, after].filter((value) => !['none', 'normal', '""'].includes(value)),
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
          fontFeatures: style.fontVariantNumeric,
          size: style.fontSize,
          line: style.lineHeight,
          weight: style.fontWeight,
          opacity: style.opacity,
          textOverflow: style.textOverflow,
          whiteSpace: style.whiteSpace,
          scrollWidth: element.scrollWidth,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
          clientWidth: element.clientWidth,
          scrollTop: element.scrollTop,
          disabled: element.matches(':disabled'),
          invalid: element.getAttribute('aria-invalid'),
          outline: style.outline,
          outlineOffset: style.outlineOffset,
          hovered: element.matches(':hover'),
          focusVisible: element.matches(':focus-visible'),
        }
      }
      return {
        viewport: [innerWidth, innerHeight],
        screen: [screen.width, screen.height],
        dpr: devicePixelRatio,
        theme: document.documentElement.dataset.theme,
        locale: document.documentElement.lang,
        processingFonts: [...document.fonts].map((font) => [font.family, font.status]),
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        inputCapabilities: Object.fromEntries(
          [
            '(hover: hover)',
            '(hover: none)',
            '(any-hover: hover)',
            '(pointer: fine)',
            '(pointer: coarse)',
            '(pointer: none)',
            '(any-pointer: fine)',
            '(any-pointer: coarse)',
          ].map((query) => [query, matchMedia(query).matches]),
        ),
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
  await screenshot(run, name)
  console.log(name, result.viewport, result.dpr, result.content.sidebar[0]?.bounds)
}

async function screenshot(run, name) {
  const shot = await run.page.call('Page.captureScreenshot', { format: 'png', fromSurface: true })
  await fs.writeFile(path.join(artifacts, `${name}.png`), Buffer.from(shot.data, 'base64'))
}

const selectProjectView = '[data-testid="projects-header"]'
const selectSessionsView = `${selectProjectView} + button`
const appToggle = (id) => `[data-project-toggle="${id}"]`
const sessionRow = (id) => `[data-testid="chat-row-${id}"]`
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

async function selectViewWithMouse(run, selector) {
  const { x, y } = await evaluate(
    run,
    (css) => {
      const button = document.querySelector(css)
      if (!button?.getClientRects().length) throw new Error(`Missing visible control ${css}`)
      const bounds = button.getBoundingClientRect()
      return {
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height / 2,
      }
    },
    selector,
  )
  for (const type of ['mousePressed', 'mouseReleased']) {
    await run.page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
}

async function captureSidebarAtRest(run, name, design = false) {
  const pointer = await evaluate(run, () => ({ x: innerWidth - 1, y: innerHeight - 1 }))
  await run.page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pointer })
  await capture(run, name, design)
  const { headerTab } = evidence.measurements[name].content
  assert.ok(
    headerTab.length === 2 && headerTab.every((tab) => !tab.hovered && !tab.focusVisible),
    `${name} shows both sidebar view controls at rest`,
  )
}

async function captureDrawer(run, name, design = false) {
  await captureSidebarAtRest(run, name, design)
  const sidebar = (design ? designKeys : appKeys).sidebar
  const opacity = await evaluate(
    run,
    (selector) => {
      const drawer = document.querySelector(selector)
      const layer = drawer && Number(getComputedStyle(drawer).zIndex)
      if (!Number.isInteger(layer) || layer < 1 || !drawer.getClientRects().length) {
        throw new Error('Expected an open drawer in a positioned layer')
      }
      const underlay = document.createElement('div')
      underlay.id = 'visual-parity-drawer-underlay'
      Object.assign(underlay.style, {
        position: 'absolute',
        width: '100vw',
        height: '100vh',
        // Paint above the unrelated workspace and scrim, below the real drawer and its shadow.
        zIndex: String(layer - 1),
        backgroundColor: '#3b3e50',
        pointerEvents: 'none',
      })
      drawer.parentElement.append(underlay)
      const containingBlock = underlay.offsetParent
      const origin = containingBlock.getBoundingClientRect()
      underlay.style.left = `${-origin.left - containingBlock.clientLeft}px`
      underlay.style.top = `${-origin.top - containingBlock.clientTop}px`
      return [drawer.style.getPropertyValue('opacity'), drawer.style.getPropertyPriority('opacity')]
    },
    sidebar,
  )
  try {
    await capture(run, `${name}-shadow`, design)
    await evaluate(
      run,
      (selector) => document.querySelector(selector).style.setProperty('opacity', '0', 'important'),
      sidebar,
    )
    await screenshot(run, `${name}-underlay`)
  } finally {
    await evaluate(
      run,
      ({ selector, opacity }) => {
        document.querySelector(selector).style.setProperty('opacity', ...opacity)
        document.getElementById('visual-parity-drawer-underlay').remove()
      },
      { selector: sidebar, opacity },
    )
  }
}

async function behavior(run) {
  await chooseSessions(run)
  await click(run, '[data-testid="add-project-button"]')
  await retry(
    () => evaluate(run, () => Boolean(document.querySelector('dialog[open] #add-project-title'))),
    'Add Project dialog opens from Sessions',
  )
  evidence.behavior.addProjectFromSessions = true
  await nativeKey(run, 'Escape', 27)
  await retry(
    () => evaluate(run, () => !document.querySelector('dialog[open] #add-project-title')),
    'Add Project dialog closes on Escape',
  )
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
  await selectPlainShell(run)
  await openKeyboardMenu(run, emptyRow, '[data-testid="new-chat-agent-menu"]')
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
    // Terminate the owned Electron process through its existing process handle.
    run.child.kill('SIGKILL')
  }
  const exit = await Promise.race([run.exited, delay(4400, { timeout: true })])
  evidence.cleanup.push({ name: run.name, pid: run.child.pid, exit })
  await fs.writeFile(path.join(artifacts, `${run.name}-electron.log`), run.log)
}

function processSnapshot() {
  const command = [
    'Get-CimInstance Win32_Process',
    "Select-Object ProcessId,ParentProcessId,@{Name='CreationDate';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}},Name",
    'ConvertTo-Json -Compress',
  ].join(' | ')
  return JSON.parse(
    execFileSync('pwsh.exe', ['-NoProfile', '-Command', command], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  )
}

function spawnedProcesses(runs, observed) {
  const byPid = new Map(observed.map((item) => [item.ProcessId, item]))
  const children = new Set(
    runs.map(({ child, name, startedAt }) => {
      const root = byPid.get(child.pid)
      assert.ok(
        root?.ParentProcessId === process.pid &&
          root.Name === path.basename(electron) &&
          Date.parse(root.CreationDate) >= startedAt &&
          child.exitCode == null &&
          child.signalCode == null,
        `Cannot identify the ${name} Electron process ${child.pid} at teardown.`,
      )
      return root.ProcessId
    }),
  )
  while (true) {
    const size = children.size
    for (const item of observed) {
      if (!children.has(item.ParentProcessId)) continue
      const parent = byPid.get(item.ParentProcessId)
      // CreationDate uses a fixed UTC format, preserving sub-millisecond order.
      if (item.CreationDate >= parent.CreationDate) children.add(item.ProcessId)
    }
    if (children.size === size) return observed.filter((item) => children.has(item.ProcessId))
  }
}

async function openKeyboardMenu(app, trigger, menu) {
  await app.page.call('Page.bringToFront')
  await app.page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 600 })
  await evaluate(app, (selector) => document.querySelector(selector).focus(), trigger)
  await nativeKey(app, 'F10', 121, 8)
  await retry(
    () => evaluate(app, (selector) => Boolean(document.querySelector(selector)), `${menu} button`),
    `open ${menu} with Shift+F10`,
  )
}

async function selectPlainShell(app) {
  await click(app, sessionRow('shell'))
  await retry(
    () =>
      evaluate(
        app,
        (selector) =>
          document.querySelector(selector)?.getAttribute('aria-current') === 'true' &&
          Boolean(
            document.querySelector('[data-testid="terminal-view-shell"] .xterm')?.getClientRects()
              .length,
          ),
        sessionRow('shell'),
      ),
    'show the selected plain terminal behind the profile menu',
  )
}

async function captureKeyboardMenu(
  app,
  design,
  { name, appTrigger, appMenu, designTrigger, profile },
) {
  await openKeyboardMenu(app, appTrigger, appMenu)
  await referencePage(design, name)
  await design.page.call('Emulation.setFocusEmulationEnabled', { enabled: true })
  await nativeKey(design, 'Tab', 9)
  await evaluate(
    design,
    ({ selector, profile }) => {
      const trigger = document.querySelector(selector)
      const owner = trigger.closest('.project__row') ?? trigger
      owner.classList.add('is-menu-open')
      const menu = document.querySelector('.context-menu')
      const anchor = trigger.getBoundingClientRect()
      const { width, height } = menu.getBoundingClientRect()
      const left = profile ? anchor.right + 4 : anchor.left + 24
      menu.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`
      menu.style.top = `${Math.max(8, Math.min(anchor.bottom + 4, innerHeight - height - 8))}px`
      menu.querySelector('button').focus()
    },
    { selector: designTrigger, profile },
  )
  if (name === 'projects-project-menu') await verifyMenuSelection(app, 'beforeFirstCapture')
  await capture(app, `app-${name}`)
  await capture(design, `design-${name}`, true)
  const appContent = evidence.measurements[`app-${name}`].content
  const designContent = evidence.measurements[`design-${name}`].content
  assert.equal(appContent.menu.length, 1, name)
  assert.equal(designContent.menu.length, 1, name)
  assert.deepEqual(
    appContent.menuItem.map(({ text }) => text),
    designContent.menuItem.map(({ text }) => text),
    name,
  )
  assert.ok(appContent.menuItem[0].focusVisible && designContent.menuItem[0].focusVisible, name)
}

async function captureRename(app, design, view) {
  const name = `${view}-rename`
  await click(app, '[data-testid="session-context-menu"] [role="menuitem"]')
  await retry(
    () => evaluate(app, () => document.activeElement.matches('.nk-session-rename-input')),
    name,
  )
  await referencePage(design, name)
  await design.page.call('Emulation.setFocusEmulationEnabled', { enabled: true })
  await evaluate(
    design,
    (view) => document.querySelector(`#side-panel-${view} [data-rename]`).select(),
    view,
  )
  for (const [run, side] of [
    [app, 'app'],
    [design, 'design'],
  ]) {
    if (view === 'sessions') {
      assert.equal(
        await evaluate(run, () =>
          document
            .querySelector('[data-testid="hidden-sessions-heading"], [data-section="Hidden"]')
            .getAttribute('aria-expanded'),
        ),
        'true',
        `${side} Hidden section open during rename`,
      )
    }
    const selected = await evaluate(run, () => {
      const input = document.activeElement
      return input.value?.slice(input.selectionStart, input.selectionEnd)
    })
    assert.equal(selected, fixture[0].sessions[0].name, name)
    await capture(run, `${side}-${name}`, side === 'design')
  }
  evidence.behavior[name] = 'full name selected'
  await app.page.call('Page.bringToFront')
  await nativeKey(app, 'Escape', 27)
  await retry(
    () => evaluate(app, () => !document.querySelector('.nk-session-rename-input')),
    `cancel ${name} with Escape`,
  )
}

async function verifyMenuSelection(app, checkpoint) {
  const { id: projectId, sessions } = fixture.find((project) =>
    project.sessions.some((session) => session.selected),
  )
  const { id: chatId } = sessions.find((session) => session.selected)
  const db = new DatabaseSync(path.join(app.data, 'nekode.db'), { readOnly: true })
  let saved
  try {
    saved = db
      .prepare(
        "SELECT key, value FROM app_state WHERE key IN ('selection.projectId', 'selection.chatId')",
      )
      .all()
  } finally {
    db.close()
  }
  const actual = await evaluate(app, () => ({
    selectedRows: [...document.querySelectorAll('[data-chat-id][aria-current="true"]')].map(
      (row) => row.dataset.chatId,
    ),
    terminalViews: [...document.querySelectorAll('[data-testid^="terminal-view-"]')].map(
      (view) => ({
        id: view.dataset.testid,
        visible: view.getClientRects().length > 0,
        mounted: Boolean(view.querySelector('.xterm')),
      }),
    ),
    runningRows: [
      ...document.querySelectorAll('[data-chat-id]:has(.nk-session-status[data-status="running"])'),
    ].map((row) => row.dataset.chatId),
  }))
  const restored = Object.fromEntries(saved.map(({ key, value }) => [key, value]))
  evidence.behavior.menuFixtureSelection ??= {}
  evidence.behavior.menuFixtureSelection[checkpoint] = { restored, ...actual }
  assert.deepEqual(
    restored,
    { 'selection.projectId': projectId, 'selection.chatId': chatId },
    checkpoint,
  )
  assert.deepEqual(actual.selectedRows, [chatId], checkpoint)
  assert.deepEqual(actual.runningRows, [chatId], checkpoint)
  assert.deepEqual(
    actual.terminalViews,
    [{ id: `terminal-view-${chatId}`, visible: true, mounted: true }],
    checkpoint,
  )
}

async function captureMenus(app, design) {
  const projectMenu = '[data-testid="project-context-menu"]'
  const sessionMenu = '[data-testid="session-context-menu"]'
  await captureKeyboardMenu(app, design, {
    name: 'projects-project-menu',
    appTrigger: appToggle('four'),
    appMenu: projectMenu,
    designTrigger: '.project__toggle[aria-controls="four"]',
  })
  await nativeKey(app, 'Escape', 27)
  await captureKeyboardMenu(app, design, {
    name: 'projects-session-menu',
    appTrigger: sessionRow('working'),
    appMenu: sessionMenu,
    designTrigger: '[data-session="working"]',
  })
  await captureRename(app, design, 'projects')
  await chooseSessions(app)
  await click(app, '[data-testid="hidden-sessions-heading"]')
  await captureKeyboardMenu(app, design, {
    name: 'sessions-hidden-menu',
    appTrigger: sessionRow('shell'),
    appMenu: sessionMenu,
    designTrigger: '#hidden-list [data-session="shell"]',
  })
  await nativeKey(app, 'Escape', 27)
  await openKeyboardMenu(app, sessionRow('working'), sessionMenu)
  await captureRename(app, design, 'sessions')
  await click(app, selectProjectView)
  await captureProjectsBackgroundClick(app, design)

  const { id, profiles: menuProfiles } = fixture.find((project) => project.profiles)
  evidence.behavior.profiles = await evaluate(
    app,
    async ({ id, menuProfiles }) => {
      const selectedIds = []
      for (const profile of menuProfiles) {
        const { profiles } = await window.app.agentProfiles.put({ id: null, ...profile })
        selectedIds.push(profiles.find(({ name }) => name === profile.name).id)
      }
      await window.app.agentProfiles.selectionSet(id, { selectedIds, defaultId: null })
      const { profiles } = await window.app.agentProfiles.get(id)
      return profiles.map(({ name }) => name)
    },
    { id, menuProfiles },
  )
  assert.deepEqual(
    evidence.behavior.profiles,
    menuProfiles.map(({ name }) => name),
  )
  await selectPlainShell(app)
  await captureKeyboardMenu(app, design, {
    name: 'projects-row-menu-profiles',
    appTrigger: `[data-testid="project-row-${id}"] [data-testid="new-chat-button"]`,
    appMenu: '[data-testid="new-chat-agent-menu"]',
    designTrigger: `[data-new-session="${id}"]`,
    profile: true,
  })
  await nativeKey(app, 'Escape', 27)
}

async function captureProjectsBackgroundClick(app, design) {
  // The committed prototype dismisses menus when the pointer is over blank list space.
  await referencePage(design, 'projects')
  const blankPoint = { x: 48, y: 665 }
  for (const [run, side] of [
    [app, 'app'],
    [design, 'design'],
  ]) {
    assert.ok(
      await evaluate(
        run,
        ({ x, y }) => {
          const target = document.elementFromPoint(x, y)
          return target.closest('.nk-sidebar-list, #side-panel-projects') && !target.closest('li')
        },
        blankPoint,
      ),
      `${side} Projects blank area`,
    )
    for (const type of ['mousePressed', 'mouseReleased']) {
      await run.page.call('Input.dispatchMouseEvent', {
        type,
        ...blankPoint,
        button: 'right',
        clickCount: 1,
      })
    }
    await capture(run, `${side}-projects-background-menu`, side === 'design')
    assert.ok(
      await evaluate(run, () => !document.querySelector('[role="menu"], dialog[open]')),
      `${side} blank-area right-click leaves Projects without a menu or dialog`,
    )
  }
  evidence.behavior.projectBackgroundRightClickStaysClosed = true
  await app.page.call('Page.bringToFront')
  await click(app, '[data-testid="add-project-button"]')
  await retry(
    () => evaluate(app, () => Boolean(document.querySelector('dialog[open] #add-project-title'))),
    'Add Project dialog opens from the Projects header',
  )
  await nativeKey(app, 'Escape', 27)
  await retry(
    () => evaluate(app, () => !document.querySelector('dialog[open] #add-project-title')),
    'Add Project dialog closes on Escape before the next pair',
  )
  evidence.behavior.addProjectFromProjects = true
}

async function captureProjectsClose() {
  const name = 'projects-close-hover'
  const app = await openPopulatedProjects('close-hover')
  const design = await launch('close-hover-reference', true)
  await referencePage(design, 'projects', false)
  await resizeNative(design, width, height)
  const fixturePage = await fs.readFile(path.join(artifacts, `${name}.html`), 'utf8')
  await evaluate(
    design,
    (source) => {
      const pinned = new DOMParser().parseFromString(source, 'text/html')
      for (const selector of ['.main__tabs', '#panel-session']) {
        const node = pinned.querySelector(selector)
        if (!node) throw new Error(`Missing reference workspace: ${selector}`)
        document.getElementById('main').append(document.importNode(node, true))
      }
    },
    fixturePage,
  )

  const pair = [
    [app, appKeys, 'app'],
    [design, designKeys, 'design'],
  ]
  const hoverSelected = async (run, selectors, side) => {
    const selectedCard = `${selectors.card}[aria-current="true"]`
    await run.page.call('Page.bringToFront')
    const pointer = await evaluate(
      run,
      (selector) => {
        const row = document.querySelector(selector)?.getBoundingClientRect()
        if (!row?.height) throw new Error(`Missing visible selected session: ${selector}`)
        return { x: row.left + 38, y: row.top + row.height / 2 }
      },
      selectedCard,
    )
    await run.page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pointer })
    await retry(
      () =>
        evaluate(
          run,
          ({ selectedCard, selectedClose }) => {
            const button = [...document.querySelectorAll(selectedClose)].find(
              (node) => node.getClientRects().length,
            )
            return (
              document.querySelector(selectedCard)?.matches(':hover') &&
              button &&
              getComputedStyle(button).opacity === '1'
            )
          },
          { selectedCard, selectedClose: selectors.selectedClose },
        ),
      `${side} shows the selected session's Close action`,
    )
  }
  for (const [run, selectors, side] of pair) await hoverSelected(run, selectors, side)
  for (const [run, selectors, side] of pair) {
    await hoverSelected(run, selectors, side)
    const captureName = `${side}-${name}`
    await capture(run, captureName, side === 'design')
    const { card, selectedClose } = evidence.measurements[captureName].content
    assert.ok(
      card.some((row) => row.selection === 'true' && row.hovered),
      captureName,
    )
    assert.equal(selectedClose.length, 1, captureName)
    assert.equal(selectedClose[0].opacity, '1', captureName)
  }
}

async function openPopulatedProjects(profileName) {
  const app = await launch(profileName)
  await initialize(app, true)
  const selected = fixture
    .flatMap((project) => project.sessions)
    .find((session) => session.selected)
  await waitForStatus(app, selected.id, 'running')
  if (menus) await verifyMenuSelection(app, 'afterInitialize')
  await showProjectsFixture(app)
  if (menus) await verifyMenuSelection(app, 'afterShowProjectsFixture')
  await loadCollapsedProject(app, 4)
  if (menus) await verifyMenuSelection(app, 'afterLoadCollapsedProject')
  return app
}

function checkSettingsIcons(name) {
  const icons = (side) =>
    evidence.measurements[`${side}-${name}`].content.settingsIcons.map(({ geometry }) => geometry)
  const reference = icons('design')
  assert.ok(reference.length >= 9 && reference.every((shape) => shape.length))
  assert.deepEqual(icons('app'), reference, name + ' header and navigation SVG geometry')
}

async function captureSettingsScroll(app, design, name, suffix, targets, atEnd = false) {
  const caseName = `${name}-${suffix}`
  for (const [run, side, panelSelector, selectors] of [
    [app, 'app', appKeys.settingsPanel, targets.app],
    [design, 'design', designKeys.settingsPanel, targets.design],
  ]) {
    const scroll = await evaluate(
      run,
      (panelCss, targetCss, end) => {
        const panel = document.querySelector(panelCss)
        const elements = targetCss.map((css) => panel.querySelector(css))
        if (elements.some((element) => !element)) {
          throw new Error('Missing scroll targets: ' + targetCss.filter((_, i) => !elements[i]))
        }
        const panelBounds = panel.getBoundingClientRect()
        if (end) {
          panel.scrollTop = panel.scrollHeight
        } else {
          const bounds = elements.map((element) => element.getBoundingClientRect())
          const top = Math.min(...bounds.map((rect) => rect.top))
          const bottom = Math.max(...bounds.map((rect) => rect.bottom))
          panel.scrollTop += (top + bottom) / 2 - panelBounds.top - panel.clientHeight / 2
        }
        return {
          position: panel.scrollTop,
          distance: panel.scrollHeight - panel.clientHeight,
          targets: elements.map((element, index) => {
            const rect = element.getBoundingClientRect()
            return {
              selector: targetCss[index],
              visible:
                rect.height > 0 &&
                rect.width > 0 &&
                rect.top >= panelBounds.top - 1 &&
                rect.bottom <= panelBounds.top + panel.clientHeight + 1 &&
                rect.left >= panelBounds.left - 1 &&
                rect.right <= panelBounds.left + panel.clientWidth + 1,
            }
          }),
        }
      },
      panelSelector,
      selectors,
      atEnd,
    )
    assert.ok(scroll.position > 0 || scroll.distance === 0, `${caseName} ${side} scroll`)
    for (const target of scroll.targets) {
      assert.ok(target.visible, `${caseName} ${side} panel must show ${target.selector}`)
    }
    const sample = `${side}-${caseName}`
    await run.page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
    await capture(run, sample, run === design)
    evidence.measurements[sample].scroll = scroll
    await evaluate(run, (css) => (document.querySelector(css).scrollTop = 0), panelSelector)
  }
  if (suffix === 'scrolled-save') {
    const borders = (side) => {
      const { fields } = evidence.measurements[`${side}-${caseName}`].content
      assert.equal(fields.length, 4, caseName)
      assert.ok(
        fields.every((field) => !field.hovered),
        caseName,
      )
      return fields.map((field) => field.stroke)
    }
    assert.deepEqual(borders('app'), borders('design'), caseName)
  }
  evidence.regions[caseName] = 'dialog'
  evidence.cases.push(caseName)
}

async function setUsageModule(app, enabled) {
  const toggle = 'button[aria-labelledby="usage-module"]'
  await click(app, '#settings-tab-plugins')
  await retry(() => evaluate(app, (css) => Boolean(document.querySelector(css)), toggle), 'module')
  const current = await evaluate(
    app,
    (css) => document.querySelector(css).getAttribute('aria-checked') === 'true',
    toggle,
  )
  if (current !== enabled) await click(app, toggle)
  await retry(
    () =>
      evaluate(app, (on) => Boolean(document.querySelector('#settings-tab-usage')) === on, enabled),
    `usage module ${enabled ? 'on' : 'off'}`,
  )
}

async function captureSettings() {
  evidence.cases = []
  evidence.regions = {}
  const app = await openPopulatedProjects('settings')
  const design = await launch('static-reference', true)
  await referencePage(design, 'projects', false)
  await click(app, 'button[aria-label="App Settings"],button[aria-label="App settings"]')
  // Usage has a settings page only while its module is on (NEKODE-316).
  await setUsageModule(app, true)
  await click(app, '#settings-tab-general')
  await evaluate(app, () => document.querySelector('#app-theme').focus())
  await referencePage(design, 'settings-general')
  await evaluate(design, () => {
    document.querySelector('#settings').showModal()
    document.querySelector('.set-panel select').focus()
  })
  for (const w of [640, 641, 860, 861, 1280]) {
    const h = w === 1280 ? 800 : 640
    const name = `general-${w}x${h}`
    for (const [run, side] of [
      [app, 'app'],
      [design, 'design'],
    ]) {
      await resizeNative(run, w, h)
      await run.page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
      await delay(250)
      await capture(run, `${side}-${name}`, run === design)
      const current = evidence.measurements[`${side}-${name}`].content
      assert.equal(current.navigation.length, 1)
      assert.equal(current.tabs.length, 10)
      assert.equal(current.tabs[1].bounds[1] === current.tabs[0].bounds[1], w <= 640)
      assert.equal(current.fields[0].bounds[2] === 280, w > 860)
    }
    checkSettingsIcons(name)
    // Keep the original pair. Isolate the space taken by the app-only Files group.
    const offset = w <= 860 ? 144 : 116
    await evaluate(
      design,
      (px) => {
        document.querySelector('.set-group + .set-group').style.marginTop = px + 'px'
      },
      offset,
    )
    await capture(design, 'aligned-' + name, true)
    await evaluate(design, () => {
      document.querySelector('.set-group + .set-group').style.removeProperty('margin-top')
    })
    const branches = (side) =>
      evidence.measurements[side + '-' + name].content.sectionLabel.find(
        (heading) => heading.text === 'GIT BRANCHES',
      ).bounds
    assert.deepEqual(branches('app'), branches('aligned'), name + ' Git branches')
    if (w === 640 || w === 1280) {
      for (const [run, side] of [
        [app, 'app'],
        [design, 'design'],
      ]) {
        for (const section of ['Terminal', 'Session tiles', 'Action bar']) {
          await evaluate(
            run,
            (title) => {
              const heading = [...document.querySelectorAll('h3')].find(
                (node) => node.textContent === title,
              )
              heading.scrollIntoView({ block: 'start' })
            },
            section,
          )
          await capture(run, `${side}-${section.replace(' ', '-')}-${name}`, run === design)
        }
        await evaluate(run, () => {
          document.querySelector('#settings-panel-general, .set-panel').scrollTop = 0
        })
      }
    }
    evidence.regions[name] = 'dialog'
    evidence.cases.push(name)
    if (w === 640) {
      await evaluate(app, () => document.querySelector('.nk-settings-nav').focus())
      await nativeKey(app, 'ArrowLeft', 37)
      await retry(
        () =>
          evaluate(
            app,
            () =>
              document.querySelector('.nk-settings-navigation').getAttribute('aria-orientation') ===
                'horizontal' &&
              document.activeElement.matches('.nk-settings-nav[aria-selected="true"]:last-child') &&
              document.querySelector('.nk-settings-navigation').scrollLeft > 0,
          ),
        'horizontal wrap to Update',
      )
      await nativeKey(app, 'ArrowRight', 39)
      await retry(
        () =>
          evaluate(app, () =>
            document.activeElement.matches('.nk-settings-nav[aria-selected="true"]:first-child'),
          ),
        'wrap to General',
      )
      await evaluate(app, () => document.querySelector('#app-theme').focus())
      evidence.behavior.horizontalWrap = true
    }
  }
  const themes = await evaluate(app, () =>
    [...document.querySelector('#app-theme').options].map((option) => option.value),
  )
  for (const theme of [
    ...themes.filter((value) => value !== 'nekode-midnight'),
    'nekode-midnight',
  ]) {
    await evaluate(
      app,
      (value) => {
        const select = document.querySelector('#app-theme')
        select.value = value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      },
      theme,
    )
    await retry(
      () =>
        evaluate(
          app,
          (value) =>
            document.documentElement.dataset.theme === value &&
            document.querySelectorAll('.nk-settings-nav svg.lucide').length ===
              (value === 'nekode-midnight' ? 0 : 10),
          theme,
        ),
      'settings icons for ' + theme,
    )
    await click(app, '#settings-tab-resume')
    const sourceChevrons = await retry(
      () =>
        evaluate(app, () => {
          const selects = ['source-saved', 'source-project'].map((id) =>
            document.getElementById(id),
          )
          if (selects.some((select) => !(select instanceof HTMLSelectElement))) return false
          return selects.map((select) => Boolean(select.parentElement.querySelector('svg')))
        }),
      `work record selects for ${theme}`,
    )
    assert.deepEqual(sourceChevrons, Array(2).fill(theme === 'nekode-midnight'), theme)
    await click(app, '#settings-tab-general')
  }
  evidence.behavior.settingsThemes = themes
  const projectTabs = {
    'work-items': 'kanban',
    'work-record': 'workRecord',
    progress: 'taskProgress',
  }
  const pages = {
    settings: [
      'fonts',
      'fonts-invalid',
      'shortcuts',
      'dictation',
      'agents',
      'instructions',
      'records',
      'usage',
      'plugins',
      'update',
    ],
    project: ['shell', 'actions', 'work-items', 'work-record', 'progress', 'agents', 'plugins'],
  }
  for (const [prefix, keys] of Object.entries(pages)) {
    const project = prefix === 'project'
    if (project) {
      await setUsageModule(app, false)
      await click(app, '.nk-settings-shell header button')
      await click(app, '.nk-project-settings')
      await retry(
        () => evaluate(app, () => document.querySelectorAll('.nk-settings-nav').length === 7),
        'project plugin detected',
      )
    }
    for (const [w, h] of [
      [1280, 800],
      [640, 640],
    ]) {
      for (const run of [app, design]) await resizeNative(run, w, h)
      for (const key of keys) {
        const invalid = key === 'fonts-invalid'
        const tab = project
          ? (projectTabs[key] ?? key)
          : key === 'records'
            ? 'resume'
            : invalid
              ? 'fonts'
              : key
        const selector =
          !project && key === 'agents' ? '#app-settings-tab-agents' : '#settings-tab-' + tab
        const reference = prefix + '-' + key
        const name = reference + '-' + w + 'x' + h
        await referencePage(design, reference)
        if (key === 'fonts' || invalid) {
          // Mirror drawSize with the Midnight default and the static page's SVG fallback.
          await evaluate(design, () => {
            document
              .querySelector('.font-preview')
              .style.setProperty('--font-size-preview', '0.78rem')
          })
        }
        await evaluate(design, () => document.querySelector('#settings').showModal())
        if (!invalid) await click(app, selector)
        await retry(
          () =>
            evaluate(
              app,
              (css) => document.querySelector(css)?.getAttribute('aria-selected') === 'true',
              selector,
            ),
          name,
        )
        await delay(350)
        if (key === 'usage') {
          await click(app, 'button[aria-controls="usage-export"][aria-expanded="false"]')
          const output = await evaluate(app, () => {
            const input = document.querySelector('#usage-export-path')
            const choose = document.querySelector('button[aria-label="Choose output file"]')
            let opacity = 1
            for (let el = choose; el; el = el.parentElement) {
              opacity *= Number(getComputedStyle(el).opacity)
            }
            return { locked: input.disabled, enabled: !choose.disabled, opacity }
          })
          assert.deepEqual(output, { locked: true, enabled: true, opacity: 1 }, name)
          evidence.behavior[name] = output
          await evaluate(app, () => {
            document.querySelector('.nk-settings-shell [role=tabpanel]:not([hidden])').scrollTop = 0
          })
        }
        for (const [run, side] of [
          [app, 'app'],
          [design, 'design'],
        ]) {
          const nav = side === 'app' ? selector : '.set-tab[aria-selected="true"]'
          await run.page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
          await evaluate(
            run,
            (css) => {
              const item = document.querySelector(css)
              item.focus({ preventScroll: true })
              item.parentElement.scrollLeft = 0
              item.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            },
            nav,
          )
          if (invalid) {
            if (side === 'app') {
              await evaluate(app, () => document.querySelector('#terminal-text-font').select())
              await app.page.call('Input.insertText', { text: 'A,B' })
              await click(app, '.nk-settings-shell button[type=submit]')
              await retry(
                () =>
                  evaluate(
                    app,
                    () =>
                      document.querySelector('#terminal-text-font').getAttribute('aria-invalid') ===
                      'true',
                  ),
                'invalid font',
              )
            } else {
              await evaluate(design, () => {
                const input = document.querySelector('[aria-invalid=true]')
                input.focus()
                input.setSelectionRange(input.value.length, input.value.length)
              })
            }
          }
          if (key === 'actions') {
            const point = await evaluate(run, () => {
              const { x, y, width, height } = document
                .querySelector(
                  '.nk-settings-shell [role=tabpanel]:not([hidden]) button, .set-panel button',
                )
                .getBoundingClientRect()
              return { x: x + width / 2, y: y + height / 2 }
            })
            await run.page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
          }
          const fallback = run === design && (key === 'fonts' || invalid)
          const sample = (fallback ? 'fallback' : side) + '-' + name
          await capture(run, sample, run === design)
          const current = evidence.measurements[sample].content
          assert.equal(current.navigation.length, 1)
          assert.equal(current.tabs.length, project ? 7 : 10)
          assert.equal(current.tabs[1].bounds[1] === current.tabs[0].bounds[1], w <= 640)
          if (invalid) assert.ok(current.alerts.some((a) => a.text.includes('valid single font')))
          if (key === 'dictation' && run === app) {
            const note = await evaluate(
              run,
              () => document.querySelector('.nk-provider-note').innerText,
            )
            assert.equal(note.trim(), 'Local bridge integration using OpenWhispr desktop daemon')
          }
          if (key === 'actions')
            assert.ok(current.controls.some((c) => c.hovered && c.text.includes('Add action')))
          if (key === 'plugins' && !project) assert.ok(current.controls.some((c) => c.disabled))
        }
        if (key === 'fonts' || invalid) {
          // Compare matching font availability. Keep the SVG fallback as separate evidence.
          const font = pathToFileURL(
            path.join(repo, 'src/renderer/src/fonts/SymbolsNerdFontMono-Regular.ttf'),
          ).href
          await evaluate(
            design,
            async (url) => {
              const face = new FontFace('Symbols Nerd Font Mono', 'url("' + url + '")')
              document.fonts.add(await face.load())
              const preview = document.querySelector('.font-preview')
              preview.style.setProperty(
                '--font-preview',
                '"Recursive Mono Casual", "Symbols Nerd Font Mono", Consolas, "Courier New", monospace',
              )
              preview.querySelector('.font-preview__glyphs').textContent =
                '\ue70f \uf07b \ue0a0 \uf017'
            },
            font,
          )
          await capture(design, 'design-' + name, true)
          const lines = (side) =>
            evidence.measurements[side + '-' + name].content.previewLines.map(
              ({ text, color, size }) => ({ text, color, size }),
            )
          assert.equal(lines('app').length, 2)
          assert.deepEqual(lines('app'), lines('design'), name + ' preview')
        }
        checkSettingsIcons(name)
        if (key === 'instructions') {
          // Keep the original pair. Isolate the two approved text differences.
          const notes = await evaluate(app, () => {
            const stop = document.querySelector('.nk-instruction-stop')
            const start = [...document.querySelectorAll('.nk-instructions p')].find(
              (p) => p.textContent === 'No project uses a Kanban board yet.',
            )
            return [start.textContent, stop.textContent]
          })
          assert.match(notes[1], /Escape for OpenCode, Ctrl\+C otherwise/)
          await evaluate(
            design,
            ([start, stop]) => {
              const note = document.createElement('p')
              note.textContent = start
              document.querySelector('.set-panel .set-preview').after(note)
              document.querySelector('.set-panel .set-note span').textContent = stop
            },
            notes,
          )
          await capture(design, `aligned-${name}`, true)
          for (const [run, side] of [
            [app, 'app'],
            [design, 'design'],
          ]) {
            await evaluate(run, () => {
              const panel = document
                .querySelector('.nk-instructions, .set-page')
                .closest('[role=tabpanel], .set-panel')
              panel.scrollTop = panel.scrollHeight
            })
            await capture(run, `end-${side}-${name}`, run === design)
            await evaluate(run, () => {
              document
                .querySelector('.nk-instructions, .set-page')
                .closest('[role=tabpanel], .set-panel').scrollTop = 0
            })
          }
        }
        if (key === 'usage') {
          const offset = w === 640 ? 32 : 16
          await evaluate(
            design,
            (px) => {
              document.querySelector('.set-panel form.set-box').style.marginTop = px + 'px'
            },
            offset,
          )
          await capture(design, 'aligned-' + name, true)
          const choose = (side) =>
            evidence.measurements[side + '-' + name].content.controls.find(
              (control) => control.text === 'Choose',
            ).bounds
          assert.deepEqual(choose('app'), choose('aligned'), name + ' export picker')
        }
        if (project && key === 'plugins') {
          // Measure the scrollbar effect of the declined project-plugins.app-off note.
          await evaluate(design, () => document.querySelector('.set-panel .set-note').remove())
          await capture(design, 'aligned-' + name, true)
          const controls = (side) => evidence.measurements[side + '-' + name].content.controls
          assert.deepEqual(
            controls('app').map((item) => item.bounds),
            controls('aligned').map((item) => item.bounds),
            name + ' greeting and save',
          )
        }
        const scroll = await evaluate(app, () => {
          const panel = document.querySelector('.nk-settings-shell [role=tabpanel]:not([hidden])')
          const start = panel.scrollTop
          const distance = panel.scrollHeight - panel.clientHeight
          panel.scrollTop = panel.scrollHeight
          const end = panel.scrollTop
          const last = [
            ...panel.querySelectorAll(
              'button:enabled,input:enabled,select:enabled,textarea:enabled',
            ),
          ]
            .filter((element) => element.getClientRects().length)
            .at(-1)
          const top = panel.getBoundingClientRect().top
          const visible =
            !last ||
            (last.getBoundingClientRect().top >= top - 1 &&
              last.getBoundingClientRect().bottom <= top + panel.clientHeight + 1)
          panel.scrollTop = start
          return { distance, end, visible }
        })
        evidence.measurements['app-' + name].scroll = scroll
        assert.ok(
          Math.abs(scroll.distance - scroll.end) <= 1 && scroll.visible,
          name + ' scroll end',
        )
        if (key === 'work-record') {
          const manage = (side) =>
            evidence.measurements[side + '-' + name].content.controls.find(
              (control) => control.text === 'Manage sources',
            ).bounds
          assert.deepEqual(manage('app'), manage('design'), name + ' source management')
        }
        if (key === 'actions') {
          assert.ok(
            await evaluate(app, () =>
              document
                .querySelector('.nk-settings-shell')
                .innerText.includes('No actions. Add one to get a button in the toolbar.'),
            ),
          )
        }
        evidence.regions[name] = 'dialog'
        evidence.cases.push(name)
        if (key === 'usage') {
          // Keep the original reference for this pair as well.
          await evaluate(design, () => {
            document.querySelector('.set-panel form.set-box').style.marginTop = ''
          })
          await captureSettingsScroll(
            app,
            design,
            name,
            'scrolled-export',
            {
              app: [
                'button[aria-label="Choose output file"]:enabled',
                'button[aria-labelledby="usage-export-replace"]:disabled .nk-settings-switch-track',
                'button[aria-label="Save export settings"]:enabled',
                'button[aria-controls="usage-adapters"][aria-expanded="false"]',
              ],
              design: [
                'form .set-inline > button:enabled',
                'form [role="switch"]:disabled',
                'form .set-foot button:enabled',
                '.usage-fold',
              ],
            },
            true,
          )
        }
        if (key === 'dictation') {
          await captureSettingsScroll(app, design, name, 'scrolled-post-processing', {
            app: ['#dictation-post-processing-level:disabled'],
            design: ['.set-group:has(.set-select select:disabled) select:disabled'],
          })
          await captureSettingsScroll(app, design, name, 'scrolled-dictionary', {
            app: ['.nk-dictionary h3', '.nk-dictionary-empty'],
            design: ['.dictation-head h3', '.dictation-empty'],
          })
        }
        if (project && key === 'plugins' && w === 640) {
          // Reload the source so the raw scrolled pair includes the app-off note.
          await referencePage(design, reference)
          await evaluate(design, () => {
            document.querySelector('#settings').showModal()
            const tab = document.querySelector('.set-tab[aria-selected="true"]')
            tab.focus({ preventScroll: true })
            tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          })
          await captureSettingsScroll(
            app,
            design,
            name,
            'scrolled-save',
            {
              app: ['.nk-settings-shell button[type="submit"]:enabled'],
              design: ['.set-foot button:enabled'],
            },
            true,
          )
        }
      }
    }
  }
  // Match the source's Auto selection after the captures that keep the seeded project colour.
  await click(app, '#settings-tab-shell')
  await retry(
    () =>
      evaluate(app, () => document.querySelector('[data-testid="project-color-auto"]') !== null),
    'project colour controls',
  )
  await click(app, '[data-testid="project-color-auto"] + span')
  await retry(
    () => evaluate(app, () => document.querySelector('[data-testid="project-color-auto"]').checked),
    'Auto project colour saved',
  )
  for (const [w, h] of [
    [1280, 800],
    [640, 640],
  ]) {
    for (const run of [app, design]) await resizeNative(run, w, h)
    await referencePage(design, 'project-shell')
    await evaluate(design, () => {
      // Auto resolves the fixture project "four" to yellow in project-avatar.ts.
      document.querySelector('#settings-mark .set-badge').dataset.hue = 'yellow'
      document.querySelector('#settings').showModal()
    })
    for (const [run, tab] of [
      [app, '#settings-tab-shell'],
      [design, '.set-tab[aria-selected="true"]'],
    ]) {
      await evaluate(run, (css) => document.querySelector(css).focus({ preventScroll: true }), tab)
    }
    const name = `project-shell-${w}x${h}`
    await captureSettingsScroll(app, design, name, 'scrolled-appearance', {
      app: [
        '[aria-label="Appearance"] h3',
        '.nk-shell-colors [role="radiogroup"]:has([data-testid="project-color-auto"]:checked)',
      ],
      design: [
        '.set-group:has(.set-colors) h3',
        '.set-colors:has(label:first-child input:checked)',
      ],
    })
    await captureSettingsScroll(
      app,
      design,
      name,
      'scrolled-branches',
      {
        app: [
          '[aria-label="Git branches"] h3',
          '[data-testid="settings-main-branches-save"]:enabled',
        ],
        design: [
          '.set-group:last-child h3',
          '.set-group:last-child .set-foot button:last-child:enabled',
        ],
      },
      true,
    )
  }
  // Removing the seeded chat stops its terminal before Browser.close can trigger the quit prompt.
  const selected = fixture
    .flatMap((project) => project.sessions)
    .find((session) => session.selected)
  await evaluate(app, (id) => window.app.chats.remove(id), selected.id)
}

async function captureBaseline() {
  const app = await openPopulatedProjects('populated')
  const design = await launch('static-reference', true)
  await referencePage(design, 'projects', false)
  await resizeNative(design, width, height)
  if (menus) return captureMenus(app, design)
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
  await selectViewWithMouse(app, selectProjectView)
  await referencePage(design, 'projects')
  await capture(design, 'design-drawer-closed-900x640', true)
  await referencePage(design, 'projects-drawer')
  await captureDrawer(app, 'app-projects-900x640')
  await captureDrawer(design, 'design-projects-900x640', true)
  await selectViewWithMouse(app, selectSessionsView)
  await referencePage(design, 'sessions-hidden-drawer')
  await captureDrawer(app, 'app-sessions-hidden-900x640')
  await captureDrawer(design, 'design-sessions-hidden-900x640', true)
  await resizeNative(app, 960, 640)
  await resizeNative(design, 960, 640)
  await captureSidebarAtRest(app, 'app-sessions-hidden-960x640')
  await referencePage(design, 'sessions-hidden')
  await captureSidebarAtRest(design, 'design-sessions-hidden-960x640', true)
  await selectViewWithMouse(app, selectProjectView)
  await referencePage(design, 'projects')
  await captureSidebarAtRest(app, 'app-projects-960x640')
  await captureSidebarAtRest(design, 'design-projects-960x640', true)
  evidence.behavior.narrowRestFocus = true
  evidence.behavior.narrowRestHover = true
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
  await referencePage(design, 'projects-row-menu')
  await nativeKey(design, 'Tab', 9)
  const menuFocus = await evaluate(design, () => {
    const trigger = document.querySelector('[data-new-session="empty"]')
    const menu = document.getElementById('new-chat-menu')
    const anchor = trigger.getBoundingClientRect()
    const box = menu.getBoundingClientRect()
    const margin = 8
    trigger.closest('.project__row').classList.add('is-menu-open')
    menu.style.left = `${Math.max(margin, Math.min(anchor.right + 4, innerWidth - box.width - margin))}px`
    menu.style.top = `${Math.max(margin, Math.min(anchor.bottom + 4, innerHeight - box.height - margin))}px`
    const item = menu.querySelector('[data-profile-action="choose"]')
    item.focus()
    return item.matches(':focus-visible')
  })
  assert.equal(menuFocus, true, 'static reference AI profile menu action focus')
  await capture(design, 'design-projects-row-menu', true)
  await captureProjectsClose()
}

async function capturePair(app, design, name, reference = name) {
  await referencePage(design, reference)
  await capture(app, `app-${name}`)
  await capture(design, `design-${name}`, true)
}

function waitForStatus(app, id, status) {
  return retry(
    () =>
      evaluate(
        app,
        (selector) => Boolean(document.querySelector(selector)),
        `${sessionRow(id)} .nk-session-status[data-status="${status}"]`,
      ),
    `terminal ${id} reports ${status}`,
  )
}

async function captureWaiting(design) {
  const app = await launch('terminal-attention')
  await initialize(app, true)
  await showProjectsFixture(app)
  await loadCollapsedProject(app, 4)
  const sessions = fixture.flatMap((project) => project.sessions)
  const waiting = sessions.find((session) => session.liveState === 'waiting')
  const selected = sessions.find((session) => session.selected)
  assert.ok(waiting && selected && waiting.id !== selected.id, 'live attention fixture')
  await click(app, sessionRow(waiting.id))
  await waitForStatus(app, waiting.id, 'running')
  // The inactive terminal delivers the notification through the same parser as an AI agent.
  await evaluate(
    app,
    (chatId) =>
      window.app.terminals.write(
        chatId,
        "Start-Sleep -Seconds 2; [Console]::Write([char]27 + ']9;Waiting for input' + [char]7)\r",
      ),
    waiting.id,
  )
  await click(app, sessionRow(selected.id))
  await waitForStatus(app, selected.id, 'running')
  await waitForStatus(app, waiting.id, 'waiting')
  evidence.behavior.liveTerminalWaiting = true
  await capturePair(app, design, 'projects-waiting')
  await chooseSessions(app)
  await capturePair(app, design, 'sessions-waiting')
}

async function captureFailed(design) {
  const projects = fixture.map((project) => ({
    ...project,
    missingDirectory: project.sessions.some((session) => session.failToStart),
  }))
  const failed = projects.find((project) => project.missingDirectory)
  const selected = fixture
    .flatMap((project) => project.sessions)
    .find((session) => session.selected)
  assert.ok(failed && selected, 'failed terminal fixture')
  const { id } = failed.sessions.find((session) => session.failToStart)
  const app = await launch('terminal-failure')
  await initialize(app, true, projects)
  await showProjectsFixture(app)
  await click(app, appToggle(failed.id))
  await retry(
    () => evaluate(app, (selector) => Boolean(document.querySelector(selector)), sessionRow(id)),
    'terminal with an absent local working directory is listed',
  )
  await click(app, sessionRow(id))
  await waitForStatus(app, id, 'failed')
  await click(app, appToggle(failed.id))
  await click(app, sessionRow(selected.id))
  await waitForStatus(app, selected.id, 'running')
  await capturePair(app, design, 'projects-failed')
  await chooseSessions(app)
  await waitForStatus(app, id, 'failed')
  await capturePair(app, design, 'sessions-failed')
  evidence.behavior.liveTerminalFailure = true
}

async function captureWorktrees(design) {
  const source = fixture.find((project) => project.worktreeBranches)
  assert.ok(source, 'Git worktree fixture')
  const projects = fixture.map((project) =>
    project === source
      ? { ...project, branch: 'main', worktrees: source.worktreeBranches }
      : project,
  )
  const app = await launch('linked-worktrees')
  await initialize(app, true, projects)
  await showProjectsFixture(app)
  await loadCollapsedProject(app, 4)
  const worktreeSessions = source.sessions.filter((session) => session.worktree)
  // Select the restored chat last, so it remains the current row in the pair.
  for (const session of worktreeSessions) {
    const cwd = app.worktrees.get(session.worktree)
    assert.ok(cwd, `isolated worktree for ${session.id}`)
    await click(app, sessionRow(session.id))
    await waitForStatus(app, session.id, 'running')
    await evaluate(
      app,
      (id, command) => window.app.terminals.write(id, command),
      session.id,
      `Set-Location -LiteralPath '${cwd.replaceAll("'", "''")}'\r`,
    )
    await retry(
      () =>
        evaluate(
          app,
          (id, branch) =>
            document.querySelector(`[data-project-toggle="${id}"] .nk-project-branch-name`)
              ?.textContent === branch,
          source.id,
          session.worktree,
        ),
      `OSC 7 reports the linked worktree branch ${session.worktree}`,
    )
  }
  await retry(
    () =>
      evaluate(app, () => document.querySelector('.nk-project-branch-more')?.textContent === '+1'),
    'a second linked branch is counted in Projects',
  )
  await capturePair(app, design, 'projects-worktrees')
  evidence.behavior.linkedWorktreeBranches = source.worktreeBranches
}

async function captureTags(design) {
  const app = await launch('connection-tags')
  const sshPort = await findLoopbackPort()
  const locations = {
    SSH: `ssh://fixture@127.0.0.1:${sshPort}/home/fixture/project`,
    WSL: `\\\\wsl.localhost\\${path.basename(profiles)}\\home\\fixture\\project`,
  }
  const projects = fixture.map((project) => ({
    ...project,
    location: locations[project.connection],
    sessions: project.connectionSession
      ? [...project.sessions, project.connectionSession]
      : project.sessions,
  }))
  await initialize(app, true, projects)
  for (const project of projects.filter((item) => item.location)) {
    await click(app, appToggle(project.id))
    await retry(
      () =>
        evaluate(
          app,
          (selector) => Boolean(document.querySelector(selector)),
          sessionRow(project.sessions[0].id),
        ),
      `loaded stored ${project.connection} session without opening a terminal`,
    )
    await click(app, appToggle(project.id))
  }
  await capturePair(app, design, 'projects-tags')
  await chooseSessions(app)
  await retry(
    () =>
      evaluate(app, () =>
        ['SSH', 'WSL'].every((kind) =>
          document.querySelector(`.nk-session-env-badge[data-kind="${kind}"]`),
        ),
      ),
    'SSH and WSL tags in Sessions',
  )
  await capturePair(app, design, 'sessions-tags')
  evidence.behavior.connectionTags = ['SSH', 'WSL']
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
    branch: project.localBranch,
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
  for (const viewport of ['sessions-long-box', 'sessions-long-box-960x640']) {
    for (const side of ['app', 'design']) {
      const { meta, metaProject } = evidence.measurements[`${side}-${viewport}`].content
      assert.equal(meta.length, metaProject.length, `${side} ${viewport} metadata rows`)
      for (const [index, project] of metaProject.entries()) {
        assert.ok(
          project.bounds[2] <= meta[index].bounds[2] / 2 + 0.01,
          `${side} ${viewport} project width`,
        )
      }
      assert.ok(
        metaProject.some(
          (project) =>
            project.scrollWidth > project.clientWidth && project.textOverflow === 'ellipsis',
        ),
        `${side} ${viewport} ellipsis on a long project name`,
      )
    }
  }
  evidence.behavior.midnightProjectNameCap = true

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
  await click(hidden, selectProjectView)
  const branch = allHiddenFixture.find((project) => project.branch !== undefined)?.branch
  assert.ok(branch, 'local branch fixture')
  await retry(
    () =>
      evaluate(
        hidden,
        (name) => document.querySelector('.nk-project-branch-name')?.textContent === name,
        branch,
      ),
    'local Git branch displayed in Projects',
  )
  await capturePair(hidden, design, 'projects-local-branch')
  for (const side of ['app', 'design']) {
    const { projectBranchName } = evidence.measurements[`${side}-projects-local-branch`].content
    assert.equal(projectBranchName.length, 1, `${side} local branch line count`)
    const [branchName] = projectBranchName
    assert.equal(
      branchName.text || JSON.parse(branchName.pseudoText[0]),
      branch,
      `${side} branch text`,
    )
    assert.ok(
      branchName.scrollWidth > branchName.clientWidth && branchName.textOverflow === 'ellipsis',
      `${side} ellipsis on a long local branch name`,
    )
  }
  evidence.behavior.localBranch = branch
  await captureWaiting(design)
  await captureFailed(design)
  await captureWorktrees(design)
  await captureTags(design)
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
  if (settings) await captureSettings()
  else await (extended ? captureExtended() : captureBaseline())
} catch (error) {
  evidence.error = error.stack
  failure = error
} finally {
  try {
    let observed
    try {
      observed = spawnedProcesses(windows, processSnapshot())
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
