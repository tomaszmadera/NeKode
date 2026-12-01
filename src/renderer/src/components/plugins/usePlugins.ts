import type { PluginInfo, PluginsApi } from '@shared/contracts/plugins-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { useEffect, useState } from 'react'

/**
 * Live plugin list: the initial `plugins:list` answer, then every
 * `plugins:changed` push. A push that arrives first wins over the slower list.
 */
export function usePlugins(api: PluginsApi): { plugins: PluginInfo[]; error: string | null } {
  const [plugins, setPlugins] = useState<PluginInfo[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    let pushed = false
    const unsubscribe = api.onChanged((event) => {
      if (!alive) return
      pushed = true
      setPlugins(event.plugins)
      setError(null)
    })
    api.list().then(
      (list) => {
        if (alive && !pushed) setPlugins(list)
      },
      (reason: unknown) => {
        if (alive) setError(formatErrorMessage(reason, 'Cannot list plugins.'))
      },
    )
    return () => {
      alive = false
      unsubscribe()
    }
  }, [api])
  return { plugins, error }
}
