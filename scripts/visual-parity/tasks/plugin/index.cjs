// Kanban plugin of the visual parity capture: answers from .nekode/board.json of the project.
'use strict'

const { readFileSync } = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

function answer(method, { project, params } = {}) {
  if (method === 'initialize') return { apiVersion: 3 }
  if (method === 'shutdown') return {}
  const board = JSON.parse(readFileSync(path.join(project.root, '.nekode', 'board.json'), 'utf8'))
  if (board.error) throw Object.assign(new Error(board.error), { code: 'network' })
  if (method === 'kanban/test') return { summary: 'Fixture' }
  if (method === 'kanban/listStates') return board.states
  if (method === 'kanban/listItems') return board.items
  const id = params?.itemId ?? params?.id ?? params?.ref
  const item = board.items.find((entry) => entry.id === id || entry.ref === id)
  if (method === 'kanban/getItem' && item) return item
  if (method === 'kanban/listComments') return board.comments[item.id]
  throw Object.assign(new Error(`The fixture does not answer ${method}.`), { code: 'internal' })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'exit') process.exit(0)
  if (id === undefined) return
  try {
    send({ id, result: answer(method, params) })
  } catch (error) {
    const code = error.code === 'network' ? 'network' : 'internal'
    send({ id, error: { code: -32000, message: error.message, data: { code } } })
  }
})
