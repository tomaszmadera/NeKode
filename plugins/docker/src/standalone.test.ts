import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Builds the plugin with its real build config and runs the single .cjs file
// with Node over stdio, as NeKode does (plugin-system spec rules 7, 28).
const pluginRoot = resolve(import.meta.dirname, '..')
let outDir: string
let child: ChildProcess | null = null

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'nekode-docker-plugin-'))
  await build({ configFile: join(pluginRoot, 'vite.config.ts'), build: { outDir } })
}, 60_000)

afterAll(() => {
  child?.kill()
  rmSync(outDir, { recursive: true, force: true })
})

describe('bundled Docker plugin build', () => {
  it('starts standalone, answers initialize and publishes a view from host/exec output', async () => {
    const entry = join(outDir, 'index.cjs')
    expect(existsSync(entry)).toBe(true)
    const proc = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'] })
    child = proc
    const messages: Array<Record<string, unknown>> = []
    let buffer = ''
    const send = (message: Record<string, unknown>) =>
      proc.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    const view = new Promise<Record<string, unknown>>((resolveView, reject) => {
      proc.once('exit', (code) => reject(new Error(`plugin exited with ${code}`)))
      proc.stdout?.setEncoding('utf8')
      proc.stdout?.on('data', (chunk: string) => {
        buffer += chunk
        for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
          const message = JSON.parse(buffer.slice(0, i)) as Record<string, unknown>
          buffer = buffer.slice(i + 1)
          messages.push(message)
          if (message.id === 1 && message.result) send({ method: 'initialized' })
          if (message.method === 'host/exec')
            send({
              id: message.id,
              result: {
                exitCode: 0,
                stderr: '',
                stdout: `${JSON.stringify({ id: 'abc', names: 'web', image: 'nginx', state: 'running', status: 'Up', ports: '0.0.0.0:8080->80/tcp', project: 'demo' })}\n`,
              },
            })
          if (message.method === 'view/update')
            resolveView((message.params as { view: Record<string, unknown> }).view)
        }
      })
    })
    send({
      id: 1,
      method: 'initialize',
      params: {
        apiVersion: 1,
        host: { name: 'NeKode', version: '0.0.0', platform: process.platform },
        config: { source: 'local', refreshSeconds: 5 },
        visible: true,
      },
    })
    const published = await view
    expect(messages[0]).toEqual({ jsonrpc: '2.0', id: 1, result: { apiVersion: 1 } })
    expect(published.summary).toEqual({ text: 'Docker 1/1', tone: 'ok', short: '1/1 running' })
    const exit = new Promise<number | null>((resolveExit) => proc.once('exit', resolveExit))
    send({ id: 2, method: 'shutdown' })
    send({ method: 'exit' })
    expect(await exit).toBe(0)
  }, 20_000)
})
