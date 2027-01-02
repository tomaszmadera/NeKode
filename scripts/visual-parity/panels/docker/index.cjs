// Plugin view of the visual parity capture: publishes view.json and never runs Docker.
'use strict'

const { readFileSync } = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

let published = ''
function publish() {
  let text
  try {
    text = readFileSync(path.join(__dirname, 'view.json'), 'utf8')
    if (text === published) return
    send({ method: 'view/update', params: { view: JSON.parse(text) } })
    published = text
  } catch {
    // The capture is writing the file: the next turn reads it whole.
  }
}

createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { id, method, params } = JSON.parse(line)
    if (method === 'exit') process.exit(0)
    if (method === 'initialized') setInterval(publish, 100)
    if (id === undefined) return
    if (method === 'initialize') send({ id, result: { apiVersion: 3 } })
    else if (method === 'shutdown') send({ id, result: {} })
    else if (params.targetId === 'reports-db') {
      const message = 'Bind for 0.0.0.0:5432 failed: port is already allocated.'
      send({ id, error: { code: -32000, message } })
    }
    // Every other action keeps running, so the busy state can be captured.
  })
  .on('close', () => process.exit(0))
