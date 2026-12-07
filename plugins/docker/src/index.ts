// Entry of the bundled Docker plugin: NeKode host API version 1 over stdio.

import { RequestError, StdioRpc } from '../../shared/rpc'
import type { View } from './docker'
import { DockerPlugin, type ExecResult } from './plugin'

const API_VERSION = 1

let plugin: DockerPlugin | null = null

const rpc: StdioRpc = new StdioRpc(process.stdin, process.stdout, {
  async onRequest(method, params) {
    if (method === 'initialize') {
      if (params.apiVersion !== API_VERSION)
        throw new RequestError(-32602, `Unsupported apiVersion ${String(params.apiVersion)}`)
      plugin = new DockerPlugin({
        exec: (request) => rpc.request('host/exec', request) as Promise<ExecResult>,
        publish: (view: View) => rpc.notify('view/update', { view }),
        statusError: (message) => rpc.notify('status/error', { message }),
      })
      plugin.initialize(params.config, params.visible === true)
      return { apiVersion: API_VERSION }
    }
    if (!plugin) throw new RequestError(-32002, 'Not initialized')
    if (method === 'action/invoke') {
      await plugin.invoke(String(params.actionId), String(params.targetId))
      return {}
    }
    if (method === 'shutdown') {
      plugin.shutdown()
      return {}
    }
    throw new RequestError(-32601, `Unknown method ${method}`)
  },
  onNotification(method, params) {
    if (method === 'exit') process.exit(0)
    if (!plugin) return
    if (method === 'initialized') plugin.start()
    else if (method === 'config/changed') plugin.setConfig(params.config)
    else if (method === 'visibility/changed') plugin.setVisible(params.visible === true)
  },
})

// NeKode closed the pipe: nothing can reach the plugin any more.
process.stdin.on('end', () => process.exit(0))
