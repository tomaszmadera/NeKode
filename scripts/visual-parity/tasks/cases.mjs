// The compared states. `app` drives the live app and may return values for the reference.
// `hover` and `focus` name the element in the app and in the reference. `region` names the
// compared box of both pages; the default is the whole project panel. `appContent` adds a
// second reference with the accepted content of the app (Try again of Task progress):
// a difference that only the first reference shows is a
// content difference, not a style difference.
const id = (name) => `[data-testid="${name}"]`
const title = (ref) => id(`kanban-item-title-${ref}`)
const start = (ref) => id(`kanban-item-start-${ref}`)
const row = (ref) => `.task[data-ref="${ref}"]`
const ACTIVE = 'HARNESS-276'
const PLAIN = 'HARNESS-278'
const WIDE = ['1280x800']
const ALL = ['1280x800', '900x800', '640x800']
// Between the breakpoints of the window, where the board is narrower than they are.
const BETWEEN = ['1100x800', '940x800', '660x800']

const openTask = (ref) => async (live) => {
  await live.click(title(ref))
  await live.wait(id('kanban-review-title'))
  await live.wait(`${id('kanban-review-comments-list')}, ${id('kanban-review-comments-empty')}`)
}
const board = (live) => live.wait(id(`kanban-item-resume-${ACTIVE}`))
/** Only the Todo group is open, so the whole tree of subtasks fits also in the narrow windows. */
const NOT_TODO = ['ideas', 'backlog', 'in-progress', 'done', 'cancelled']
const todo = (live) => live.wait(id('kanban-item-resume-HARNESS-271'))
const menuAt = async (live, menu) => {
  await live.wait(menu)
  const { x, y } = await live.bounds(menu)
  return { x, y }
}

const START_MENU = `${id('kanban-start-menu')} > div`
const RESUME_MENU = `${id('kanban-resume-menu')} > div`
const COPY_MENU = '[role="menu"][aria-label^="Copy "] > div'
const openStart = async (live, draft) => {
  await board(live)
  await live.hover(title(PLAIN))
  if (draft) {
    await live.menu(start(PLAIN))
    await live.click(id('kanban-start-menu-draft'))
  } else await live.click(start(PLAIN))
}
const openResume = async (live, draft) => {
  await board(live)
  if (draft) {
    await live.click(id(`kanban-resume-options-${ACTIVE}`))
    await live.click(id('kanban-resume-menu-draft'))
  } else await live.click(id(`kanban-item-resume-${ACTIVE}`))
  await live.wait(id('kanban-resume-context'))
  await live.wait(id('kanban-resume-profile-codex'))
}
const START_REGION = [id('kanban-start-dialog'), '#launch-window']
const RESUME_REGION = [id('kanban-resume-dialog'), '#launch-window']

const openRecords = async (live) => {
  await live.wait('[data-fixed-action="resume"]:enabled')
  await live.click('[data-fixed-action="resume"]')
}
const RECORDS_REGION = [id('handoff-picker'), '#records-window']

const PROGRESS = '.task-progress-project-panel'
const PROGRESS_REGION = [PROGRESS, '#records-panel']
const openProgress =
  (chosen, { completed, details } = {}) =>
  async (live) => {
    await live.click('.nk-action-row .nk-tb.inline-flex[aria-expanded]')
    await live.wait(PROGRESS)
    if (completed) await live.click(`${PROGRESS} input[type="checkbox"]`)
    if (chosen)
      await live.evaluate(
        (panel, ref) =>
          [...document.querySelectorAll(`${panel} li button`)]
            .find((button) => button.textContent.includes(ref))
            .click(),
        PROGRESS,
        chosen.toUpperCase(),
      )
    if (details) await live.click(`${PROGRESS} article button[aria-expanded]`)
    await live.evaluate((panel) => {
      document.activeElement?.blur()
      document.querySelector(panel).scrollTop = 0
    }, PROGRESS)
  }

/** With the board of the ready project, whose rows get Resume only after the records are read. */
const openProgressOnBoard =
  (...options) =>
  async (live) => {
    await board(live)
    await openProgress(...options)(live)
  }

const TIMELINE = `${PROGRESS} .task-progress-timeline`
/** Opens the record with 12 steps and scrolls its timeline; the reference gets the same place. */
const openLongProgress = (place, narrowed) => async (live) => {
  if (narrowed) await live.resize([1280, 800])
  // The row of the record gets Resume only after the records are read.
  await live.wait(id('kanban-item-resume-HARNESS-277'))
  await openProgress('harness-277')(live)
  await live.evaluate(
    (query, to) => {
      const timeline = document.querySelector(query)
      if (to !== 'current') timeline.scrollLeft = to === 'end' ? timeline.scrollWidth : 0
    },
    TIMELINE,
    place,
  )
  if (narrowed) await live.resize(narrowed)
  const scroll = await live.evaluate((query) => document.querySelector(query).scrollLeft, TIMELINE)
  return { progress: { chosen: 'harness-277', scroll } }
}

export const CASES = [
  { name: 'board', sizes: [...ALL, ...BETWEEN], app: board },
  {
    name: 'board-open',
    collapsed: [],
    app: board,
    design: { open: ['ideas', 'backlog', 'todo', 'in-progress', 'done', 'cancelled'] },
  },
  {
    name: 'board-tree',
    sizes: [...ALL, ...BETWEEN],
    collapsed: NOT_TODO,
    app: todo,
    design: { open: ['todo'] },
  },
  {
    name: 'board-folded',
    collapsed: NOT_TODO,
    app: async (live) => {
      await todo(live)
      await live.click(id('kanban-subtasks-toggle-HARNESS-269'))
      await live.blur()
    },
    design: { open: ['todo'], folded: ['HARNESS-269'] },
  },
  {
    name: 'board-fold-focus',
    sizes: WIDE,
    app: board,
    focus: [id('kanban-subtasks-toggle-HARNESS-269'), '[data-fold="HARNESS-269"]'],
  },
  {
    name: 'board-fold-hover',
    sizes: WIDE,
    app: board,
    hover: [id('kanban-subtasks-toggle-HARNESS-269'), '[data-fold="HARNESS-269"]'],
  },
  {
    name: 'board-search',
    app: async (live) => {
      await board(live)
      await live.click(id('kanban-search-input'))
      await live.type('D1')
      await live.blur()
    },
    design: { query: 'D1' },
  },
  {
    name: 'board-search-none',
    sizes: WIDE,
    app: async (live) => {
      await board(live)
      await live.click(id('kanban-search-input'))
      await live.type('zzz')
      await live.blur()
    },
    design: { query: 'zzz' },
  },
  { name: 'board-row-hover', app: board, hover: [title(PLAIN), `${row(PLAIN)} .task__title`] },
  {
    name: 'board-start-hover',
    sizes: WIDE,
    app: board,
    hover: [start(PLAIN), `${row(PLAIN)} .task__start`],
  },
  {
    name: 'board-resume-hover',
    sizes: WIDE,
    app: board,
    hover: [id(`kanban-item-resume-${ACTIVE}`), `${row(ACTIVE)} [data-launch="resume"]`],
  },
  { name: 'board-title-focus', app: board, focus: [title(PLAIN), `${row(PLAIN)} .task__title`] },
  {
    name: 'board-start-focus',
    sizes: WIDE,
    app: board,
    focus: [start(PLAIN), `${row(PLAIN)} .task__start`],
  },
  {
    name: 'board-group-hover',
    sizes: WIDE,
    app: board,
    hover: [id('kanban-group-toggle-backlog'), '.board__toggle[data-group="backlog"]'],
  },
  {
    name: 'board-group-focus',
    sizes: WIDE,
    app: board,
    focus: [id('kanban-group-toggle-backlog'), '.board__toggle[data-group="backlog"]'],
  },
  {
    name: 'toolbar-refresh-hover',
    sizes: WIDE,
    app: board,
    hover: [id('kanban-board-refresh'), '#board-refresh'],
  },
  {
    name: 'toolbar-new-hover',
    sizes: WIDE,
    app: board,
    hover: [id('kanban-new-task'), '#board-new'],
  },
  {
    name: 'toolbar-search-focus',
    sizes: WIDE,
    app: board,
    focus: [id('kanban-search-input'), '#board-search'],
  },
  {
    name: 'toolbar-sort-focus',
    sizes: WIDE,
    app: board,
    focus: [id('kanban-sort-by'), '#board-sort'],
  },
  {
    name: 'board-draft',
    sizes: WIDE,
    app: async (live) => {
      await openTask(PLAIN)(live)
      await live.click(id('kanban-review-edit'))
      await live.click(id('kanban-review-edit-title'))
      await live.type('!')
      await live.key('Escape', 'Escape', 27)
      await live.click(id('kanban-review-back'))
      await board(live)
      await live.gone(id('kanban-notice'))
      await live.blur()
    },
    design: { drafts: [PLAIN] },
  },
  {
    name: 'menu-copy',
    sizes: WIDE,
    region: [COPY_MENU, '#task-menu'],
    app: async (live) => {
      await board(live)
      await live.menu(title(PLAIN))
      const at = await menuAt(live, COPY_MENU)
      await live.blur()
      return { menu: { id: 'task-menu', ...at } }
    },
  },
  {
    name: 'menu-selection',
    sizes: WIDE,
    region: ['[role="menu"][aria-label="Copy selection"] > div', '#copy-menu'],
    app: async (live) => {
      await openTask(ACTIVE)(live)
      await live.evaluate(
        (query) => getSelection().selectAllChildren(document.querySelector(query)),
        id('kanban-review-title'),
      )
      await live.menu(id('kanban-review-title'))
      const at = await menuAt(live, '[role="menu"][aria-label="Copy selection"] > div')
      await live.blur()
      return { menu: { id: 'copy-menu', ...at } }
    },
  },
  {
    name: 'menu-start',
    sizes: WIDE,
    region: [START_MENU, '#launch-menu'],
    app: async (live) => {
      await board(live)
      await live.hover(title(PLAIN))
      await live.menu(start(PLAIN))
      return { menu: { id: 'launch-menu', name: 'Start', ...(await menuAt(live, START_MENU)) } }
    },
    hover: [`${START_MENU} > button`, '#launch-menu button'],
  },
  {
    name: 'menu-resume',
    sizes: WIDE,
    region: [RESUME_MENU, '#launch-menu'],
    app: async (live) => {
      await board(live)
      await live.click(id(`kanban-resume-options-${ACTIVE}`))
      const at = await menuAt(live, RESUME_MENU)
      await live.blur()
      return { menu: { id: 'launch-menu', name: 'Resume', ...at } }
    },
  },
  {
    name: 'board-empty',
    project: 'empty',
    app: (live) => live.wait(id('kanban-board-empty')),
    design: { view: 'empty' },
  },
  {
    name: 'board-error',
    project: 'error',
    app: async (live) => {
      await live.wait(id('kanban-board-error'))
      return { message: await live.text(id('kanban-board-error')) }
    },
    design: { view: 'error' },
  },
  {
    name: 'board-none',
    project: 'none',
    app: (live) => live.wait(id('project-home-welcome')),
    design: { view: 'none' },
  },
  {
    name: 'task',
    sizes: [...ALL, '940x800'],
    app: openTask(ACTIVE),
    design: { view: 'task', task: ACTIVE },
  },
  {
    name: 'task-subtask',
    app: openTask('HARNESS-273'),
    design: { view: 'task', task: 'HARNESS-273' },
  },
  {
    name: 'task-long',
    sizes: ['640x800'],
    app: openTask('HARNESS-277'),
    design: { view: 'task', task: 'HARNESS-277' },
  },
  {
    name: 'task-edit-hover',
    sizes: WIDE,
    app: openTask('HARNESS-273'),
    design: { view: 'task', task: 'HARNESS-273' },
    hover: [id('kanban-review-edit'), '[data-task-action="edit"]'],
  },
  {
    name: 'task-link-focus',
    sizes: WIDE,
    app: openTask('HARNESS-273'),
    design: { view: 'task', task: 'HARNESS-273' },
    focus: [id('kanban-review-parent-open'), '.task-view__parent .task-link'],
  },
  {
    name: 'task-status-focus',
    sizes: WIDE,
    app: openTask('HARNESS-273'),
    design: { view: 'task', task: 'HARNESS-273' },
    focus: [id('kanban-review-status'), '#task-status'],
  },
  {
    name: 'task-edit',
    app: async (live) => {
      await openTask(PLAIN)(live)
      await live.click(id('kanban-review-edit'))
      await live.wait(id('kanban-review-edit-form'))
      await live.blur()
    },
    design: { view: 'task', task: PLAIN, editing: true },
  },
  {
    name: 'form',
    app: async (live) => {
      await board(live)
      await live.click(id('kanban-new-task'))
      await live.wait(id('kanban-new-task-form'))
      await live.blur()
    },
    design: { view: 'form', draft: { state: 'todo', title: '', description: '' } },
  },
  {
    name: 'form-filled',
    sizes: WIDE,
    app: async (live) => {
      await board(live)
      await live.click(id('kanban-new-task'))
      await live.click(id('kanban-new-task-title'))
      await live.type('Nowe zadanie')
      await live.click(id('kanban-new-task-description'))
      await live.type('Opis nowego zadania.')
    },
    design: {
      view: 'form',
      draft: { state: 'todo', title: 'Nowe zadanie', description: 'Opis nowego zadania.' },
    },
    focus: [id('kanban-new-task-title'), '#new-title'],
  },
  {
    name: 'start',
    region: START_REGION,
    app: async (live) => {
      await openStart(live)
      await live.wait(id('kanban-start-profile-codex'))
    },
    design: { dialog: 'start', task: PLAIN },
    focus: [id('kanban-start-cancel'), '#launch-cancel'],
  },
  {
    name: 'start-draft',
    sizes: WIDE,
    region: START_REGION,
    app: async (live) => {
      await openStart(live, true)
      await live.wait(id('kanban-start-profile-codex'))
      await live.blur()
    },
    design: { dialog: 'start', task: PLAIN, draftLaunch: true },
    hover: [id('kanban-start-profile-codex'), '.launch__profile:nth-of-type(2)'],
  },
  {
    name: 'start-radio-focus',
    sizes: WIDE,
    region: START_REGION,
    app: async (live) => {
      await openStart(live)
      await live.wait(id('kanban-start-profile-codex'))
    },
    design: { dialog: 'start', task: PLAIN },
    focus: [`${id('kanban-start-profile-claude-code')} input`, '.launch__profile input'],
  },
  {
    name: 'start-no-profiles',
    sizes: WIDE,
    project: 'bare',
    region: START_REGION,
    app: async (live) => {
      await live.hover(title(PLAIN))
      await live.click(start(PLAIN))
      await live.wait(id('kanban-start-empty'))
      await live.blur()
    },
    design: { dialog: 'start', task: PLAIN },
  },
  {
    name: 'resume',
    region: RESUME_REGION,
    app: async (live) => {
      await openResume(live)
      await live.blur()
    },
    design: { dialog: 'resume', task: ACTIVE },
  },
  {
    name: 'resume-draft',
    sizes: WIDE,
    region: RESUME_REGION,
    app: async (live) => {
      await openResume(live, true)
      await live.blur()
    },
    design: { dialog: 'resume', task: ACTIVE, draftLaunch: true },
  },
  {
    name: 'resume-blocked',
    project: 'blocked',
    region: RESUME_REGION,
    app: async (live) => {
      await openResume(live)
      await live.wait(id('kanban-resume-blocked'))
      await live.blur()
    },
    design: { dialog: 'resume', task: ACTIVE },
  },
  {
    name: 'records',
    // At 480 px the long title wraps.
    sizes: ['1280x800', '640x800', '480x800'],
    session: true,
    region: RECORDS_REGION,
    app: async (live) => {
      await openRecords(live)
      await live.wait(id('handoff-picker-entry'))
      await live.blur()
    },
    design: { dialog: 'records' },
  },
  {
    name: 'records-hover',
    sizes: WIDE,
    session: true,
    region: RECORDS_REGION,
    app: async (live) => {
      await openRecords(live)
      await live.wait(id('handoff-picker-entry'))
      await live.blur()
    },
    design: { dialog: 'records' },
    hover: [id('handoff-picker-entry'), '.records-list__item'],
  },
  {
    name: 'records-empty',
    sizes: WIDE,
    project: 'empty',
    session: true,
    region: RECORDS_REGION,
    app: async (live) => {
      await openRecords(live)
      await live.wait(id('handoff-picker-empty'))
      await live.blur()
    },
    design: { dialog: 'records' },
  },
  {
    name: 'records-unset',
    sizes: WIDE,
    project: 'none',
    session: true,
    region: RECORDS_REGION,
    app: async (live) => {
      await openRecords(live)
      await live.wait(id('handoff-picker-unconfigured'))
      await live.blur()
    },
    design: { dialog: 'records', recordsPhase: 'unset' },
  },
  {
    name: 'progress',
    sizes: ALL,
    app: openProgressOnBoard(),
    design: { progress: {} },
  },
  {
    name: 'progress-active',
    sizes: ALL,
    app: openProgressOnBoard('harness-276'),
    design: { progress: { chosen: 'harness-276' } },
  },
  ...['start', 'current', 'end'].map((place) => ({
    name: `progress-long-${place}`,
    project: 'long',
    app: openLongProgress(place),
  })),
  {
    // At the end in a window of 1280 px, then narrower: more steps on both sides.
    name: 'progress-long-resized',
    sizes: ['640x800'],
    project: 'long',
    app: openLongProgress('end', [640, 800]),
  },
  {
    name: 'progress-blocked',
    app: openProgressOnBoard('harness-271'),
    design: { progress: { chosen: 'harness-271' } },
  },
  {
    name: 'progress-invalid',
    app: openProgressOnBoard('harness-272'),
    design: { progress: { chosen: 'harness-272' } },
  },
  {
    name: 'progress-archived',
    sizes: WIDE,
    app: openProgressOnBoard('harness-275', { completed: true }),
    design: { progress: { chosen: 'harness-275', completed: true } },
  },
  {
    name: 'progress-details',
    app: openProgressOnBoard('harness-271', { details: true }),
    design: { progress: { chosen: 'harness-271', details: true } },
  },
  {
    name: 'progress-empty',
    sizes: WIDE,
    project: 'empty',
    app: openProgress(),
    design: { view: 'empty', progress: {} },
  },
  {
    name: 'progress-error',
    sizes: WIDE,
    project: 'error',
    appContent: true,
    app: async (live) => {
      await openProgress()(live)
      const message = `${PROGRESS} .nk-progress-reason`
      await live.wait(message)
      return {
        message: await live.text(id('kanban-board-error')),
        progress: { phase: 'error', message: await live.text(message) },
      }
    },
    design: { view: 'error', message: '' },
  },
  {
    name: 'progress-unset',
    sizes: WIDE,
    project: 'none',
    region: PROGRESS_REGION,
    app: openProgress(),
    design: { view: 'none', progress: { phase: 'unset' } },
  },
  {
    name: 'notice',
    sizes: ['1280x800', '640x800'],
    region: ['.nk-board-notice > *', '#toast'],
    app: async (live) => {
      await openTask(PLAIN)(live)
      await live.click(id('kanban-review-edit'))
      await live.click(id('kanban-review-edit-title'))
      await live.type('!')
      await live.click(id('kanban-review-edit-cancel'))
      await live.wait(id('kanban-notice'))
      await live.blur()
    },
    design: { view: 'task', task: PLAIN, notice: 'Draft discarded.', undo: true },
  },
  // The last cases: the panel stays open. Below 1280 px the board is too narrow for one line.
  {
    name: 'board-right',
    sizes: ['1280x800', '1100x800', '901x800'],
    right: true,
    app: board,
    design: { right: true },
  },
]
