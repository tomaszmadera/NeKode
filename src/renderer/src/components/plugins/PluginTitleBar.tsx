import type { NotificationsApi } from '@shared/contracts/notifications-contract'
import {
  PLUGIN_STATUS_LABEL,
  type PluginInfo,
  type PluginsApi,
  QUICK_NOTES_PLUGIN_ID,
} from '@shared/contracts/plugins-contract'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { Icon } from '../../lib/icons'
import { TaskIcon } from '../kanban/TaskIcon'
import { PluginEditorField } from './PluginEditorField'
import {
  PluginSummaryMark,
  pluginDialogHeaderState,
  pluginsInSlot,
  pluginTriggerLabel,
} from './PluginSlots'
import { PluginViewBody } from './PluginView'
import { QuickNotesPanel } from './QuickNotesPanel'
import { usePluginEditor } from './usePluginEditor'
import { useQuickNotes } from './useQuickNotes'
import './plugins.css'

/**
 * Plugins shown for the active project whose `Display in` includes the title
 * bar (spec rules 21, 23).
 */
export function titleBarPlugins(plugins: PluginInfo[]): PluginInfo[] {
  return pluginsInSlot(plugins, 'titleBar')
}

export function PluginTitleBar({
  plugins,
  api,
  notify,
  dictation,
  desktopDictation,
  closeSignal,
}: {
  plugins: PluginInfo[]
  api: PluginsApi
  /** Global notifications; Quick notes reports its copy result here (notifications rule 22). */
  notify: NotificationsApi['show']
  dictation?: UseDictationReturn
  desktopDictation?: DesktopDictationControl
  /** A new number closes the open panel. */
  closeSignal?: number
}): React.JSX.Element | null {
  const quickNotes = plugins.find(
    (plugin) => plugin.id === QUICK_NOTES_PLUGIN_ID && plugin.source === 'bundled',
  )
  return (
    <>
      {plugins
        .filter((plugin) => plugin !== quickNotes && plugin.slots.includes('titleBar'))
        .map((plugin) => (
          <PluginTitleBarItem
            key={`${plugin.id}:${plugin.source}`}
            plugin={plugin}
            api={api}
            notify={notify}
            closeSignal={closeSignal}
          />
        ))}
      <PluginTitleBarItem
        plugin={quickNotes}
        api={api}
        notify={notify}
        quickNotes
        dictation={dictation}
        desktopDictation={desktopDictation}
        closeSignal={closeSignal}
      />
    </>
  )
}

function PluginTitleBarItem({
  plugin,
  api,
  notify,
  quickNotes = false,
  dictation,
  desktopDictation,
  closeSignal,
}: {
  plugin: PluginInfo | undefined
  api: PluginsApi
  notify: NotificationsApi['show']
  quickNotes?: boolean
  dictation?: UseDictationReturn
  desktopDictation?: DesktopDictationControl
  /** A new number closes the open panel. */
  closeSignal?: number
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 12, top: 46 })
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const titleId = useId()
  const statusDescriptionId = useId()
  const shown = plugin?.shown === true && plugin.displaySlots.includes('titleBar')
  const editor = usePluginEditor(quickNotes ? undefined : plugin, api)
  const noteInstanceId = shown ? plugin?.quickNotesInstanceId : undefined
  const notes = useQuickNotes(
    noteInstanceId,
    quickNotes && open && shown,
    api,
    notify,
    quickNotes ? dictation : undefined,
    quickNotes ? desktopDictation : undefined,
  )
  const notesAtRisk = notes.atRisk
  const [quitWarningError, setQuitWarningError] = useState(false)
  const quickNotesReady = Boolean(noteInstanceId)
  const dictationState = notes.dictation.state
  const dictationBusy =
    dictationState === 'preparing' ||
    dictationState === 'transcribing' ||
    dictationState === 'saving'
  const dictationDisabled =
    quickNotes &&
    (dictationBusy ||
      (dictationState !== 'recording' &&
        (!quickNotesReady || Boolean(notes.dictation.unavailableReason))))
  const dictationLabel =
    dictationState === 'recording'
      ? 'Stop dictation'
      : dictationState === 'preparing'
        ? 'Starting…'
        : dictationState === 'transcribing'
          ? 'Transcribing…'
          : dictationState === 'saving'
            ? 'Saving…'
            : 'Dictate note'
  const dictationError = dictationState === 'idle' ? notes.dictation.error : undefined
  const dictationTitle =
    notes.dictation.unavailableReason ??
    notes.dictation.busyReason ??
    (!quickNotesReady ? (plugin?.error ?? 'Quick notes is unavailable.') : undefined) ??
    (dictationState === 'recording'
      ? 'Stop dictation'
      : dictationBusy
        ? (notes.dictation.status ?? dictationLabel)
        : (dictationError ?? notes.dictation.status ?? 'Dictate note'))
  const summary = plugin?.view?.editor ? undefined : plugin?.view?.summary
  const label = summary?.text ?? plugin?.name

  useLayoutEffect(() => {
    if (!quickNotes) return
    let active = true
    void api.setQuickNotesQuitWarning(notesAtRisk).then(
      () => {
        if (active) setQuitWarningError(false)
      },
      () => {
        if (active) setQuitWarningError(notesAtRisk)
      },
    )
    return () => {
      active = false
    }
  }, [api, notesAtRisk, quickNotes])

  useEffect(() => {
    if (!shown) setOpen(false)
  }, [shown])

  // The shell opens a form under the panel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new number is the request to close.
  useEffect(() => setOpen(false), [closeSignal])

  useEffect(() => {
    if (!open || !shown) return
    const rect = trigger.current?.getBoundingClientRect()
    if (rect)
      setPosition({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 412)),
        top: rect.bottom + 6,
      })
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus()
  }, [open, shown])

  // Disabling the focused action button blurs it to the document, so Escape
  // never reaches the dialog handler. A bubble listener still loses to a
  // nested capture handler such as the Quick notes menu.
  useEffect(() => {
    if (!open || !shown) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target
      if (target instanceof Element && target.closest('.plugin-panel')) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, shown])

  function close(): void {
    setOpen(false)
    trigger.current?.focus()
  }

  if (!plugin || !shown) return null

  const quickNotesStatusText = `Plugin status: ${PLUGIN_STATUS_LABEL[plugin.status]}`

  return (
    <>
      {quickNotes && (
        <button
          type="button"
          className={`plugin-trigger plugin-dictation-trigger no-drag${dictationError ? ' plugin-dictation-error' : ''}`}
          aria-label={`${plugin.name}: ${dictationLabel}`}
          title={dictationTitle}
          data-state={dictationState}
          disabled={dictationDisabled}
          aria-disabled={notes.dictation.busyReason !== null || undefined}
          aria-busy={dictationBusy}
          onClick={() => {
            if (dictationDisabled) return
            if (dictationState === 'recording') notes.dictation.stop()
            else if (dictationState === 'idle') notes.dictation.start()
          }}
        >
          {dictationState === 'recording' ? (
            <TaskIcon icon={Icon.stop} size={14} />
          ) : dictationBusy ? (
            <Icon.running size={14} className="nk-spinner animate-spin" aria-hidden />
          ) : (
            <TaskIcon icon={Icon.dictation} size={14} />
          )}
        </button>
      )}
      <button
        ref={trigger}
        type="button"
        className="plugin-trigger no-drag"
        title={quickNotes ? quickNotesStatusText : (summary?.tooltip ?? plugin.error ?? undefined)}
        aria-label={quickNotes ? 'Open Quick notes' : pluginTriggerLabel(plugin)}
        aria-describedby={quickNotes ? statusDescriptionId : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {quickNotes ? null : <PluginSummaryMark plugin={plugin} />}
        <span className="plugin-trigger-text">{label}</span>
        <span className="nk-trigger-chevron" aria-hidden="true">
          ⌄
        </span>
      </button>
      {quickNotes ? (
        <span id={statusDescriptionId} className="sr-only">
          {quickNotesStatusText}
        </span>
      ) : null}
      {open
        ? createPortal(
            <>
              <div className="plugin-backdrop no-drag" onMouseDown={close} aria-hidden="true" />
              <section
                ref={dialog}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                className="plugin-panel no-drag"
                style={position}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    close()
                  }
                }}
              >
                <header>
                  <h2 id={titleId}>{plugin.name}</h2>
                  <span className="plugin-head-note">{pluginDialogHeaderState(plugin)}</span>
                  <button type="button" aria-label={`Close ${plugin.name}`} onClick={close}>
                    ×
                  </button>
                </header>
                {quickNotes ? (
                  <QuickNotesPanel
                    notes={notes}
                    ready={Boolean(noteInstanceId)}
                    error={plugin.error}
                  />
                ) : (
                  <PluginViewBody
                    plugin={plugin}
                    api={api}
                    editor={
                      editor.ready && plugin.view?.editor ? (
                        <PluginEditorField label={plugin.view.editor.label} draft={editor} />
                      ) : undefined
                    }
                  />
                )}
                {quitWarningError && (
                  <p className="plugin-error" role="alert">
                    Save the draft before closing NeKode.
                  </p>
                )}
              </section>
            </>,
            document.body,
          )
        : null}
    </>
  )
}
