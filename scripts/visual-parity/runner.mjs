// What the Linux and Windows captures of tasks.mjs and panels.mjs share: isolated Electron
// processes, input over CDP, pictures with measurements, the comparison and the teardown.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { comparePng } from './tasks/pixels.mjs'
import { writeReferencePage } from './tasks/reference.mjs'

export const writeJson = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2))

/** `plugins` names the folders that a new profile gets, by plugin id. */
export async function createRunner({ script, prefix, plugins }) {
  const repo = process.cwd()
  const scripts = path.dirname(fileURLToPath(import.meta.url))
  const [exportRoot, runName, ...flags] = process.argv.slice(2)
  const only = flags.find((flag) => flag.startsWith('--only='))?.slice('--only='.length)
  const size = flags.find((flag) => /^--size=\d+x\d+$/.test(flag))?.slice('--size='.length)
  if (
    !exportRoot ||
    !/^[a-z0-9][a-z0-9-]*$/.test(runName ?? '') ||
    flags.length !== Number(Boolean(only)) + Number(Boolean(size))
  )
    throw new Error(
      `Run from the NeKode root: node scripts/visual-parity/${script} <export-root> <new-run-name> [--only=<text>] [--size=<width>x<height>]`,
    )
  if (process.platform === 'linux' && !process.env.DISPLAY)
    throw new Error('Set DISPLAY to an isolated X server such as Xvfb.')

  const electron = path.join(
    repo,
    'node_modules/electron/dist',
    process.platform === 'win32' ? 'electron.exe' : 'electron',
  )
  await fs.access(path.join(repo, 'out', 'main', 'index.js'))
  const artifacts = path.join(repo, 'tmp', 'visual-parity', runName)
  await fs.mkdir(path.dirname(artifacts), { recursive: true })
  await fs.mkdir(artifacts)
  const referenceHtml = path.join(artifacts, 'reference.html')
  await writeReferencePage(exportRoot, referenceHtml)

  const tempRoot = await fs.realpath(os.tmpdir())
  const profilePrefix = prefix
  const profiles = await fs.mkdtemp(path.join(tempRoot, profilePrefix))
  const env = { ...process.env, TZ: 'UTC', LC_ALL: 'en_US.UTF-8', LANGUAGE: 'en_US' }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'WAYLAND_DISPLAY']) delete env[key]
  // For a Linux checkout whose chrome-sandbox is not owned by root. Off unless asked for.
  const noSandbox = process.env.VISUAL_PARITY_NO_SANDBOX === '1'
  const started = []
  const evidence = {
    platform: process.platform,
    sandbox: !noSandbox,
    cases: {},
    measurements: {},
    errors: [],
    cleanup: [],
  }

  async function retry(query, label) {
    let latest
    for (let i = 0; i < 200; i++) {
      try {
        const result = await query()
        if (result) return result
      } catch (error) {
        latest = error
      }
      await delay(100)
    }
    throw new Error(`${label}: ${latest?.message ?? 'condition not met'}`)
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
      pending.get(message.id)?.(message)
    })
    const call = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++next
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`${method} timeout`))
        }, 8000)
        pending.set(id, ({ error, result }) => {
          clearTimeout(timer)
          pending.delete(id)
          if (error) reject(new Error(error.message))
          else resolve(result)
        })
        socket.send(JSON.stringify({ id, method, params }))
      })
    return { call, close: () => socket.close() }
  }

  const freePort = () =>
    new Promise((resolve, reject) => {
      const server = net.createServer()
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address()
        server.close(() => resolve(port))
      })
    })

  async function launch(name, [width, height], { reference = false, seeded = false } = {}) {
    const port = await freePort()
    const data = path.join(profiles, name)
    if (!seeded) await fs.mkdir(data)
    if (!reference && !seeded)
      for (const [id, source] of Object.entries(plugins))
        await fs.cp(source, path.join(data, 'plugins', id), { recursive: true })
    const child = spawn(
      electron,
      [
        reference ? path.join(scripts, 'reference.cjs') : '.',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${data}`,
        '--lang=en-US',
        // Gray text edges on both sides: color edges depend on which layer the text is in.
        '--disable-lcd-text',
        '--disable-prefer-compositing-to-lcd-text',
        '--force-device-scale-factor=1',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []),
        ...(noSandbox ? ['--no-sandbox'] : []),
      ],
      {
        cwd: repo,
        env: { ...env, NEKODE_USER_DATA: data, NEKODE_VISUAL_REFERENCE_HTML: referenceHtml },
        stdio: ['ignore', 'pipe', 'pipe'],
        // An own process group, so stop() also reaches helpers that outlive the window.
        detached: process.platform === 'linux',
      },
    )
    const run = { child, data, name, log: '' }
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        run.log = (run.log + chunk).slice(-8000)
      })
    run.exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
      child.once('error', (error) => resolve({ error: error.message }))
    })
    started.push(run)
    const endpoint = `http://127.0.0.1:${port}/json`
    const version = await retry(
      async () => (await fetch(`${endpoint}/version`)).json(),
      `${name} browser`,
    )
    run.browser = await connection(version.webSocketDebuggerUrl)
    const target = await retry(
      async () =>
        (await (await fetch(`${endpoint}/list`)).json()).find(({ type }) => type === 'page'),
      `${name} page`,
    )
    run.page = await connection(target.webSocketDebuggerUrl)
    await run.page.call('Page.enable')
    // Several windows run at once, and only one of them can have the real focus.
    await run.page.call('Emulation.setFocusEmulationEnabled', { enabled: true })
    await run.page.call('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    })
    await resize(run, [width, height])
    return run
  }

  const resize = (run, [width, height]) =>
    run.page.call('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })

  async function evaluate(run, fn, ...args) {
    const { result, exceptionDetails } = await run.page.call('Runtime.evaluate', {
      // The API of the app rejects with a plain object; only its message says what failed.
      expression: `${visible};(async () => (${fn.toString()})(...${JSON.stringify(args)}))()
        .catch((error) => { throw error instanceof Error ? error : new Error(error?.message) })`,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }

  async function stop(run) {
    run.page?.close()
    try {
      await run.browser?.call('Browser.close')
    } catch (error) {
      run.log += `\nBrowser.close: ${error.message}`
    }
    run.browser?.close()
    const late = await Promise.race([run.exited.then(() => false), delay(5000, true)])
    if (late && run.child.exitCode === null && run.child.signalCode === null)
      run.child.kill('SIGKILL')
    const exit = await Promise.race([run.exited, delay(5000, { timeout: true })])
    if (process.platform === 'linux' && run.child.pid)
      try {
        process.kill(-run.child.pid, 'SIGKILL')
      } catch (error) {
        // ESRCH: nothing of the group is left.
        if (error.code !== 'ESRCH') throw error
      }
    evidence.cleanup.push({ name: run.name, pid: run.child.pid, exit })
    started.splice(started.indexOf(run), 1)
    await fs.writeFile(path.join(artifacts, `${run.name}-electron.log`), run.log)
  }

  /** The first visible match: boards of other projects stay mounted and hidden. */
  const visible = `window.visible ??= (query) =>
  [...document.querySelectorAll(query)].find((element) => element.getClientRects().length)`

  /** What a case may do in the app and, for hover and focus, in the reference. */
  function driver(run) {
    const wait = (selector) =>
      retry(
        () => evaluate(run, (query) => Boolean(window.visible(query)), selector),
        `${run.name}: ${selector}`,
      )
    const point = async (selector) => {
      await wait(selector)
      return evaluate(
        run,
        (query) => {
          const element = window.visible(query)
          element.scrollIntoView({ block: 'nearest' })
          const { x, y, width, height } = element.getBoundingClientRect()
          return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
        },
        selector,
      )
    }
    const mouse = (type, at, extra = {}) =>
      run.page.call('Input.dispatchMouseEvent', { type, ...at, ...extra })
    const press = async (selector, button) => {
      const at = await point(selector)
      await mouse('mouseMoved', at)
      await mouse('mousePressed', at, { button, clickCount: 1 })
      await mouse('mouseReleased', at, { button, clickCount: 1 })
    }
    return {
      wait,
      click: (selector) => press(selector, 'left'),
      menu: (selector) => press(selector, 'right'),
      // Again when the page moved, or when another window of this run took the pointer.
      hover: (selector) =>
        retry(async () => {
          await mouse('mouseMoved', await point(selector))
          await delay(150)
          return evaluate(run, (query) => window.visible(query).matches(':hover'), selector)
        }, `${run.name}: hover ${selector}`),
      rest: () => mouse('mouseMoved', { x: 2, y: 2 }),
      gone: (selector) =>
        retry(
          () => evaluate(run, (query) => !window.visible(query), selector),
          `${run.name}: no ${selector}`,
        ),
      focus: async (selector) => {
        await wait(selector)
        // A key press first, so that the focus counts as keyboard focus in both pages.
        for (const type of ['keyDown', 'keyUp'])
          await run.page.call('Input.dispatchKeyEvent', {
            type,
            key: 'Shift',
            code: 'ShiftLeft',
            windowsVirtualKeyCode: 16,
          })
        await retry(async () => {
          await evaluate(run, (query) => window.visible(query).focus(), selector)
          await delay(150)
          return evaluate(run, (query) => window.visible(query).matches(':focus-visible'), selector)
        }, `${run.name}: focus ${selector}`)
      },
      key: async (key, code, windowsVirtualKeyCode) => {
        for (const type of ['keyDown', 'keyUp'])
          await run.page.call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode })
      },
      resize: (viewport) => resize(run, viewport),
      blur: () => evaluate(run, () => document.activeElement?.blur()),
      text: (selector) =>
        evaluate(run, (query) => window.visible(query).textContent.trim(), selector),
      type: (text) => run.page.call('Input.insertText', { text }),
      bounds: (selector) =>
        evaluate(
          run,
          (query) => {
            const { x, y, width, height } = window.visible(query).getBoundingClientRect()
            return { x, y, width, height }
          },
          selector,
        ),
      evaluate: (fn, ...args) => evaluate(run, fn, ...args),
    }
  }

  /** Computed values of every element in the compared region that has own text, an icon or a box. */
  function measure(selector) {
    const root = window.visible(selector)
    const origin = root.getBoundingClientRect()
    return [root, ...root.querySelectorAll('*')]
      .filter((element) => element.getClientRects().length && !element.closest('svg *'))
      .map((element) => {
        const style = getComputedStyle(element)
        const text = [...element.childNodes]
          .filter(({ nodeType }) => nodeType === 3)
          .map(({ data }) => data.trim())
          .join(' ')
          .trim()
        const box =
          style.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
          Number.parseFloat(style.borderTopWidth) > 0
        if (!text && !box && !element.matches('svg, input, select, textarea') && element !== root)
          return null
        const rect = element.getBoundingClientRect()
        return {
          element: element.localName,
          text: text.slice(0, 80) || undefined,
          bounds: [
            element === root ? rect.x : rect.x - origin.x,
            element === root ? rect.y : rect.y - origin.y,
            rect.width,
            rect.height,
          ].map((value) => Math.round(value * 100) / 100),
          font: `${style.fontWeight} ${style.fontSize}/${style.lineHeight} ${style.letterSpacing} ${style.fontFamily.split(',')[0]}`,
          color: style.color,
          background: style.backgroundColor,
          border: `${style.borderTopWidth} ${style.borderTopColor}`,
          radius: style.borderRadius,
          opacity: style.opacity,
        }
      })
      .filter(Boolean)
  }

  const clip = ({ x, y, width, height }) => ({
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  })

  async function shoot(run, name, region, hovered) {
    await evaluate(run, () => document.fonts.ready.then(() => true))
    // Fails here when something covers the element, not after every attempt below.
    if (hovered) await driver(run).hover(hovered)
    // Again when another window took the pointer before the picture was ready.
    const shot = await retry(async () => {
      if (hovered) await driver(run).hover(hovered)
      await delay(200)
      const picture = await run.page.call('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
      })
      const kept =
        !hovered ||
        (await evaluate(run, (query) => window.visible(query).matches(':hover'), hovered))
      return kept && picture
    }, `${name}: picture`)
    const file = path.join(artifacts, `${name}.png`)
    await fs.writeFile(file, Buffer.from(shot.data, 'base64'))
    evidence.measurements[name] = await evaluate(run, measure, region)
    return { file, region: clip(await driver(run).bounds(region)) }
  }

  /** Draws the reference, takes its picture and counts the pixels that differ from `shown`. */
  async function compareReference(design, pair, { shown, region, draw, focus, hover }) {
    await design.page.call('Page.navigate', { url: pathToFileURL(referenceHtml).href })
    await retry(
      () =>
        evaluate(
          design,
          () => document.readyState === 'complete' && Boolean(document.querySelector('#board')),
        ),
      `${pair} reference`,
    )
    const reference = driver(design)
    await reference.rest()
    await evaluate(design, () => document.activeElement?.blur())
    await draw(design)
    // An open window takes the focus; the app cases drop it too.
    await reference.blur()
    if (focus) await reference.focus(focus)
    const expected = await shoot(design, `${pair}-design`, region, hover)
    evidence.cases[pair] = {
      app: shown.region,
      design: expected.region,
      ...(await comparePng(
        shown.file,
        expected.file,
        shown.region,
        expected.region,
        path.join(artifacts, `diff-${pair}.png`),
      )),
    }
    const { changedPixels, byDelta, largestDelta } = evidence.cases[pair]
    console.log(pair, changedPixels, `above 8: ${byDelta['above 8']}, max ${largestDelta}`)
  }

  /** Reloads the page; the old one must be gone before the first click. */
  async function reload(app) {
    await evaluate(app, () => {
      window.beforeReload = true
    })
    await app.page.call('Page.reload')
    await retry(
      () => evaluate(app, () => window.beforeReload !== true && document.readyState === 'complete'),
      'reloaded app',
    )
  }

  /** An error of one case keeps the picture of the app and lets the next cases run. */
  async function keepFailure(app, name, error) {
    evidence.errors.push(`${name}: ${error.stack}`)
    console.error(name, error.message)
    const shot = await app.page.call('Page.captureScreenshot', { format: 'png' })
    await fs.writeFile(path.join(artifacts, `failed-${name}.png`), Buffer.from(shot.data, 'base64'))
  }

  async function removeProfiles() {
    const actual = await fs.realpath(profiles)
    assert.ok(
      path.dirname(actual) === tempRoot && path.basename(actual).startsWith(profilePrefix),
      `Refusing to remove ${actual}`,
    )
    await fs.rm(actual, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
  }

  /** Runs the cases, at most `lane` of them in one pair of windows, and writes the evidence. */
  async function captureAll(cases, lane, capture) {
    const lanes = new Map()
    for (const item of cases) {
      if (only && !item.name.includes(only)) continue
      for (const viewport of item.sizes ?? ['1280x800', '640x800']) {
        if (size && viewport !== size) continue
        lanes.set(viewport, [...(lanes.get(viewport) ?? []), item])
      }
    }
    const jobs = [...lanes].flatMap(([viewport, items]) =>
      Array.from({ length: Math.ceil(items.length / lane) }, (_, i) => [
        viewport.split('x').map(Number),
        items.slice(i * lane, (i + 1) * lane),
        i,
      ]),
    )
    const results = await Promise.allSettled(jobs.map((job) => capture(...job)))
    for (const { reason } of results) if (reason) evidence.errors.push(reason.stack)
    for (const run of [...started]) await stop(run)
    await removeProfiles()
    await writeJson(path.join(artifacts, 'measurements.json'), evidence.measurements)
    const { measurements: _, ...summary } = evidence
    await writeJson(path.join(artifacts, 'diff-summary.json'), summary)
    if (evidence.errors.length) {
      console.error(evidence.errors.join('\n\n'))
      process.exitCode = 1
    }
  }

  return {
    scripts,
    launch,
    resize,
    evaluate,
    retry,
    stop,
    driver,
    shoot,
    compareReference,
    reload,
    keepFailure,
    captureAll,
  }
}
