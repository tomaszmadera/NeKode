// One entry per pair of pictures: `app` brings the built app to the state, `design` and the
// value that `app` returns go to `drawPanel`, `region` names the compared element in both.
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  LONG_NOTIFICATIONS,
  MANY_NOTES,
  MANY_NOTIFICATIONS,
  NEW_ACTION,
  NOTES,
  NOTIFICATIONS,
  SUBSCRIPTIONS,
  TRANSCRIPTS,
  USAGE_SETTINGS,
  VIEWS,
  WSL,
} from './fixture.mjs'

const WIDE = ['1280x800']
const DOCKER = '.plugin-trigger[aria-label^="Docker"]'
const NOTES_CHIP = '[aria-label="Open Quick notes"]'
const USAGE = '.usage-trigger'
const TITLE_BAR = ['.nk-app-shell > .nk-title-bar', '.titlebar']
const PANEL = '.plugin-panel'
const CONFIRM = '[data-testid="confirm-dialog"]'
const CONFIRM_WINDOW = '#confirm-window'
const ADD = 'dialog[aria-labelledby="add-project-title"]'
const centerRegion = ['.notification-center', '#center']
const popupRegion = ['.notification-toasts', '#popups']
const dockerRegion = [PANEL, '#docker-panel']
const notesRegion = [PANEL, '#notes-panel']
const usageRegion = ['.usage-panel', '#usage-panel']
const addRegion = [ADD, '#add-window']
const teachRegion = [CONFIRM, '#teach-window']
const rightRegion = ['.plugin-slot-right-panel .plugin-slot-section', '#docker-right']
const leftRegion = ['.plugin-slot-left-navigation .plugin-slot-section', '#docker-left']
const bannerRegion = ['[data-testid="orphaned-transcript-banner"]', '#transcript']

/** Shows the notifications through the API of the app; the newest is the last. */
const notify = (live, entries) =>
  live.evaluate(async (items) => {
    for (const item of items) await window.app.notifications.show(item)
  }, entries)

/** The center lists the newest first, with the time that the app shows. */
const openCenter = async (live, entries) => {
  await notify(live, entries)
  await live.click('.notification-bell')
  await live.wait('.notification-center')
  const times = await live.evaluate(() =>
    [...document.querySelectorAll('.notification-list time')].map((time) => time.textContent),
  )
  return { entries: entries.toReversed().map((entry, i) => ({ ...entry, time: times[i] })) }
}

/** A new window moves under its button one frame after it is drawn. */
const settled = (live) => live.evaluate(() => new Promise((done) => setTimeout(done, 200)))

const openDocker = async (live) => {
  await live.click(DOCKER)
  await live.wait(`${PANEL} .plugin-view`)
  await settled(live)
}

const openNotes = async (live) => {
  await live.click(NOTES_CHIP)
  await live.wait(`${PANEL} .quick-notes`)
  await settled(live)
}

const openUsage = async (live) => {
  await live.click(USAGE)
  await live.wait('.usage-row')
  await settled(live)
}

/** The room of the Windows caption buttons, which a capture does not have. Only the sizes of
 * these cases use it, so the style may stay until the window closes. */
const withCaption = (open) => async (live) => {
  await live.evaluate(() => {
    document.querySelector('.nk-app-shell > .nk-title-bar').style.paddingInlineEnd = '138px'
  })
  // The buttons move when the bar gets narrower; a click needs their final place.
  await settled(live)
  await open(live)
}

const openAdd = async (live, location) => {
  await live.evaluate(() => document.querySelector('[data-testid="add-project-button"]').click())
  await live.wait(ADD)
  if (location)
    await live.evaluate((value) => {
      const select = document.querySelector('#project-location')
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value)
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, location)
}

/**
 * Replaces methods of the API that the shell got, by name. `wait` never answers, `fail` is the
 * message of an error with `code`, `once` lets the next calls through, `value` is the answer.
 */
const fakeApi = (live, methods) =>
  live.evaluate((answers) => {
    const root = document.querySelector('#root')
    let fiber = root[Object.keys(root).find((key) => key.startsWith('__reactContainer'))]
    while (fiber && !(fiber.memoizedProps?.app && 'notice' in fiber.memoizedProps))
      fiber = fiber.child
    const fake = { ...fiber.memoizedProps.app }
    for (const [name, { wait, fail, code, once, value }] of Object.entries(answers)) {
      const [domain, method] = name.split('.')
      const real = fake[domain][method]
      let calls = 0
      const answer = async (...args) => {
        calls += 1
        if (once && calls > 1) return real(...args)
        if (wait) return new Promise(() => {})
        if (fail) throw Object.assign(new Error(fail), { nekodeAppError: true, code: code ?? 'io' })
        return value
      }
      fake[domain] = { ...fake[domain], [method]: answer }
    }
    for (const side of [fiber, fiber.alternate]) {
      if (!side) continue
      side.memoizedProps.app = fake
      side.pendingProps.app = fake
    }
  }, methods)

/** Replaces the API that the shell got: WSL and a waiting folder picker do not exist on Linux. */
const fakeProjects = (live, options) =>
  live.evaluate(({ distributions, directories, fail, wait }) => {
    const root = document.querySelector('#root')
    let fiber = root[Object.keys(root).find((key) => key.startsWith('__reactContainer'))]
    while (fiber && !(fiber.memoizedProps?.app && 'notice' in fiber.memoizedProps))
      fiber = fiber.child
    const forever = () => new Promise(() => {})
    const { app } = fiber.memoizedProps
    const fake = {
      ...app,
      platform: 'win32',
      projects: {
        ...app.projects,
        add: wait ? forever : app.projects.add,
        addSsh: async () => {
          throw Object.assign(new Error('The host closed the connection.'), {
            nekodeAppError: true,
            code: 'network',
          })
        },
        wslDistributions: wait
          ? forever
          : async () => {
              if (fail) throw new Error('wsl.exe did not answer')
              return distributions
            },
        wslDirectories: async () => directories,
      },
    }
    for (const side of [fiber, fiber.alternate]) {
      if (!side) continue
      side.memoizedProps.app = fake
      side.pendingProps.app = fake
    }
  }, options)

const fill = async (live, values) => {
  for (const [id, text] of Object.entries(values)) {
    await live.evaluate((field) => document.getElementById(field).focus(), id)
    await live.type(text)
  }
}

/** Keeps the dictation controller of the shell as `window.dictation`. */
const findDictation = (live) =>
  live.evaluate(() => {
    const root = document.querySelector('#root')
    const found = []
    const walk = (fiber) => {
      for (let node = fiber; node && !found.length; node = node.sibling) {
        for (let hook = node.memoizedState; hook?.next !== undefined; hook = hook.next) {
          if (hook?.memoizedState?.current?.orphanedTranscripts)
            found.push(hook.memoizedState.current)
          if (hook.next === null) break
        }
        if (node.child) walk(node.child)
      }
    }
    walk(root[Object.keys(root).find((key) => key.startsWith('__reactContainer'))])
    const [controller] = found
    window.dictation = controller
  })

/** Starts a dictation into Quick notes without a microphone and without a provider. */
const dictate = async (live, stop) => {
  await openNotes(live)
  await findDictation(live)
  await live.evaluate(() => {
    window.dictation.api = {
      ...window.dictation.api,
      start: async () => ({ sessionId: 'dictation-1', error: null }),
      audio: () => new Promise(() => {}),
      cancel: async () => {},
    }
    window.dictation.recorder = {
      start: async () => ({
        stop: async () => ({ wav: new ArrayBuffer(0), noSpeech: false }),
        discard: () => {},
      }),
    }
    // The seconds of the recording would change during the capture.
    window.dictation.startTimer = () => {}
  })
  await live.click('.quick-notes-toolbar .plugin-action:not(.plugin-action-primary)')
  await live.wait('.plugin-dictation-trigger[data-state="recording"]')
  if (!stop) return
  await live.click('.quick-notes-toolbar .plugin-action:not(.plugin-action-primary)')
  await live.wait('.plugin-dictation-trigger[data-state="transcribing"]')
}

/** OpenWhispr records outside the app, so the app has no dictation of its own. */
const withoutDictation = async (live) => {
  await fakeApi(live, {
    'dictation.desktopSetup': {
      value: { supported: true, settings: { enabled: true, confirmed: true } },
    },
  })
  // The shell reads the new answer when it draws again.
  for (const shown of ['wait', 'gone']) {
    await live.click('.notification-bell')
    await live[shown]('.notification-center')
  }
  await openNotes(live)
  await live.wait('.quick-notes-toolbar .plugin-action:disabled')
  return { notesMessage: await live.text('.quick-notes > .quick-notes-message') }
}

const recover = async (live, text) => {
  await live.wait('.nk-prompt')
  await findDictation(live)
  await live.evaluate((spoken) => {
    const controller = window.dictation
    controller.orphanedTranscripts.push({
      sessionId: 'recovered-1',
      chatId: 'ready-shell',
      outcome: 'success',
      text: spoken,
    })
    controller.update({ state: 'idle', result: null })
  }, text)
  await live.wait(bannerRegion[0])
  const title = await live.text(`${bannerRegion[0]} .font-semibold`)
  return { transcript: { label: title.replace('Recovered transcript for ', ''), text } }
}

const openTeach = async (live, write) => {
  if (write) await fakeApi(live, { 'kanban.writeSkill': write })
  await live.click('[aria-label="Project Settings"]')
  await live.click('#settings-tab-kanban')
  await live.click('[data-testid="settings-kanban-teach-agents"]')
  await live.wait('[data-testid="settings-kanban-teach-text"]')
  if (write) {
    await live.click('[data-testid="confirm-dialog-confirm"]')
    await live.wait(
      write.wait
        ? '[data-testid="confirm-dialog-confirm"][aria-busy="true"]'
        : '.nk-teach-message > p',
    )
  }
  return live.evaluate((confirm) => {
    const at = (id) =>
      document.querySelector(`[data-testid="settings-kanban-teach-${id}"]`)?.textContent
    const diff = [...document.querySelectorAll(`${confirm} [data-diff]`)].map((line) => [
      line.dataset.diff,
      line.textContent.slice(1),
    ])
    return {
      teach: {
        about: document.querySelector(`${confirm} h2 + p`).textContent,
        path: at('file'),
        origin: at('origin'),
        text: at('text'),
        diff: diff.length ? diff : null,
        notice: at('notice'),
        error: at('error'),
        profiles: [
          ...document.querySelectorAll('[data-testid="settings-kanban-teach-profiles"] li'),
        ].map((item) => item.textContent),
      },
    }
  }, CONFIRM)
}

const closeSession = async (live) => {
  await live.evaluate(() => window.visible('[aria-label^="Close session"]').click())
  return confirmation(live, true)
}

/** Asks before it installs a plugin that the fake folder picker found. */
const askInstall = async (live) => {
  await fakeApi(live, {
    'plugins.install': {
      value: {
        status: 'confirm',
        token: 'parity',
        id: 'docker',
        name: 'Docker',
        version: '2.0.0',
        replaces: null,
        overridesBundled: true,
      },
    },
  })
  await live.click('[data-testid="app-settings-button"]')
  await live.click('#settings-tab-plugins')
  await live.evaluate(() =>
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent === 'Install plugin…')
      .click(),
  )
  return confirmation(live)
}

/** The button of Move actions is off while the file is written. */
const moveActions = async (live) => {
  await live.evaluate((action) => window.app.actions.create(action), NEW_ACTION)
  await fakeApi(live, { 'actions.moveToFile': { wait: true } })
  await live.click('[aria-label="Project Settings"]')
  await live.click('#settings-tab-actions')
  const open = () =>
    live.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find(({ textContent }) =>
        textContent.startsWith('Move actions to'),
      )
      button?.click()
      return Boolean(button)
    })
  for (let tries = 0; tries < 50 && !(await open()); tries += 1) await settled(live)
  await live.wait(CONFIRM)
  await live.click('[data-testid="confirm-dialog-confirm"]')
  await live.wait('[data-testid="confirm-dialog-confirm"][aria-disabled="true"]')
  const { confirm } = await confirmation(live)
  return { confirm: { ...confirm, off: true } }
}

const confirmation = async (live, danger = false) => {
  await live.wait(CONFIRM)
  return {
    confirm: {
      title: await live.text(`${CONFIRM} h2`),
      body: await live.evaluate(
        (query) => [...document.querySelectorAll(`${query} p`)].map((p) => p.textContent),
        CONFIRM,
      ),
      label: await live.text('[data-testid="confirm-dialog-confirm"]'),
      danger,
    },
  }
}

const dated = (notes) =>
  notes.map((note) => ({
    ...note,
    day: new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(
      note.createdAt,
    ),
  }))
const skillFile = ({ data }) =>
  path.join(data, 'projects', 'ready', '.agents', 'skills', 'nekode-tasks', 'SKILL.md')
const wslReady = { distributions: WSL.distributions, options: null }

export const CASES = [
  /* Title bar */
  {
    name: 'titlebar-usage',
    region: [USAGE, '#usage-chip'],
    sizes: ['1280x800', '1100x800', '900x800', '640x800', '380x800'],
    app: (live) => live.wait(USAGE),
  },
  {
    name: 'titlebar-usage-caption',
    region: [USAGE, '#usage-chip'],
    sizes: ['760x800', '700x800'],
    app: withCaption((live) => live.wait(USAGE)),
  },
  // The whole bar: where its buttons start and the gaps between them.
  {
    name: 'titlebar-whole',
    region: TITLE_BAR,
    sizes: ['1280x800', '900x800', '640x800', '380x800'],
    design: { caption: 'none' },
    app: (live) => live.wait(USAGE),
  },
  {
    name: 'titlebar-whole-caption',
    region: TITLE_BAR,
    sizes: ['700x800'],
    design: { caption: 'empty' },
    app: withCaption((live) => live.wait(USAGE)),
  },
  {
    name: 'titlebar-usage-hover',
    region: [USAGE, '#usage-chip'],
    sizes: WIDE,
    hover: [USAGE, '#usage-chip'],
    app: (live) => live.wait('.usage-trigger-period'),
  },
  {
    name: 'titlebar-docker',
    region: [DOCKER, '#docker-chip'],
    sizes: ['1280x800', '1100x800', '900x800', '660x800', '640x800', '380x800'],
    app: (live) => live.wait(DOCKER),
  },
  {
    name: 'titlebar-docker-focus',
    region: [DOCKER, '#docker-chip'],
    sizes: WIDE,
    focus: [DOCKER, '#docker-chip'],
    app: (live) => live.wait(DOCKER),
  },
  {
    name: 'titlebar-docker-healthy',
    region: [DOCKER, '#docker-chip'],
    sizes: WIDE,
    view: 'healthy',
    app: (live) => live.wait('.plugin-trigger[aria-label="Docker 2/3"]'),
  },
  {
    name: 'titlebar-notes',
    region: [NOTES_CHIP, '#notes-chip'],
    sizes: ['1280x800', '900x800', '640x800', '380x800'],
    app: (live) => live.wait(NOTES_CHIP),
  },
  {
    name: 'titlebar-mic',
    region: ['.plugin-dictation-trigger', '#notes-mic'],
    sizes: ['1280x800', '380x800'],
    app: (live) => live.wait('.plugin-dictation-trigger'),
  },
  {
    name: 'titlebar-mic-recording',
    region: ['.plugin-dictation-trigger', '#notes-mic'],
    sizes: WIDE,
    design: { dictation: 'recording' },
    app: async (live) => {
      await dictate(live)
      await live.click(`${PANEL} [aria-label^="Close"]`)
      await live.gone(PANEL)
    },
  },
  {
    name: 'titlebar-mic-transcribing',
    region: ['.plugin-dictation-trigger', '#notes-mic'],
    sizes: WIDE,
    design: { dictation: 'transcribing' },
    app: async (live) => {
      await dictate(live, true)
      await live.click(`${PANEL} [aria-label^="Close"]`)
      await live.gone(PANEL)
    },
  },

  /* Notifications */
  {
    name: 'bell-unread',
    region: ['.notification-bell', '#bell'],
    sizes: WIDE,
    design: { unread: 3 },
    app: async (live) => {
      await notify(live, NOTIFICATIONS)
      await live.wait('.notification-badge')
    },
  },
  {
    name: 'popups',
    region: popupRegion,
    sizes: ['1280x800', '660x800', '640x800'],
    app: async (live) => {
      await notify(live, NOTIFICATIONS)
      await live.wait('.notification-toast.notification-kind-error')
    },
    design: { popups: NOTIFICATIONS },
  },
  {
    name: 'popups-long',
    region: popupRegion,
    app: async (live) => {
      await notify(live, LONG_NOTIFICATIONS.slice(0, 1))
      await live.wait('.notification-toast')
    },
    design: { popups: LONG_NOTIFICATIONS.slice(0, 1) },
  },
  {
    name: 'center',
    sizes: ['1280x800', '660x800', '640x800'],
    region: centerRegion,
    design: { open: 'center' },
    app: (live) => openCenter(live, NOTIFICATIONS),
  },
  {
    name: 'center-hover',
    region: centerRegion,
    sizes: WIDE,
    hover: ['.notification-dismiss', '[data-dismiss]'],
    design: { open: 'center' },
    app: (live) => openCenter(live, NOTIFICATIONS),
  },
  {
    name: 'center-focus',
    region: centerRegion,
    sizes: WIDE,
    focus: ['.notification-clear', '#center-clear'],
    design: { open: 'center' },
    app: (live) => openCenter(live, NOTIFICATIONS),
  },
  {
    name: 'center-empty',
    region: centerRegion,
    design: { open: 'center' },
    app: (live) => openCenter(live, []),
  },
  {
    name: 'center-failed',
    region: centerRegion,
    design: { open: 'center', centerFailed: true },
    app: async (live) => {
      await fakeApi(live, { 'notifications.list': { fail: 'The history could not be read.' } })
      await live.click('.notification-bell')
      await live.wait('.notification-load-failed')
    },
  },
  {
    name: 'center-long',
    region: centerRegion,
    design: { open: 'center' },
    app: (live) => openCenter(live, LONG_NOTIFICATIONS),
  },
  {
    name: 'center-many',
    region: centerRegion,
    design: { open: 'center' },
    app: (live) => openCenter(live, MANY_NOTIFICATIONS),
  },

  /* Plugin view */
  ...['normal', 'stale', 'unavailable', 'error', 'empty', 'long'].map((view) => ({
    name: `docker-${view}`,
    region: dockerRegion,
    view,
    design: { open: 'docker' },
    app: openDocker,
  })),
  {
    name: 'docker-hover',
    region: dockerRegion,
    sizes: WIDE,
    hover: [`${PANEL} [aria-label="Stop demo-shop-api"]`, '[data-at="demo-shop-api/stop"]'],
    design: { open: 'docker' },
    app: openDocker,
  },
  {
    name: 'docker-focus',
    region: dockerRegion,
    sizes: WIDE,
    focus: [`${PANEL} .plugin-badge-link`, '#docker-panel .plugin-link'],
    design: { open: 'docker' },
    app: openDocker,
  },
  {
    name: 'docker-busy',
    region: dockerRegion,
    sizes: WIDE,
    design: { open: 'docker', busy: 'demo-shop-api/stop' },
    app: async (live) => {
      await openDocker(live)
      await live.click(`${PANEL} [aria-label="Stop demo-shop-api"]`)
      await live.wait(`${PANEL} .plugin-action[aria-busy="true"]`)
    },
  },
  {
    name: 'docker-failed',
    region: dockerRegion,
    design: {
      open: 'docker',
      failed: {
        target: 'reports-db',
        text: 'Bind for 0.0.0.0:5432 failed: port is already allocated.',
      },
    },
    app: async (live) => {
      await openDocker(live)
      await live.click(`${PANEL} [aria-label="Start reports-db"]`)
      await live.wait(`${PANEL} .plugin-error`)
    },
  },
  {
    name: 'slot-right',
    region: rightRegion,
    right: true,
    sizes: WIDE,
    design: { right: true },
    app: (live) => live.wait(`${rightRegion[0]} .plugin-view`),
  },
  {
    name: 'slot-right-closed',
    region: rightRegion,
    right: true,
    sizes: WIDE,
    design: { right: true, rightOpen: false },
    app: (live) => live.click(`${rightRegion[0]} .plugin-slot-head`),
  },
  {
    name: 'slot-left-closed',
    region: leftRegion,
    sizes: WIDE,
    app: (live) => live.wait(leftRegion[0]),
  },
  {
    name: 'slot-left-open',
    region: leftRegion,
    sizes: WIDE,
    design: { leftOpen: true },
    app: async (live) => {
      await live.click(`${leftRegion[0]} .plugin-slot-head`)
      await live.wait(`${leftRegion[0]} .plugin-view`)
    },
  },

  /* Quick notes */
  {
    name: 'notes',
    region: notesRegion,
    design: { open: 'notes', notes: dated(NOTES) },
    app: openNotes,
  },
  {
    name: 'notes-hover',
    region: notesRegion,
    sizes: WIDE,
    hover: ['.quick-notes-row', '.notes__row'],
    design: { open: 'notes', notes: dated(NOTES) },
    app: openNotes,
  },
  {
    name: 'notes-empty',
    region: notesRegion,
    sizes: WIDE,
    notes: [],
    design: { open: 'notes' },
    app: openNotes,
  },
  {
    name: 'notes-many',
    region: notesRegion,
    notes: MANY_NOTES,
    design: { open: 'notes', notes: dated(MANY_NOTES) },
    app: openNotes,
  },
  {
    name: 'notes-editor',
    region: notesRegion,
    design: { open: 'notes', note: NOTES[1] },
    app: async (live) => {
      await openNotes(live)
      await live.click('li:nth-child(2) .quick-notes-row')
      await live.wait(`${PANEL} textarea`)
    },
  },
  {
    name: 'notes-new',
    region: notesRegion,
    sizes: WIDE,
    design: { open: 'notes', note: { fresh: true, text: '' } },
    app: async (live) => {
      await openNotes(live)
      await live.click('.quick-notes-toolbar .plugin-action-primary')
      await live.wait(`${PANEL} textarea`)
    },
  },
  {
    name: 'notes-confirm',
    region: notesRegion,
    sizes: WIDE,
    design: { open: 'notes', note: NOTES[1], confirming: true },
    app: async (live) => {
      await openNotes(live)
      await live.click('li:nth-child(2) .quick-notes-row')
      await live.click('.quick-notes-toolbar .plugin-action:last-child')
      await live.wait('.quick-notes-confirm')
    },
  },
  {
    name: 'notes-menu',
    region: ['[aria-label="Note"] .absolute', '#note-menu'],
    sizes: WIDE,
    keepFocus: true,
    design: { open: 'notes', notes: dated(NOTES), noteMenu: true },
    app: async (live) => {
      await openNotes(live)
      await live.menu('.quick-notes-row')
      await live.wait('[role="menuitem"]')
    },
  },
  {
    name: 'notes-recording',
    region: notesRegion,
    design: { open: 'notes', notes: dated(NOTES), dictation: 'recording' },
    app: (live) => dictate(live),
  },
  {
    name: 'notes-transcribing',
    region: notesRegion,
    sizes: WIDE,
    design: { open: 'notes', notes: dated(NOTES), dictation: 'transcribing' },
    app: (live) => dictate(live, true),
  },
  {
    name: 'notes-unavailable',
    region: notesRegion,
    sizes: WIDE,
    design: { open: 'notes', notes: dated(NOTES), dictation: 'unavailable' },
    app: withoutDictation,
  },

  /* Add Project */
  {
    name: 'add-local',
    region: addRegion,
    design: { add: { location: 'local' } },
    app: (live) => openAdd(live),
  },
  {
    name: 'add-local-busy',
    region: addRegion,
    sizes: WIDE,
    design: { add: { location: 'local', busy: true } },
    app: async (live) => {
      await fakeProjects(live, { wait: true })
      await openAdd(live)
      await live.click(`${ADD} [type="submit"]`)
      await live.wait(`${ADD} [role="status"]`)
    },
  },
  {
    name: 'add-ssh',
    region: addRegion,
    design: { add: { location: 'ssh' } },
    app: async (live) => {
      await openAdd(live, 'ssh')
      await live.wait('#ssh-host')
    },
  },
  {
    name: 'add-ssh-focus',
    region: addRegion,
    sizes: WIDE,
    focus: ['#ssh-user', '#ssh-user'],
    design: { add: { location: 'ssh' } },
    app: async (live) => {
      await openAdd(live, 'ssh')
      await live.wait('#ssh-host')
    },
  },
  {
    name: 'add-ssh-invalid',
    region: addRegion,
    design: {
      add: {
        location: 'ssh',
        values: { 'ssh-host': 'build.example.com', 'ssh-port': '70000' },
        errors: { 'ssh-port': 'The port must be a number from 1 to 65535.' },
      },
    },
    app: async (live) => {
      await openAdd(live, 'ssh')
      await fill(live, { 'ssh-host': 'build.example.com', 'ssh-port': '70000' })
      await live.click(`${ADD} [type="submit"]`)
      await live.wait('#ssh-port-error')
    },
  },
  {
    name: 'add-ssh-problem',
    region: addRegion,
    design: {
      add: {
        location: 'ssh',
        values: { 'ssh-host': 'build.example.com', 'ssh-path': '/srv/www' },
        problem: 'The host closed the connection.',
      },
    },
    app: async (live) => {
      await fakeProjects(live, {})
      await openAdd(live, 'ssh')
      await fill(live, { 'ssh-host': 'build.example.com', 'ssh-directory': '/srv/www' })
      await live.click(`${ADD} [type="submit"]`)
      await live.wait(`${ADD} .border-error`)
    },
  },
  {
    name: 'add-wsl',
    region: addRegion,
    design: { add: { location: 'wsl', wsl: wslReady } },
    app: async (live) => {
      await fakeProjects(live, { ...WSL, directories: [] })
      await openAdd(live, 'wsl')
      await live.wait('#wsl-directory:enabled')
    },
  },
  {
    name: 'add-wsl-options',
    region: addRegion,
    design: {
      add: {
        location: 'wsl',
        wsl: { ...wslReady, options: WSL.directories },
        values: { 'wsl-path': '/' },
      },
    },
    app: async (live) => {
      await fakeProjects(live, WSL)
      await openAdd(live, 'wsl')
      await live.wait('#wsl-directory:enabled')
      await fill(live, { 'wsl-directory': '/' })
      await live.wait('#wsl-directories')
    },
    focus: ['#wsl-directory', '#wsl-path'],
  },
  {
    name: 'add-wsl-loading',
    region: addRegion,
    sizes: WIDE,
    design: { add: { location: 'wsl', wsl: { state: 'loading', off: true } } },
    app: async (live) => {
      await fakeProjects(live, { wait: true })
      await openAdd(live, 'wsl')
      await live.wait(`${ADD} [role="status"]`)
    },
  },
  {
    name: 'add-wsl-none',
    region: addRegion,
    sizes: WIDE,
    design: {
      add: {
        location: 'wsl',
        wsl: {
          off: true,
          problem:
            'No WSL distributions are installed. Install a distribution, then retry, or choose Local.',
        },
      },
    },
    app: async (live) => {
      await fakeProjects(live, { distributions: [], directories: [] })
      await openAdd(live, 'wsl')
      await live.wait(`${ADD} [role="alert"]`)
    },
  },

  /* Recovered transcript */
  ...['short', 'long'].map((text) => ({
    name: `transcript-${text}`,
    region: bannerRegion,
    session: true,
    app: (live) => recover(live, TRANSCRIPTS[text]),
  })),

  /* Confirmation */
  // The session list is not on screen in a narrow window.
  { name: 'confirm-danger', region: [CONFIRM, CONFIRM_WINDOW], wide: true, app: closeSession },
  {
    name: 'confirm-danger-hover',
    region: [CONFIRM, CONFIRM_WINDOW],
    sizes: WIDE,
    hover: ['[data-testid="confirm-dialog-confirm"]', '#confirm-yes'],
    app: closeSession,
  },
  {
    name: 'confirm-focus',
    region: [CONFIRM, CONFIRM_WINDOW],
    sizes: WIDE,
    focus: ['[data-testid="confirm-dialog-cancel"]', '#confirm-no'],
    app: closeSession,
  },

  { name: 'confirm-plain', region: [CONFIRM, CONFIRM_WINDOW], wide: true, app: askInstall },
  {
    name: 'confirm-plain-focus',
    region: [CONFIRM, CONFIRM_WINDOW],
    sizes: WIDE,
    focus: ['[data-testid="confirm-dialog-confirm"]', '#confirm-yes'],
    app: askInstall,
  },

  /* Teach agents */
  { name: 'teach-new', region: teachRegion, app: (live) => openTeach(live) },
  {
    name: 'teach-writing',
    region: teachRegion,
    sizes: WIDE,
    design: { teachBusy: true },
    app: (live) => openTeach(live, { wait: true }),
  },
  {
    name: 'teach-stale',
    region: teachRegion,
    app: (live) => openTeach(live, { fail: 'The file changed.', code: 'conflict', once: true }),
  },
  {
    name: 'teach-failed',
    region: teachRegion,
    app: (live) =>
      openTeach(live, {
        fail: 'Could not write .agents/skills/nekode-tasks/SKILL.md: permission denied.',
      }),
  },
  {
    name: 'teach-replace',
    region: teachRegion,
    app: async (live, run) => {
      const file = skillFile(run)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(
        file,
        '---\nname: nekode-tasks\ndescription: Old description.\n---\n\n# Tasks\n\nAn older text of this file.\n',
      )
      try {
        return await openTeach(live)
      } finally {
        await fs.rm(path.dirname(file), { recursive: true })
      }
    },
  },

  /* Usage: the last cases, because a refresh stays in the app */
  {
    name: 'usage',
    region: usageRegion,
    sizes: ['1280x800', '640x800', '380x800'],
    design: { open: 'usage' },
    app: openUsage,
  },
  {
    name: 'usage-caption',
    region: usageRegion,
    sizes: ['700x800'],
    design: { open: 'usage' },
    app: withCaption(openUsage),
  },
  {
    name: 'usage-hover',
    region: usageRegion,
    sizes: WIDE,
    hover: ['.usage-row:not(.usage-pinned)', '[data-metric="chatgpt-weekly"]'],
    design: { open: 'usage' },
    app: openUsage,
  },
  {
    name: 'usage-menu',
    region: ['.usage-menu', '#usage-menu'],
    sizes: WIDE,
    design: { open: 'usage', usageMenu: 'ChatGPT' },
    app: async (live) => {
      await openUsage(live)
      await live.click('.usage-subscription .usage-group-menu')
      await live.wait('.usage-menu')
    },
  },
  {
    name: 'usage-errors',
    region: usageRegion,
    sizes: ['1280x800', '640x800', '380x800'],
    design: {
      open: 'usage',
      usageErrors: ['ChatGPT: Weekly failed (network error). Earlier value Stale - 2h 0m old.'],
    },
    app: async (live) => {
      await live.evaluate(() =>
        window.app.usage.refresh({ connectionId: 'pdh', subscriptionId: 'chatgpt' }),
      )
      await openUsage(live)
      await live.wait('.usage-errors-toggle')
      await live.evaluate(() => {
        const toggle = document.querySelector('.usage-errors-toggle')
        if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click()
      })
      await live.wait('.usage-errors')
    },
  },
  // A failed read of a source with values, then of a new one that never had any.
  ...[
    ['usage-failed-kept', true],
    ['usage-failed', false],
  ].map(([name, kept]) => ({
    name,
    region: usageRegion,
    design: { open: 'usage', usageFailed: true, ...(kept ? {} : { subscriptions: [] }) },
    app: async (live, { data }) => {
      const file = path.join(data, 'plugins', 'panel-usage', 'down')
      const connect = (id) =>
        live.evaluate((settings) => window.app.usage.saveSettings(settings), {
          ...USAGE_SETTINGS,
          pin: null,
          connections: [{ ...USAGE_SETTINGS.connections[0], id }],
        })
      try {
        if (kept) {
          const id = `kept-${Date.now()}`
          await connect(id)
          await openUsage(live)
          // The limit that the reference shows on the button; refused until the source is read.
          await live.evaluate(
            async (pin) => {
              const settings = await window.app.usage.getSettings()
              for (let i = 0; i < 50; i++) {
                const saved = await window.app.usage.saveSettings({ ...settings, pin }).then(
                  () => true,
                  () => false,
                )
                if (saved) return
                await new Promise((done) => setTimeout(done, 100))
              }
              throw new Error('The pin was refused.')
            },
            { connectionId: id, metricId: 'chatgpt-5h' },
          )
          await fs.writeFile(file, '')
          await live.evaluate((connectionId) => window.app.usage.refresh({ connectionId }), id)
        } else {
          await fs.writeFile(file, '')
          await connect(`new-${Date.now()}`)
          await live.click(USAGE)
          await settled(live)
        }
        // The only source has no heading of its own while its subscriptions have theirs.
        await live.wait(kept ? '.usage-trigger .usage-stale' : '.usage-head-error')
        await live.wait('.usage-errors')
      } finally {
        await fs.rm(file, { force: true })
      }
      return {
        usageErrors: await live.evaluate(() =>
          [...document.querySelectorAll('.usage-errors-body p')].map((line) => line.textContent),
        ),
      }
    },
  })),
  {
    name: 'usage-none',
    region: usageRegion,
    sizes: WIDE,
    design: { open: 'usage', subscriptions: [] },
    app: async (live) => {
      await live.evaluate(async () => {
        await window.app.usage.saveSettings({
          connections: [],
          pin: null,
          export: { enabled: false, path: null },
        })
      })
      await live.click(USAGE)
      await live.wait('.usage-empty')
    },
  },

  /* The last case: its action stays in the project */
  {
    name: 'confirm-off',
    region: [CONFIRM, CONFIRM_WINDOW],
    sizes: WIDE,
    app: moveActions,
  },
]

const [chatgpt] = SUBSCRIPTIONS
/** What the reference draws when a case does not say otherwise. */
export const baseState = (item) => ({
  view: VIEWS[item.view ?? 'normal'],
  subscriptions: [
    { ...chatgpt, limits: [{ ...chatgpt.limits[0], pin: true }, ...chatgpt.limits.slice(1)] },
    ...SUBSCRIPTIONS.slice(1),
  ],
})
