// Captures the Midnight task views of the built app and the static Designs reference,
// then counts every changed pixel. Runs on Linux and Windows:
//   node scripts/visual-parity/tasks.mjs <export-root> <new-run-name> [--only=<text>] [--size=<width>x<height>]
// On Linux it needs an X display (for example Xvfb); see docs/development/visual-parity.md.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRunner } from './runner.mjs'
import { CASES } from './tasks/cases.mjs'
import { PROFILES, PROJECTS, STATES } from './tasks/fixture.mjs'
import { drawReference } from './tasks/reference.mjs'
import { seed } from './tasks/seed.mjs'

const runner = await createRunner({
  script: 'tasks.mjs',
  prefix: 'nekode-task-parity-',
  plugins: {
    'task-view-fixture': fileURLToPath(new URL('./tasks/plugin', import.meta.url)),
    'task-progress-example': path.resolve('plugins/task-progress-example'),
  },
})
const { launch, resize, evaluate, driver, shoot, compareReference, reload, keepFailure } = runner

/** A narrower window hides the project list, so a project is chosen in this one. */
const WIDE = [1280, 800]

async function captureCase(app, design, item, viewport) {
  const name = `${item.name}-${viewport.join('x')}`
  const project = PROJECTS.find(({ id }) => id === (item.project ?? 'ready'))
  const live = driver(app)
  await resize(app, WIDE)
  // No saved sort or groups: the defaults of the app are compared, unless the case has groups.
  await evaluate(
    app,
    (projectId, collapsed) => {
      const groups = `nekode.kanban-collapsed-states.v1.${projectId}`
      localStorage.removeItem(`nekode.kanban-sort.v1.${projectId}`)
      if (collapsed) localStorage.setItem(groups, JSON.stringify(collapsed))
      else localStorage.removeItem(groups)
    },
    project.id,
    item.collapsed ?? null,
  )
  if (item.right)
    await evaluate(app, async () => {
      await window.app.state.set('region.layout', 'three')
      await window.app.state.set('region.right.open', '1')
    })
  await reload(app)
  await live.click(`[data-testid="project-select-${project.id}"]`)
  // The record list opens for a session.
  await live.click(
    `[data-testid="${item.session ? `chat-row-${project.id}-shell` : 'tab-kanban'}"]`,
  )
  await resize(app, viewport)
  await live.rest()
  const values = (await item.app(live, project.id)) ?? {}
  if (item.focus) await live.focus(item.focus[0])
  if (!item.hover) await live.rest()
  const [appRegion, designRegion] = item.region ?? ['.nk-content-frame', '#panel-project']
  const shown = await shoot(app, `${name}-app`, appRegion, item.hover?.[0])
  for (const content of item.appContent ? ['design', 'app'] : ['design']) {
    const pair = content === 'app' ? `${name}-app-content` : name
    await compareReference(design, pair, {
      shown,
      region: designRegion,
      focus: item.focus?.[1],
      hover: item.hover?.[1],
      draw: () =>
        evaluate(design, drawReference, {
          tasks: project.tasks ?? [],
          records: project.records ?? [],
          profiles: project.profiles ? PROFILES : [],
          states: STATES,
          ...item.design,
          ...values,
          app: content === 'app',
        }),
    })
  }
}

async function captureViewport(viewport, items, lane) {
  const label = `${viewport.join('x')}-${lane}`
  const design = await launch(`design-${label}`, viewport, { reference: true })
  await seed(runner, await launch(`app-${label}`, WIDE))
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

await runner.captureAll(CASES, 12, captureViewport)
