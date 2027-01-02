// Draws the panels and small windows into the static Designs page with the templates of
// notifications.js, usage.js, notes.js, plugins.js, add-project.js, teach-agents.js,
// transcript.js and settings.js (confirm window) at Designs bd1a618c288acba6054dcda9de16d7ac140cd66a.

/** Runs inside the reference page; keep it free of outer references. */
export function drawPanel(state) {
  const byId = (id) => document.getElementById(id)
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
  const esc = (text) => String(text).replace(/[&<>"]/g, (c) => entities[c])
  const svg = (id, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`
  const spinner = '<span class="spinner" aria-hidden="true"></span>'
  const placeUnder = (panel, button) => {
    const rect = button.getBoundingClientRect()
    const last = window.innerWidth - panel.offsetWidth - 12
    panel.style.left = `${Math.max(12, Math.min(rect.left, last))}px`
    panel.style.top = `${rect.bottom + 6}px`
  }

  /* Plugins */
  const dot = (tone) => `<span class="plugin-dot" data-tone="${tone}" aria-hidden="true"></span>`
  const markOf = ({ summary }) =>
    summary.tooltip
      ? `<span class="plugin-warning" data-tone="${summary.tone}">${svg('i-alert')}</span>`
      : dot(summary.tone)
  const actionIcons = { play: 'i-play', stop: 'i-stop', restart: 'i-refresh' }
  const viewHtml = (view) => {
    const { busy, failed } = state
    const buttons = (target, actions = [], waits = false) =>
      actions.length
        ? `<div class="plugin-actions">${actions
            .map(({ id, label, icon }) => {
              const runs = busy === `${target}/${id}`
              return `<button type="button" class="plugin-action" data-action="${id}" data-at="${esc(target)}/${id}"${runs ? ' aria-busy="true"' : ''}${waits ? ' aria-disabled="true"' : ''}>${runs ? spinner : svg(actionIcons[icon])}<span>${label}</span></button>`
            })
            .join('')}</div>`
        : ''
    const error = (target) =>
      failed?.target === target
        ? `<p class="plugin-error">${svg('i-alert')}<span>${esc(failed.text)}</span></p>`
        : ''
    const { notice, sections, emptyText } = view
    return (
      (notice
        ? `<p class="plugin-notice" data-tone="${notice.tone}">${notice.tone === 'neutral' ? '' : svg('i-alert')}<span>${esc(notice.text)}</span></p>`
        : '') +
      sections
        .map((section) => {
          const waits = section.items.some(({ id }) => busy?.startsWith(`${id}/`))
          return `<div class="plugin-section"><div class="plugin-section__head"><h3>${esc(section.title)}</h3>${buttons(section.id, section.actions, waits)}</div>
          <ul class="plugin-items" role="list">${section.items
            .map(
              (
                item,
              ) => `<li class="plugin-item"><div class="plugin-item__main"><p class="plugin-item__line"><span class="plugin-item__title">${esc(item.title)}</span><span class="plugin-status" data-tone="${item.status.tone}">${dot(item.status.tone)}${esc(item.status.label)}</span>${item.badges
                .map(
                  ({ label, href }) =>
                    `<button type="button" class="plugin-link" data-href="${esc(href)}">${esc(label)}</button>`,
                )
                .join('')}</p>
              <p class="plugin-item__subtitle">${esc(item.subtitle)}</p></div>${buttons(item.id, item.actions, Boolean(busy?.startsWith(`${item.id}/`)))}${error(item.id)}</li>`,
            )
            .join('')}</ul></div>`
        })
        .join('') +
      (sections.length ? '' : `<p class="plugin-empty">${esc(emptyText)}</p>`)
    )
  }
  const { view } = state
  byId('docker-chip').innerHTML =
    `${markOf(view)}<span class="usage-chip__label">${esc(view.summary.text)}</span>${svg('i-chevron-down', 'usage-chip__chevron')}`
  byId('docker-status').textContent = view.summary.short
  byId('docker-panel').querySelector('[data-plugin-body]').innerHTML = viewHtml(view)
  for (const [id, open] of [
    ['docker-left', state.leftOpen === true],
    ['docker-right', state.rightOpen !== false],
  ]) {
    const slot = byId(id)
    const body = slot.querySelector('[data-plugin-body]')
    slot.querySelector('.plugin-slot__head').setAttribute('aria-expanded', String(open))
    slot.querySelector('.plugin-slot__state').innerHTML =
      `${markOf(view)}<span>${esc(view.summary.short)}</span>`
    body.hidden = !open
    body.innerHTML = open ? viewHtml(view) : ''
  }

  /* The caption buttons, which a capture of the app does not have: their room or nothing */
  const controls = document.querySelector('.window-controls')
  if (state.caption === 'none') controls.style.display = 'none'
  if (state.caption === 'empty') controls.style.visibility = 'hidden'

  /* Usage */
  const ageText = (minutes) =>
    minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  const freshness = ({ ageMinutes: age }) =>
    `${state.usageFailed ? 'Not updated' : age <= 5 ? 'Fresh' : age <= 60 ? 'Aging' : 'Stale'} - ${ageText(age)} old`
  // Values kept after a failed read of the source are old, however new they are.
  const isOld = ({ ageMinutes }) => ageMinutes > 60 || Boolean(state.usageFailed)
  const resetText = ({ resetMinutes: minutes }) =>
    minutes >= 1440
      ? `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`
      : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  const avatar = (limit, sub) =>
    `<span class="usage-avatar${isOld(limit) ? ' is-stale' : limit.ageMinutes > 5 ? ' is-aging' : ''}" aria-hidden="true">${sub.label.slice(0, 2).toUpperCase()}</span>`
  const dayOf = ({ weekly, resetMinutes }) =>
    weekly ? Math.floor((7 * 1440 - resetMinutes) / 1440) : undefined
  const pace = (limit) => {
    const day = dayOf(limit)
    if (day === undefined) return null
    if (limit.percent < (day * 100) / 7) return `↑ ${Math.round((day * 100) / 7 - limit.percent)}pp`
    return limit.percent > ((day + 1) * 100) / 7 ? 'ahead' : null
  }
  const graphic = (limit) => {
    const today = dayOf(limit)
    if (today === undefined)
      return `<span class="usage-graphic"><span class="usage-bar"><span style="width:${limit.percent}%"></span></span></span>`
    const lead = pace(limit)
    return `<span class="usage-graphic">${Array.from({ length: 7 }, (_, i) => {
      const fill = Math.max(0, Math.min(100, limit.percent * 7 - i * 100))
      const cls =
        i === today
          ? ' is-today'
          : i < today && lead?.startsWith('↑')
            ? ' is-unused'
            : i > today && lead === 'ahead'
              ? ' is-ahead'
              : ''
      return `<span class="usage-slice${cls}"><span style="width:${fill}%"></span></span>`
    }).join('')}</span>`
  }
  const { subscriptions = [], usageErrors = [], usageMenu } = state
  const pinned = subscriptions.find(({ limits }) => limits.some(({ pin }) => pin))
  const pin = pinned?.limits.find((limit) => limit.pin)
  const chevron = svg('i-chevron-down', 'usage-chip__chevron')
  byId('usage-chip').innerHTML = pin
    ? `${avatar(pin, pinned)}<span class="usage-chip__label">${pin.label}</span>${graphic(pin)}<span class="usage-chip__pct">${pin.percent}%</span><span class="usage-chip__fresh">${freshness(pin)}</span>${chevron}`
    : `${svg('i-gauge', 'usage-chip__mark')}<span class="usage-chip__word">Usage</span>${chevron}`
  const head = (level, label) =>
    `<div class="usage-head usage-head--${level}"><h${level}>${esc(label)}</h${level}>${level === 3 && state.usageFailed ? '<span class="usage-head__error" aria-hidden="true">Error</span>' : ''}<button type="button" class="usage-more" data-at="more:${esc(label)}">⋯</button></div>`
  const usageRow = (limit, sub) => {
    const lead = pace(limit)
    const behind = lead?.startsWith('↑')
    return `<button type="button" class="usage-row${isOld(limit) ? ' is-old' : ''}" data-metric="${limit.id}" aria-pressed="${limit.pin === true}"><span class="usage-name">${avatar(limit, sub)}<span class="usage-name__text"><span>${limit.label}</span>${limit.ageMinutes > 5 || state.usageFailed ? `<span class="usage-name__age">${freshness(limit)}</span>` : ''}</span></span>${graphic(limit)}<strong>${limit.percent}%</strong><span class="usage-hint${behind ? ' is-behind' : ''}">${behind ? lead : resetText(limit)}</span></button>`
  }
  const usage = byId('usage-panel')
  usage.querySelector('.usage-panel__note').textContent =
    subscriptions.length || state.usageFailed ? '1 source' : '0 sources'
  usage
    .querySelector('.usage-panel__note')
    .insertAdjacentHTML(
      'afterend',
      usageErrors.length
        ? `<button type="button" class="usage-errors-toggle" aria-expanded="true">Errors (${usageErrors.length})</button>`
        : '',
    )
  byId('usage-message').textContent = state.usageMessage ?? ''
  byId('usage-rows').innerHTML =
    subscriptions.length || state.usageFailed
      ? `<div class="usage-source">${head(3, 'PDH')}${subscriptions.map((sub) => head(4, sub.label) + sub.limits.map((limit) => usageRow(limit, sub)).join('')).join('') || '<p class="usage-panel__message">No usage data yet</p>'}</div>`
      : '<p class="usage-panel__message usage-empty">No usage sources enabled.</p>'
  if (usageErrors.length)
    byId('usage-rows').insertAdjacentHTML(
      'afterend',
      `<section class="usage-errors"><div class="usage-errors__head"><span>Usage errors</span><button type="button" class="usage-more">${svg('i-close')}</button></div><div>${usageErrors.map((line) => `<p class="usage-panel__message">${esc(line)}</p>`).join('')}</div></section>`,
    )

  /* Quick notes */
  const button = (id, label, { cls = '', mark = '', disabled = false } = {}) =>
    `<button type="button" class="notes__btn ${cls}" data-note-action="${id}"${disabled ? ' disabled' : ''}>${mark ? svg(mark) : ''}${label}</button>`
  const { notes = [], note, dictation } = state
  const dictate =
    dictation === 'recording'
      ? button('stop', 'Stop dictation', { mark: 'i-stop' }) + button('cancel', 'Cancel')
      : dictation === 'transcribing'
        ? button('busy', 'Transcribing…', { disabled: true }) + button('cancel', 'Cancel')
        : button('dictate', 'Dictate note', {
            mark: 'i-mic',
            disabled: dictation === 'unavailable',
          })
  if (dictation === 'recording') {
    byId('notes-mic').dataset.state = dictation
    byId('notes-mic').innerHTML = svg('i-stop')
  }
  if (dictation === 'transcribing') {
    byId('notes-mic').dataset.state = dictation
    byId('notes-mic').setAttribute('aria-disabled', 'true')
    byId('notes-mic').innerHTML = spinner
  }
  const confirmation = (line) =>
    `<div class="notes__confirm"><p>Delete "${esc(line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line)}"? This cannot be undone.</p><div class="notes__group">${button('keep', 'Cancel')}${button('delete', 'Delete note', { cls: 'notes__btn--danger' })}</div></div>`
  const firstLine = (text) => text.split('\n').find((line) => line.trim())
  byId('notes-body').innerHTML = note
    ? `<div class="notes__bar">${button('back', 'Back to notes')}${note.fresh || state.confirming ? '' : button('ask-delete', 'Delete')}</div>${
        state.confirming
          ? confirmation(firstLine(note.text))
          : `<div class="notes__field"><label for="note-text">Note</label><textarea class="textarea" id="note-text" spellcheck="false">${esc(note.text)}</textarea></div><div class="notes__bar"><div class="notes__group">${button('save', 'Save', { cls: 'notes__btn--primary', disabled: !note.changed })}</div></div>`
      }`
    : `<div class="notes__bar">${button('new', 'New note', { cls: 'notes__btn--primary', mark: 'i-plus' })}<div class="notes__group">${dictate}</div></div>${
        dictation === 'unavailable'
          ? `<p class="notes__message">${esc(state.notesMessage)}</p>`
          : ''
      }${
        notes.length
          ? `<ul class="notes__list" role="list">${notes.map(({ id, text, day }) => `<li><button type="button" class="notes__row" data-note="${id}"><span class="notes__preview">${esc(firstLine(text))}</span><time class="notes__date">${day}</time></button></li>`).join('')}</ul>`
          : '<p class="notes__message">No notes yet.</p>'
      }`
  byId('notes-message').textContent =
    (dictation === 'unavailable' ? '' : state.notesMessage) ??
    (dictation === 'recording' ? 'Recording…' : '')

  /* Notifications */
  const kindIcons = { info: 'i-info', success: 'i-check', error: 'i-alert' }
  const notificationText = ({ kind, title, message, time }, timed) =>
    `${svg(kindIcons[kind], 'notification__icon')}<div class="notification__text"><p class="notification__title"><span>${esc(title)}</span>${timed ? `<time>${time}</time>` : ''}</p><p class="notification__message">${esc(message)}</p></div>`
  const { entries = [], unread = 0 } = state
  const count = byId('bell-count')
  count.hidden = !unread
  count.textContent = unread > 99 ? '99+' : unread
  byId('center-clear').disabled = entries.length === 0
  byId('center-body').innerHTML = entries.length
    ? `<ul class="center__list" role="list">${entries.map((entry) => `<li class="notification" data-kind="${entry.kind}">${notificationText(entry, true)}<button type="button" class="center__btn" data-dismiss>Dismiss</button></li>`).join('')}</ul>`
    : state.centerFailed
      ? `<div class="center__problem"><p class="center__error" role="alert">${svg('i-alert')}Cannot load notifications.</p><button type="button" class="button button--secondary button--sm" data-center-retry>Try again</button></div>`
      : '<p class="center__empty">No notifications</p>'
  for (const entry of state.popups ?? [])
    byId(entry.kind === 'error' ? 'popups-errors' : 'popups-status').insertAdjacentHTML(
      'beforeend',
      `<div class="notification popup" data-kind="${entry.kind}">${notificationText(entry, false)}<button type="button" class="popup__close">${svg('i-close')}</button></div>`,
    )

  /* Recovered transcript */
  if (state.transcript) {
    byId('panel-project').hidden = true
    byId('panel-session').hidden = false
    byId('acp-view').hidden = true
    byId('term-view').hidden = false
    const banner = byId('transcript')
    banner.innerHTML = `<div class="transcript__text"><p class="transcript__title">Recovered transcript for ${esc(state.transcript.label)}</p><p class="transcript__quote">"${esc(state.transcript.text)}"</p></div><div class="transcript__actions"><button type="button" class="button button--sm button--secondary" data-transcript="insert">Insert transcript</button><button type="button" class="button button--sm button--ghost" data-transcript="dismiss">Dismiss</button></div>`
    banner.hidden = false
  }

  /* Add Project */
  if (state.add) {
    const { add } = state
    const wsl = add.wsl ?? {}
    const window_ = byId('add-window')
    byId('add-location').value = add.location
    for (const part of window_.querySelectorAll('[data-location]'))
      part.hidden = part.dataset.location !== add.location
    byId('wsl-loading').hidden = wsl.state !== 'loading'
    byId('wsl-problem').hidden = !wsl.problem
    byId('wsl-reason').textContent = wsl.problem ?? ''
    byId('wsl-distribution').innerHTML = (wsl.distributions ?? [])
      .map((name) => `<option>${name}</option>`)
      .join('')
    for (const field of ['wsl-distribution', 'wsl-path']) byId(field).disabled = Boolean(wsl.off)
    byId('wsl-options').hidden = !wsl.options
    byId('wsl-options').innerHTML = (wsl.options ?? [])
      .map(
        (path, i) =>
          `<li class="add-options__item" role="option" aria-selected="${i === 0}">${esc(path)}</li>`,
      )
      .join('')
    for (const [id, value] of Object.entries(add.values ?? {})) byId(id).value = value
    for (const [id, text] of Object.entries(add.errors ?? {})) {
      byId(id).setAttribute('aria-invalid', 'true')
      byId(`${id}-error`).textContent = text
    }
    byId('add-problem').hidden = !add.problem
    byId('add-reason').textContent = add.problem ?? ''
    byId('add-registered').hidden = true
    const confirm = byId('add-confirm')
    const label =
      add.location === 'local'
        ? add.busy
          ? 'Choosing folder...'
          : 'Choose folder...'
        : add.busy
          ? 'Adding project...'
          : 'Add Project'
    confirm.innerHTML = `${add.busy ? spinner : ''}${label}`
    confirm.disabled = Boolean(wsl.off)
    if (add.busy) {
      confirm.setAttribute('aria-busy', 'true')
      confirm.setAttribute('aria-disabled', 'true')
      byId('add-cancel').disabled = true
      byId('add-busy').textContent = `${label} Wait for this step to finish.`
      for (const field of window_.querySelectorAll('input, select')) field.disabled = true
    }
    window_.showModal()
  }

  /* Teach agents */
  if (state.teach) {
    const { about, path, origin, text, diff, profiles, notice = '', error = '' } = state.teach
    const sign = { same: ' ', remove: '-', add: '+' }
    byId('teach-about').textContent = about
    byId('teach-body').innerHTML = `
      <p>File: <code>${esc(path)}</code></p>
      ${diff ? `<p class="teach__warning">This replaces ${esc(path)}.</p>` : '<p>This creates a new file.</p>'}
      <p class="teach__origin">${esc(origin)}</p><p>Text to write:</p>
      <pre class="teach__code">${esc(text)}</pre>
      ${diff ? `<p>Changes to the current file:</p><pre class="teach__code">${diff.map(([kind, line]) => `<span class="teach__line" data-diff="${kind}">${sign[kind]}${esc(line)}\n</span>`).join('')}</pre>` : ''}
      <p>Writing this file installs and configures nothing. Agents that do not read project skills ignore it.</p>
      <p>Agents that can read a project skill:</p>
      ${profiles.length ? `<ul class="teach__profiles">${profiles.map((name) => `<li>${esc(name)}</li>`).join('')}</ul>` : '<p>No agent profile is selected for this project.</p>'}`
    byId('teach-notice').textContent = notice
    byId('teach-error').textContent = error
    if (state.teachBusy) {
      byId('teach-confirm').setAttribute('aria-busy', 'true')
      byId('teach-confirm').textContent = 'Writing skill file…'
    }
    byId('teach-window').showModal()
  }

  /* Confirmation */
  if (state.confirm) {
    const { title, body, label, danger, off } = state.confirm
    byId('confirm-title').textContent = title
    byId('confirm-text').innerHTML = body
      .map((text) => `<p class="launch__quiet">${esc(text)}</p>`)
      .join('')
    if (off) byId('confirm-yes').setAttribute('aria-disabled', 'true')
    byId('confirm-yes').textContent = label
    byId('confirm-yes').className = `button ${danger ? 'button--danger' : 'button--primary'}`
    byId('confirm-window').showModal()
  }

  /* The open window */
  const chips = { usage: 'usage-chip', docker: 'docker-chip', notes: 'notes-chip' }
  if (chips[state.open]) {
    const panel = byId(`${state.open}-panel`)
    panel.showModal()
    byId(chips[state.open]).setAttribute('aria-expanded', 'true')
    placeUnder(panel, byId(chips[state.open]))
  }
  if (state.open === 'center') {
    const center = byId('center')
    center.showModal()
    const { right, top } = byId('bell').getBoundingClientRect()
    center.style.left = `${Math.max(12, Math.min(right, window.innerWidth - 12) - center.offsetWidth)}px`
    center.style.bottom = `${window.innerHeight - top + 6}px`
    center.style.maxHeight = `${top - 18}px`
  }
  if (usageMenu) {
    usage.insertAdjacentHTML(
      'beforeend',
      `<div class="context-menu usage-menu" id="usage-menu" role="menu"><button type="button" class="context-menu__item" role="menuitem"><span>Refresh ${usageMenu}</span><span class="usage-menu__state">Ready</span></button></div>`,
    )
    const at = usage
      .querySelector(`[data-at="more:${usageMenu.split(' in ')[0]}"]`)
      ?.getBoundingClientRect()
    if (at) Object.assign(byId('usage-menu').style, { left: `${at.left}px`, top: `${at.bottom}px` })
  }
  if (state.noteMenu) {
    const at = document.querySelector('.notes__row').getBoundingClientRect()
    byId('note-menu').hidden = false
    Object.assign(byId('note-menu').style, { left: `${at.left + 40}px`, top: `${at.top + 12}px` })
  }
  if (state.right) {
    byId('right-panel').hidden = false
    document.querySelector('.workspace').classList.add('has-right')
  }
}
