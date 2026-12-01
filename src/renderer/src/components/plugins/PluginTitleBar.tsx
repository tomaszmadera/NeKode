import {
  PLUGIN_STATUS_LABEL,
  type PluginInfo,
  type PluginsApi,
} from '@shared/contracts/plugins-contract'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { pluginsInSlot } from './PluginSlots'
import { PluginViewBody } from './PluginView'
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
}: {
  plugins: PluginInfo[]
  api: PluginsApi
}): React.JSX.Element | null {
  const shown = titleBarPlugins(plugins)
  if (shown.length === 0) return null
  return (
    <>
      {shown.map((plugin) => (
        <PluginTitleBarItem key={plugin.id} plugin={plugin} api={api} />
      ))}
    </>
  )
}

function PluginTitleBarItem({
  plugin,
  api,
}: {
  plugin: PluginInfo
  api: PluginsApi
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 12, top: 46 })
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const titleId = useId()
  const summary = plugin.view?.summary
  const tone =
    summary?.tone ??
    (plugin.status === 'error' || plugin.status === 'crashed' ? 'error' : 'neutral')
  const label = summary?.text ?? plugin.name

  useEffect(() => {
    if (!open) return
    const rect = trigger.current?.getBoundingClientRect()
    if (rect)
      setPosition({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 412)),
        top: rect.bottom + 6,
      })
    dialog.current?.focus()
  }, [open])

  function close(): void {
    setOpen(false)
    trigger.current?.focus()
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="plugin-trigger no-drag"
        title={summary?.tooltip ?? plugin.error ?? undefined}
        aria-label={`${plugin.name}: ${summary?.text ?? PLUGIN_STATUS_LABEL[plugin.status]}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={`plugin-dot plugin-tone-${tone}`} aria-hidden="true" />
        <span className="plugin-trigger-text">{label}</span>
        <span aria-hidden="true">⌄</span>
      </button>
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
                  <span className="plugin-head-note">{PLUGIN_STATUS_LABEL[plugin.status]}</span>
                  <button type="button" aria-label={`Close ${plugin.name}`} onClick={close}>
                    ×
                  </button>
                </header>
                <PluginViewBody plugin={plugin} api={api} />
              </section>
            </>,
            document.body,
          )
        : null}
    </>
  )
}
