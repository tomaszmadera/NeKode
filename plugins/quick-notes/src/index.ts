import { isAbsolute } from 'node:path'
import {
  type PluginEditorValue,
  QUICK_NOTES_DIRECTORY_ENV,
} from '../../../src/shared/contracts/plugins-contract'
import { RequestError, StdioRpc } from '../../shared/rpc'
import { NoteStore } from './note-store'

const API_VERSION = 2
const EDITOR_ID = 'note'
const SAVE_ACTION = 'save'
let store: NoteStore | undefined

function publish(value: PluginEditorValue): PluginEditorValue {
  rpc.notify('view/update', {
    view: {
      sections: [],
      editor: { id: EDITOR_ID, label: 'Note', saveActionId: SAVE_ACTION, ...value },
    },
  })
  return value
}

const rpc = new StdioRpc(process.stdin, process.stdout, {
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
    if (method !== 'action/invoke') throw new RequestError(-32601, 'Unknown method.')
    if (params.actionId !== SAVE_ACTION || params.targetId !== EDITOR_ID)
      throw new RequestError(-32602, 'Unknown editor action.')
    const editor = params.editor as
      | { kind?: unknown; text?: unknown; revision?: unknown }
      | undefined
    if (editor?.kind === 'read') return publish(store.read())
    if (editor?.kind === 'save') return publish(store.save(editor.text, editor.revision))
    throw new RequestError(-32602, 'Invalid editor action.')
  },
  onNotification(method) {
    if (method === 'exit') process.exit(0)
    if (method === 'initialized' && store) {
      try {
        publish(store.read())
      } catch (error) {
        rpc.notify('status/error', { message: (error as Error).message })
      }
    }
  },
})

process.stdin.on('end', () => process.exit(0))
