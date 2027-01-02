// The Designs reference of the task views. The export is read as data: its scripts are
// removed and blocked, and `drawReference` fills the static page through CDP with the
// templates of kanban.js, kanban-subtasks.js, kanban-task.js, task-launch.js, task-progress.js and
// session-progress.js at Designs bd1a618c288acba6054dcda9de16d7ac140cd66a.
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export async function writeReferencePage(exportRoot, output) {
  const root = await fs.realpath(path.resolve(exportRoot))
  const index = await fs.readFile(path.join(root, 'nekode', 'index.html'), 'utf8')
  const resolveFile = async (reference) => {
    const file = await fs.realpath(
      reference.startsWith('/') ? path.join(root, reference) : path.join(root, 'nekode', reference),
    )
    if (!file.startsWith(root + path.sep)) throw new Error(`${reference} is outside the export`)
    return pathToFileURL(file).href
  }
  let html = index
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(
      /<meta charset="utf-8">/i,
      `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src file: 'unsafe-inline'; font-src file:; img-src file: data:">`,
    )
  for (const [attribute, reference] of [
    ...html.matchAll(/(?:href|src)="((?:\/_system\/|assets\/)?[a-z0-9-]+\.(?:css|svg|png))"/g),
  ]) {
    html = html.replaceAll(attribute, attribute.replace(reference, await resolveFile(reference)))
  }
  if (!html.includes('id="panel-project"') || /<script/i.test(html))
    throw new Error('The Designs export does not contain the expected static page.')
  await fs.writeFile(output, html)
}

/** Runs inside the reference page; keep it free of outer references. */
export function drawReference(state) {
  const { tasks = [], states, records = [], profiles = [], app = false } = state
  const byId = (id) => document.getElementById(id)
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
  const esc = (text) => String(text).replace(/[&<>"]/g, (c) => entities[c])
  const svg = (id, cls = '', attrs = '') =>
    `<svg class="${cls}" aria-hidden="true" ${attrs}><use href="#${id}"/></svg>`
  const spinner = '<span class="spinner" aria-hidden="true"></span>'
  const dayTime = (iso) =>
    new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    )
  const time = (iso) => `<time>${dayTime(iso)}</time>`
  const icons = {
    ideas: 'i-state-backlog',
    backlog: 'i-state-backlog',
    todo: 'i-state-todo',
    'in-progress': 'i-state-started',
    done: 'i-state-done',
    cancelled: 'i-state-cancelled',
  }
  const priorities = [
    ['urgent', 'Urgent'],
    ['high', 'High'],
    ['medium', 'Medium'],
    ['low', 'Low'],
    ['none', 'None'],
  ]
  const closed = (id) => id === 'done' || id === 'cancelled'
  const find = (ref) => tasks.find((task) => task.ref === ref)
  const descending = (a, b) => b.ref.localeCompare(a.ref, undefined, { numeric: true })
  const resumable = (ref) =>
    records.some((record) => record.ref === ref && record.state !== 'completed')

  /* Shell: only the project panel is compared. */
  for (const panel of document.querySelectorAll('.main > .panel')) panel.hidden = true
  const panel = byId('panel-project')
  panel.hidden = false
  const view = state.view ?? 'list'
  const details = view === 'task'
  const listed = view === 'list' || (view === 'form' && tasks.length > 0)
  const ready = listed || details || view === 'form' || view === 'empty'
  byId('board-back').hidden = !details
  for (const id of ['board-new', 'board-voice', 'board-add']) byId(id).hidden = !ready || details
  byId('board-voice').innerHTML = svg('i-mic') + svg('i-sparkles', 'board__voice-ai')
  byId('board-voice').dataset.phase = ''
  byId('board-voice').setAttribute('aria-disabled', String(!state.voice))
  byId('board-sort-group').hidden = byId('board-search-box').hidden = !listed
  byId('board-session').hidden = view !== 'none'
  byId('board-refresh').hidden = view === 'none'
  byId('board-refresh').disabled = view === 'loading'
  byId('board-search').value = state.query ?? ''
  byId('board-clear').hidden = !state.query
  // Exh, /new and Sync are actions of the example project, not parts of the board.
  for (const action of [...document.querySelectorAll('.board__toolbar .toolbar__end > button')])
    if (action.id !== 'board-progress') action.remove()

  const launch = (ref) => `<div class="task__actions">
      <button type="button" class="tool-btn task__start" data-launch="start" data-ref="${ref}"${resumable(ref) ? ' disabled' : ''}>Start</button>
      ${
        resumable(ref)
          ? `<div class="tool-group"><button type="button" class="tool-btn" data-launch="resume" data-ref="${ref}">Resume</button>
        <button type="button" class="tool-btn" data-launch="menu" data-ref="${ref}">${svg('i-chevron-down')}</button></div>`
          : ''
      }</div>`
  const row = (
    task,
    { tag = 'li', lead = '', note = '' } = {},
  ) => `<${tag} class="task${closed(task.stateId) ? ' is-closed' : ''}" data-ref="${task.ref}">${lead}
      <button type="button" class="task__ref" data-open-task="${task.ref}">${task.ref}</button>
      <span class="task__main"><button type="button" class="task__title" data-open-task="${task.ref}">${esc(task.title)}</button>
        ${note}${state.drafts?.includes(task.ref) ? '<span class="task__draft">Draft</span>' : ''}</span>
      ${task.priority ? `<span class="task__priority"><span class="visually-hidden">Priority </span><span class="task__dot" data-priority="${task.priority}" aria-hidden="true"></span>${priorities.find(([id]) => id === task.priority)[1]}</span>` : ''}
      ${launch(task.ref)}
    </${tag}>`
  const contextRow = (task) => `<div class="task task--context" data-ref="${task.ref}">
      <button type="button" class="task__ref" data-open-task="${task.ref}">${task.ref}</button>
      <span class="task__main"><button type="button" class="task__title" data-open-task="${task.ref}">${esc(task.title)}</button>
        <span class="task__family">${svg(icons[task.stateId], 'board__icon', `data-group="${task.stateId}"`)}${states.find(({ id }) => id === task.stateId).name}</span></span>
    </div>`
  /** The rows of one status, as `rows` of kanban-subtasks.js. */
  const tree = (listed, query) => {
    const under = new Map()
    const roots = new Set()
    for (const task of listed) {
      const parent = find(task.parent)
      if (!parent) {
        roots.add(task)
        continue
      }
      under.set(parent, [...(under.get(parent) ?? []), task])
      if (!listed.includes(parent)) roots.add(parent)
    }
    const draw = (task) => {
      const own = under.get(task)
      const all = tasks.filter(({ parent }) => parent === task.ref)
      const done = all.filter(({ stateId }) => stateId === 'done').length
      const note = all.length
        ? `<span class="task__family">${all.length} subtask${all.length === 1 ? '' : 's'}${done ? `, ${done} done` : ''}</span>`
        : ''
      if (!own) return row(task, { note })
      const here = listed.includes(task)
      const open = !here || Boolean(query) || !state.folded?.includes(task.ref)
      const lead = `<button type="button" class="task__fold" data-fold="${task.ref}" aria-expanded="${open}"${query ? ' disabled' : ''}>${svg('i-chevron-right')}</button>`
      return `<li class="family">${here ? row(task, { tag: 'div', note, lead }) : contextRow(task)}${open ? `<ul class="family__list" role="list">${own.sort(descending).map(draw).join('')}</ul>` : ''}</li>`
    }
    return [...roots].sort(descending).map(draw).join('')
  }
  const groups = () => {
    const query = (state.query ?? '').trim().toLowerCase()
    const open = state.open ?? ['backlog', 'todo', 'in-progress']
    const html = states
      .map(({ id, name }) => {
        const rows = tasks
          .filter((task) => task.stateId === id && task.title.toLowerCase().includes(query))
          .sort(descending)
        if (query && !rows.length) return ''
        const expanded = Boolean(query) || open.includes(id)
        return `<section class="board__group"><h2 class="board__heading"><button type="button" class="board__toggle" data-group="${id}" aria-expanded="${expanded}"${query ? ' disabled' : ''}>
          ${svg('i-chevron-right', 'board__chevron')}${svg(icons[id], 'board__icon', `data-group="${id}"`)}
          <span>${name}</span> <span class="board__count">${rows.length}</span></button></h2>
        ${expanded && rows.length ? `<ul class="board__list" role="list">${tree(rows, query)}</ul>` : ''}</section>`
      })
      .join('')
    return (
      html || `<p class="board__empty">No matching tasks. Clear the search to see all tasks.</p>`
    )
  }
  const boardError = (text, action) =>
    `<section class="board__state" role="alert"><h2 class="board__error">${svg('i-alert')}Tasks could not be loaded</h2><p>${esc(text)}</p><div class="board__state-actions"><button type="button" class="button button--secondary">${action}</button></div></section>`
  const views = {
    none: () =>
      `<section class="board__state"><h2>No task list yet</h2><p>Keep tasks in a file in this project, or connect a tracker.</p><div class="board__state-actions"><button type="button" class="button button--primary">Use a local task list</button><button type="button" class="button button--secondary">Connect a tracker</button></div></section>`,
    loading: () =>
      `<p class="loading board__state board__state--loading" role="status">${spinner}Loading tasks…</p>`,
    error: () => boardError(state.message, state.messageAction ?? 'Try again'),
    empty: () =>
      `<section class="board__state"><h2>No tasks yet</h2><p>Click New task to add the first task of this project.</p></section>`,
  }
  byId('board').innerHTML = listed ? groups() : (views[view]?.() ?? '')
  byId('board').hidden = details

  /* Details and forms. */
  const label = (task) => `${task.ref} ${task.title}`
  const option = ([id, name], value) =>
    `<option value="${esc(id)}"${id === value ? ' selected' : ''}>${esc(name)}</option>`
  const field = (id, name, items, value) =>
    `<div class="field"><label class="field__label" for="${id}">${name}</label><span class="task-select"><select class="select" id="${id}">${items.map((item) => option(item, value)).join('')}</select>${svg('i-chevron-down')}</span></div>`
  const stateOptions = states.map(({ id, name }) => [id, name])
  const parentOptions = [
    ['', 'None'],
    ...[...tasks].sort(descending).map((task) => [task.ref, label(task)]),
  ]
  const required = '<span class="field__optional" aria-hidden="true">(required)</span>'
  const editForm = (
    task,
  ) => `<form class="task-view__edit" id="task-edit"><div class="field"><label class="field__label" for="edit-title">Title ${required}</label><input class="input" id="edit-title" type="text" value="${esc(task.title)}"></div>
      <div class="field"><label class="field__label" for="edit-description">Description</label><textarea class="textarea" id="edit-description">${esc(task.description)}</textarea>
        <p class="field__description" id="edit-note">The description is saved as plain text. Formatting from the tracker, such as headings, lists, and links, is not kept.</p></div>
      <div class="task-form__actions"><button type="submit" class="button button--primary" id="edit-save">Save</button><button type="button" class="button button--ghost">Cancel</button></div></form>`
  const text = (task) => {
    const parent = find(task.parent)
    return `<h2 class="task-view__title">${esc(task.title)}</h2>
      ${parent ? `<p class="task-view__parent"><span>Parent:</span> <button type="button" class="task-link">${esc(label(parent))}</button></p>` : ''}
      <h3>Description</h3>${task.description ? `<p class="task-view__text">${esc(task.description)}</p>` : '<p class="task-view__quiet">No description.</p>'}`
  }
  const view3 = byId('task-view')
  view3.hidden = !details
  if (details) {
    const task = find(state.task)
    const children = tasks.filter(({ parent }) => parent === task.ref).sort(descending)
    view3.innerHTML = `<div class="task-view__head"><div class="task-view__bar"><p class="task-view__ref">${task.ref}</p>${state.editing ? '' : '<button type="button" class="button button--secondary button--sm" data-task-action="edit">Edit</button>'}</div>${state.editing ? editForm(task) : text(task)}</div>
      <div class="task-view__side">${launch(task.ref)}${field('task-status', 'Status', stateOptions, task.stateId)}${field('task-priority', 'Priority', priorities, task.priority ?? 'none')}${field('task-parent', 'Parent', parentOptions, task.parent)}</div>
      <div class="task-view__body"><section><h3>Subtasks</h3>
      ${children.length ? `<ul class="task-view__subtasks" role="list">${children.map((child) => `<li><button type="button" class="task-link">${esc(label(child))}</button><span class="task-view__quiet">${states.find(({ id }) => id === child.stateId).name}</span></li>`).join('')}</ul>` : ''}
      <button type="button" class="button button--secondary button--sm">New subtask</button></section>
      <section><h3>Comments</h3><div class="task-view__comments">${
        task.comments
          .map(
            (comment) =>
              `<article class="comment"><p class="comment__head"><strong>${esc(comment.author)}</strong>${time(comment.at)}</p><p class="task-view__text">${esc(comment.text)}</p></article>`,
          )
          .join('') || '<p class="task-view__quiet">No comments.</p>'
      }</div></section></div>`
  }
  const form = byId('task-form')
  form.hidden = view !== 'form'
  if (view === 'form') {
    const draft = state.draft
    form.innerHTML = `<h2>New task</h2>
      <div class="task-form__row">${field('new-status', 'Status', stateOptions, draft.state)}${field('new-priority', 'Priority', priorities, 'medium')}${field('new-parent', 'Parent', parentOptions, '')}</div>
      <div class="field"><label class="field__label" for="new-title">Title ${required}</label><input class="input" id="new-title" type="text" value="${esc(draft.title)}"></div>
      <div class="field"><label class="field__label" for="new-description">Description <span class="field__optional">(optional)</span></label><textarea class="textarea" id="new-description">${esc(draft.description)}</textarea></div>
      <div class="task-form__actions"><button type="submit" class="button button--primary" id="new-create"${draft.title ? '' : ' disabled'}>Create</button><button type="button" class="button button--ghost" id="new-cancel">Cancel</button>
        <button type="button" class="button button--ghost" >${svg('i-mic')}<span>Dictation</span></button><button type="button" class="button button--ghost" aria-disabled="true">${svg('i-sparkles')}<span>AI Dictation</span></button></div>`
  }

  /* Start, Resume and the record list. */
  const problem = (content, button) =>
    `<div class="launch__problem">${content}<button type="button" class="button button--secondary button--sm">${button}</button></div>`
  const blocked = (record, tag, cls) =>
    record.state === 'blocked'
      ? `<${tag} class="${cls}">Blocked: <span>${esc(record.blockers)}</span></${tag}>`
      : ''
  if (state.dialog === 'start' || state.dialog === 'resume') {
    const resume = state.dialog === 'resume'
    const task = find(state.task)
    byId('launch-title').textContent =
      `${resume ? 'Resume' : 'Start'} task${state.draftLaunch ? ' without sending' : ''}`
    byId('launch-task').innerHTML =
      `<span class="task-id">${task.ref}</span> <span>${esc(task.title)}</span>`
    byId('launch-hint').hidden = !state.draftLaunch
    byId('launch-record').hidden = byId('launch-refresh').hidden = !resume
    const found = records.filter(
      (record) => record.ref === task.ref && record.state !== 'completed',
    )
    if (resume)
      byId('launch-record').innerHTML = !found.length
        ? problem('<p>No work record found for this task.</p>', 'Start task instead')
        : `<h3>Work record</h3><p class="launch__path">${esc(found[0].path)}</p>${blocked(found[0], 'p', 'launch__blocked')}${found[0].next ? `<p class="launch__quiet">Next: <span>${esc(found[0].next)}</span></p>` : ''}<p class="launch__quiet">Updated ${time(found[0].modified)}</p>`
    byId('launch-profiles').innerHTML = profiles.length
      ? `<fieldset class="fieldset"><legend class="fieldset__legend">AI profile</legend>${profiles.map(({ name }, i) => `<label class="launch__profile"><input type="radio" name="launch-profile"${i ? '' : ' checked'}>${svg({ 'Claude Code': 'i-claude', Codex: 'i-codex', Grok: 'i-grok' }[name])}<span class="launch__name">${name}</span>${i ? '' : '<span class="launch__default">Default</span>'}</label>`).join('')}</fieldset>`
      : problem('<p>This project has no AI profiles.</p>', 'Choose AI profiles')
    byId('launch-confirm').textContent =
      `${resume ? 'Resume' : 'Start'}${state.draftLaunch ? ' without sending' : ''}`
    byId('launch-confirm').disabled = !profiles.length || (resume && !found.length)
    byId('launch-window').showModal()
    byId('launch-cancel').focus()
  }
  if (state.dialog === 'records') {
    const items = records.filter((record) => record.state !== 'completed')
    byId('records-body').innerHTML =
      state.recordsPhase === 'unset'
        ? problem(
            '<p>No work record source is configured for this project. Choose one to resume tasks here.</p>',
            'Configure Resume',
          )
        : !items.length
          ? problem('<p>No unfinished work records in this project.</p>', 'Check again')
          : `<ul class="records-list" role="list">${items
              .map(
                (
                  record,
                ) => `<li><button type="button" class="records-list__item"><span class="records-list__title"><span class="task-id">${record.ref}</span> <span>${esc(record.title)}</span></span>
      ${blocked(record, 'span', 'records-list__more launch__blocked')}${record.next ? `<span class="records-list__more">Next: <span>${esc(record.next)}</span></span>` : ''}
      <span class="records-list__more">Updated ${time(record.modified)} <span class="records-list__path">${esc(record.path)}</span></span></button></li>`,
              )
              .join('')}</ul>`
    byId('records-window').showModal()
    byId('records-close').focus()
  }

  /* The message at the bottom of the board. */
  if (state.notice) {
    const toast = byId('toast')
    toast.innerHTML = `<span>${esc(state.notice)}</span>${state.undo ? '<button type="button" class="toast__undo">Undo</button>' : ''}`
    toast.classList.add('is-visible')
  }

  /* Context menus. */
  if (state.menu) {
    const menu = byId(state.menu.id)
    menu.hidden = false
    if (state.menu.name)
      menu.querySelectorAll('[data-draft] span').forEach((item, i) => {
        item.textContent = i ? `${state.menu.name} without sending` : state.menu.name
      })
    menu.style.left = `${state.menu.x}px`
    menu.style.top = `${state.menu.y}px`
  }

  /* Task progress. */
  const progress = byId('records-panel')
  byId('board-progress').setAttribute('aria-expanded', String(Boolean(state.progress)))
  progress.hidden = !state.progress
  if (state.progress) {
    const { chosen, details: open, completed, phase, message, scroll } = state.progress
    const kind = (record) => (record.error ? 'invalid' : record.state)
    const labels = {
      active: 'Active',
      blocked: 'Blocked',
      completed: 'Completed',
      invalid: 'Invalid record',
    }
    const mark = (record) =>
      `<span class="record-state" data-state="${kind(record)}">${record.error ? svg('i-alert') : ''}${labels[kind(record)]}</span>`
    const range = (value) =>
      esc(value).replace(/[A-Z]*\d+-[A-Z]*\d+/g, '<span class="records__range">$&</span>')
    const stepState = (record, i) =>
      i < record.done
        ? 'done'
        : i === record.done && record.state !== 'completed'
          ? 'current'
          : 'pending'
    const points = {
      done: svg('i-check'),
      current: '<span class="tl-step__current-mark"></span>',
      pending: '<span class="tl-step__num"></span>',
    }
    const marks = {
      done: svg('i-check', 'row__mark'),
      current: '<span class="row__mark row__mark--current"></span>',
      pending: '<span class="row__mark row__mark--pending"></span>',
    }
    const names = { done: 'Done', current: 'Current', pending: 'Pending' }
    const timeline = (record) =>
      `<div class="tl-wrap"><section class="tl" tabindex="0" data-steps="${record.steps.length}"><ol class="tl-steps">${record.steps
        .map((_, i) => {
          const at = stepState(record, i)
          const join =
            i === record.done - 1 && record.state !== 'completed'
              ? ' data-join="start"'
              : at === 'current' && i
                ? ' data-join="end"'
                : ''
          return `<li class="tl-step" data-state="${at}"${join}${at === 'current' ? ' aria-current="step"' : ''}><span class="tl-step__track"><span class="tl-step__point">${points[at]}</span></span><span class="tl-step__label">${range(record.short[i])}</span></li>`
        })
        .join('')}</ol></section></div>`
    const checklist = (record) =>
      `<p class="facts"><span>Checklist progress: ${record.done}/${record.steps.length}</span><span>Updated ${time(record.modified)}</span></p>
      <div class="checklist"><h4 class="checklist__title">Steps</h4><ol class="rows">${record.steps.map((name, i) => `<li class="row" data-state="${stepState(record, i)}">${marks[stepState(record, i)]}<span class="row__label">${range(name)}</span><span class="row__state">${names[stepState(record, i)]}</span></li>`).join('')}</ol></div>
      <p class="measure"><span class="measure__label">Measurements</span> No timing measurements recorded</p>`
    const detail = (record) => {
      const meta = record.blockers
        ? ''
        : `<div class="records__meta${record.archived ? ' records__meta--archived' : ''}">${mark(record)}${record.archived ? '<span class="record-state">Archived</span>' : ''}</div>`
      const title = `<h3><span class="task-id">${record.ref}</span> · <span>${range(record.title)}</span></h3>`
      if (record.error)
        return `<div class="progress__head">${title}${meta}</div><p class="records__quiet">${esc(record.error).replace(/`([^`]+)`/g, '<code class="code-inline">$1</code>')} Correct <button type="button" class="path">${svg('i-file')}<span class="path__dir">${esc(record.path.slice(0, record.path.lastIndexOf('/') + 1))}</span><span class="path__name">${esc(record.path.slice(record.path.lastIndexOf('/') + 1))}</span></button> to see its steps.</p>`
      const current =
        record.state === 'completed'
          ? ''
          : `<p class="progress__step"><span class="progress__step-count">Step ${record.done + 1}/${record.steps.length}</span> · <span><span class="progress__step-name">${range(record.short[record.done])}</span> · ${range(record.steps[record.done])}</span></p>`
      return `<div class="progress__head">${title}${meta}${record.blockers ? `<p class="records__blockers">Blocked: <span>${esc(record.blockers)}</span></p>` : ''}
        ${record.next ? `<p class="progress__next"><span class="progress__next-label">Next:</span> <span>${esc(record.next)}</span></p>` : ''}${current}
        <button type="button" class="disclose__btn" aria-expanded="${Boolean(open)}"><span>${open ? 'Hide details' : 'Show details'}</span>${svg('i-chevron-down', 'chev')}</button></div>${timeline(record)}${open ? `<div class="details">${checklist(record)}</div>` : ''}`
    }
    const shown = records.filter((record) => completed || record.state !== 'completed')
    const body = () => {
      if (phase === 'error')
        return `<div class="launch__problem" role="alert"><p class="launch__error">${svg('i-alert')}<span class="records__problem">Task progress could not be read. ${esc(message)}</span></p><button type="button" class="button button--secondary button--sm">${app ? 'Try again' : 'Open Step progress settings'}</button></div>`
      if (phase === 'unset')
        return problem(
          '<p>Task progress is not set up for this project.</p>',
          'Open Step progress settings',
        )
      if (!shown.length)
        return `<p class="records__quiet">No work records yet. A record appears here when an agent starts a task.</p>`
      const record = shown.find(({ id }) => id === chosen)
      return `<div class="records__columns"><ul class="records__list" role="list">${shown.map((item) => `<li><button type="button" class="records__item" aria-pressed="${item === record}"><span class="task-id">${item.ref}</span>${mark(item)} <span class="records__name">${range(item.title)}</span></button></li>`).join('')}</ul>
      <div class="records__detail">${record ? detail(record) : '<p class="records__quiet records__hint">Choose a task to see its steps.</p>'}</div></div>`
    }
    progress.innerHTML = `<header class="progress__head"><h2>Task progress</h2><div class="records__tools">${records.length && !phase ? `<label class="checkbox"><input class="checkbox__input" type="checkbox"${completed ? ' checked' : ''}><span>Show completed</span></label>` : ''}<button type="button" class="records__close">${svg('i-close')}</button></div></header>${body()}`
    for (const steps of progress.querySelectorAll('.tl'))
      steps.style.setProperty('--steps', steps.dataset.steps)
    const steps = progress.querySelector('.tl')
    const now = steps?.querySelector('[aria-current="step"]')
    if (now)
      steps.scrollLeft = Math.max(0, now.offsetLeft - (steps.clientWidth - now.offsetWidth) / 2)
    if (steps && scroll !== undefined) steps.scrollLeft = scroll
    const cue = (box) =>
      box?.classList.toggle(
        'has-scroll-bottom',
        box.scrollHeight - box.clientHeight - box.scrollTop > 2,
      )
    cue(progress)
    cue(progress.querySelector('.records__list'))
    if (steps) {
      const rest = steps.scrollWidth - steps.clientWidth
      steps.parentElement.classList.toggle('has-scroll-left', rest > 2 && steps.scrollLeft > 2)
      steps.parentElement.classList.toggle(
        'has-scroll-right',
        rest > 2 && steps.scrollLeft < rest - 2,
      )
    }
  }
  if (state.right) {
    byId('right-panel').hidden = false
    document.querySelector('.workspace').classList.add('has-right')
  }
}
