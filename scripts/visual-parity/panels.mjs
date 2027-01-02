// Captures the Midnight panels and small windows of the built app and the static Designs
// reference, then counts every changed pixel. Runs on Linux and Windows like tasks.mjs:
//   node scripts/visual-parity/panels.mjs <export-root> <new-run-name> [--only=<text>] [--size=<width>x<height>]
// Needs plugins on both sides: two fixture plugins stand in for Docker and a quota source, so
// no provider and no container is read. See docs/development/visual-parity.md.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { baseState, CASES } from './panels/cases.mjs'
import { NOTES, READINGS, USAGE_SETTINGS, VIEWS } from './panels/fixture.mjs'
import { drawPanel } from './panels/reference.mjs'
import { createRunner, writeJson } from './runner.mjs'
import { seed } from './tasks/seed.mjs'

const folder = (name) => fileURLToPath(new URL(name, import.meta.url))
const runner = await createRunner({
  script: 'panels.mjs',
  prefix: 'nekode-panel-parity-',
  plugins: {
    'task-view-fixture': folder('./tasks/plugin'),
    'task-progress-example': path.resolve('plugins/task-progress-example'),
    'panel-docker': folder('./panels/docker'),
    'panel-usage': folder('./panels/usage'),
  },
})
const { launch, resize, evaluate, retry, driver, shoot, compareReference, reload, keepFailure } =
  runner

/** A narrower window hides the project list and the side panels. */
const WIDE = [1280, 800]

/** Written whole and then renamed: the plugin reads the file at any time, and Windows refuses
 * to replace a file that is being read. */
async function replaceJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await writeJson(`${file}.new`, value)
  await retry(() => fs.rename(`${file}.new`, file).then(() => true), `replace ${file}`)
}
const setView = (run, name) =>
  replaceJson(path.join(run.data, 'plugins', 'panel-docker', 'view.json'), VIEWS[name])
const setNotes = (run, notes) =>
  replaceJson(path.join(run.data, 'plugin-data', 'quick-notes', 'notes.json'), {
    version: 1,
    notes,
  })

/** The pin of a source that a case has replaced is refused until the source has been read again. */
async function setUsage(run) {
  const save = (settings) =>
    evaluate(run, (next) => window.app.usage.saveSettings(next).then(() => true), settings)
  const pinned = () => save(USAGE_SETTINGS).catch(() => false)
  if (await pinned()) return
  await save({ ...USAGE_SETTINGS, pin: null })
  await retry(pinned, `${run.name}: usage settings`)
}

async function captureCase(app, design, item, viewport) {
  const name = `${item.name}-${viewport.join('x')}`
  const live = driver(app)
  await resize(app, WIDE)
  await setView(app, item.view ?? 'normal')
  await setNotes(app, item.notes ?? NOTES)
  await evaluate(
    app,
    async (right) => {
      await window.app.notifications.clear()
      await window.app.state.set('region.right.open', right)
    },
    item.right ? '1' : '0',
  )
  await setUsage(app)
  await reload(app)
  const { summary } = VIEWS[item.view ?? 'normal']
  await live.wait(`.plugin-trigger[aria-label^="${summary.text}"]`)
  // The meter moves the buttons beside it, and an open window stays where its button was.
  await live.wait('.usage-trigger-period')
  await live.click('[data-testid="project-select-ready"]')
  await live.click(`[data-testid="${item.session ? 'chat-row-ready-shell' : 'tab-kanban'}"]`)
  if (!item.wide) await resize(app, viewport)
  await live.rest()
  const values = (await item.app(live, app)) ?? {}
  await resize(app, viewport)
  // As in the reference, where an open window does not keep the focus.
  if (!item.focus && !item.keepFocus) await live.blur()
  if (item.focus) await live.focus(item.focus[0])
  if (!item.hover) await live.rest()
  const [appRegion, designRegion] = item.region
  const shown = await shoot(app, `${name}-app`, appRegion, item.hover?.[0])
  await compareReference(design, name, {
    shown,
    region: designRegion,
    focus: item.focus?.[1],
    hover: item.hover?.[1],
    draw: () => evaluate(design, drawPanel, { ...baseState(item), ...item.design, ...values }),
  })
}

async function captureViewport(viewport, items, lane) {
  const label = `${viewport.join('x')}-${lane}`
  const design = await launch(`design-${label}`, viewport, { reference: true })
  const first = await launch(`app-${label}`, WIDE)
  await setView(first, 'normal')
  await setNotes(first, NOTES)
  await replaceJson(path.join(first.data, 'plugins', 'panel-usage', 'readings.json'), READINGS)
  await seed(runner, first, {
    plugins: {
      'user:panel-docker': { enabled: true },
      'user:panel-usage': { enabled: true },
      docker: { enabled: false },
      'quick-notes': { enabled: true },
    },
    state: {
      'usage.enabled': 'true',
      'usage.settings': USAGE_SETTINGS,
      'region.layout': 'three',
    },
  })
  const app = await launch(`app-${label}`, WIDE, { seeded: true })
  await driver(app).wait('[data-testid="project-list"]')
  await evaluate(app, () => document.querySelector('[aria-label="Hide mascot"]')?.click())
  for (const item of items) {
    try {
      await captureCase(app, design, item, viewport)
    } catch (error) {
      await keepFailure(app, `${item.name}-${viewport.join('x')}`, error)
    }
  }
}

await runner.captureAll(CASES, 24, captureViewport)
