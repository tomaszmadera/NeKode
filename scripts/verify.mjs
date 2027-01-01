// Runs package.json scripts by name without needing pnpm on PATH, so the
// harness verification gates work the same on Windows and Linux. A
// `pnpm run <name>` step expands to that script's own steps; every other step
// runs in the platform shell with node_modules/.bin first on PATH.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { localWindows } from './local-windows.mjs'

const NESTED_RUN = /^pnpm run (\S+)$/
const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** The flat command list for one script, with nested `pnpm run` steps expanded. */
export function expandScript(scripts, name, seen = []) {
  if (seen.includes(name)) throw new Error(`script cycle: ${[...seen, name].join(' -> ')}`)
  const body =
    name === 'verify' && scripts.verify === 'node scripts/verify.mjs verify'
      ? scripts['verify:checks']
      : scripts[name]
  if (typeof body !== 'string') throw new Error(`unknown package.json script: ${name}`)
  return body
    .split('&&')
    .map((step) => step.trim())
    .flatMap((step) => {
      const nested = NESTED_RUN.exec(step)
      return nested ? expandScript(scripts, nested[1], [...seen, name]) : [step]
    })
}

export function runSteps(names) {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const steps = names.flatMap((name) => expandScript(scripts, name))
  const env = { ...process.env }
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  env[pathKey] = [join(root, 'node_modules', '.bin'), env[pathKey]].filter(Boolean).join(delimiter)
  for (const step of steps) {
    console.log(`> ${step}`)
    const result = spawnSync(step, { cwd: root, env, shell: true, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) {
      console.error(`failed (exit ${result.status ?? result.signal}): ${step}`)
      return result.status ?? 1
    }
  }
  return 0
}

function main(names) {
  if (names.length === 0) throw new Error('usage: node scripts/verify.mjs <script> [<script> ...]')
  if (!localWindows || !names.some((name) => name === 'verify' || name === 'verify:checks')) {
    process.exitCode = runSteps(names)
    return
  }
  // The supervisor owns the job. Closing its private pipe cancels even if
  // Windows terminates this launcher without delivering a console event.
  const queue = spawn('python3', ['-I', 'scripts/verify_queue.py', process.execPath, ...names], {
    cwd: root,
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  const cancel = () => queue.stdin.end()
  process.on('SIGINT', cancel)
  process.on('SIGBREAK', cancel)
  process.on('SIGTERM', cancel)
  queue.on('error', (error) => {
    console.error(
      `Cannot start verification queue. Install Python 3 on PATH as python3: ${error.message}`,
    )
  })
  queue.on('close', (code) => {
    process.exitCode = code ?? 1
  })
}

if (import.meta.main) main(process.argv.slice(2))
