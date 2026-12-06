import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

/** A scripted stand-in for a plugin process: lines in on stdin, lines out on stdout. */
export class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly pid: number
  exitCode: number | null = null
  killed = false
  readonly received: Array<Record<string, unknown>> = []
  private buffer = ''

  constructor(
    readonly command: string,
    readonly args: string[],
    readonly options: SpawnOptions,
    pid: number,
  ) {
    super()
    this.pid = pid
    this.stdin.setEncoding('utf8')
    this.stdin.on('data', (chunk: string) => {
      this.buffer += chunk
      for (let i = this.buffer.indexOf('\n'); i >= 0; i = this.buffer.indexOf('\n')) {
        const line = this.buffer.slice(0, i)
        this.buffer = this.buffer.slice(i + 1)
        const message = JSON.parse(line) as Record<string, unknown>
        this.received.push(message)
        this.emit('message', message)
      }
    })
  }

  send(message: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  raw(text: string): void {
    this.stdout.write(text)
  }

  /** Answers a host request (`initialize`, `shutdown`, `action/invoke`). */
  answer(method: string, result: unknown = {}): void {
    const request = [...this.received]
      .reverse()
      .find((m) => m.method === method && m.id !== undefined)
    if (!request) throw new Error(`no ${method} request`)
    this.send({ id: request.id, result })
  }

  methods(): string[] {
    return this.received.map((m) => String(m.method ?? 'response'))
  }

  exit(code = 0): void {
    if (this.exitCode !== null) return
    this.exitCode = code
    this.emit('exit', code, null)
    this.stdout.end()
    this.stderr.end()
    this.emit('close', code, null)
  }
}

export interface FakeSpawner {
  spawn(command: string, args: string[], options: SpawnOptions): ChildProcess
  children: FakeChild[]
  killed: FakeChild[]
  killTree(child: ChildProcess): void
  /** Called on every spawn; set to script the child. */
  onSpawn?: (child: FakeChild) => void
}

export function fakeSpawner(): FakeSpawner {
  const spawner: FakeSpawner = {
    children: [],
    killed: [],
    spawn(command, args, options) {
      const child = new FakeChild(command, args, options, 1000 + spawner.children.length)
      spawner.children.push(child)
      spawner.onSpawn?.(child)
      return child as unknown as ChildProcess
    },
    killTree(child) {
      const fake = child as unknown as FakeChild
      fake.killed = true
      spawner.killed.push(fake)
      fake.exit(137)
    },
  }
  return spawner
}

/** Writes `<dir>/plugin.json`. */
export function writeManifest(dir: string, manifest: Record<string, unknown>): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest))
  return dir
}

export function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'sample',
    name: 'Sample',
    version: '1.0.0',
    apiVersion: 1,
    invocation: { command: 'node', args: ['index.cjs'] },
    slots: ['titleBar', 'tab'],
    defaultSlots: ['titleBar'],
    configSchema: [],
    ...overrides,
  }
}

export class MemoryState {
  readonly values = new Map<string, string>()
  get(key: string): string | null {
    return this.values.get(key) ?? null
  }
  set(key: string, value: string): void {
    this.values.set(key, value)
  }
  delete(key: string): void {
    this.values.delete(key)
  }
  listPrefix(prefix: string): Array<{ key: string; value: string }> {
    return [...this.values]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, value }))
  }

  transaction<T>(operation: () => T): T {
    const previous = new Map(this.values)
    try {
      return operation()
    } catch (error) {
      this.values.clear()
      for (const [key, value] of previous) this.values.set(key, value)
      throw error
    }
  }
}

/** Reversible stand-in for Electron safeStorage. */
export const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(`enc(${text})`),
  decryptString: (data: Buffer) => data.toString().replace(/^enc\((.*)\)$/, '$1'),
}
