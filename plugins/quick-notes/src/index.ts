import { isAbsolute } from 'node:path'
import { QUICK_NOTES_DIRECTORY_ENV } from '../../../src/shared/contracts/plugins-contract'
import { QUICK_NOTES_RPC_METHOD } from '../../../src/shared/contracts/quick-notes-contract'
import { RequestError, StdioRpc } from '../../shared/rpc'
import { NoteStore } from './note-store'

const API_VERSION = 2
let store: NoteStore | undefined

new StdioRpc(process.stdin, process.stdout, {
  async onRequest(method, params) {
    if (method === 'initialize') {
      if (params.apiVersion !== API_VERSION)
        throw new RequestError(-32602, 'Unsupported API version.')
      const directory = process.env[QUICK_NOTES_DIRECTORY_ENV]
      if (!directory || !isAbsolute(directory))
        throw new RequestError(-32602, 'The note directory is unavailable.')
      store = new NoteStore(directory)
      return { apiVersion: API_VERSION }
    }
    if (method === 'shutdown') return {}
    if (!store) throw new RequestError(-32002, 'Quick notes is starting.')
    if (method !== QUICK_NOTES_RPC_METHOD) throw new RequestError(-32601, 'Unknown method.')
    return store.invoke(params)
  },
  onNotification(method) {
    if (method === 'exit') process.exit(0)
  },
})

process.stdin.on('end', () => process.exit(0))
