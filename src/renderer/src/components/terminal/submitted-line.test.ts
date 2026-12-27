import { Terminal } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { readSubmittedLine } from './submitted-line'

// Real xterm parser and buffer: styles, wrapping and cursor moves are its own.
async function submitted(stream: string, prompt = 'PS> ', cols = 40) {
  const terminal = new Terminal({ cols, rows: 6 })
  await new Promise<void>((resolve) => terminal.write(stream, resolve))
  return readSubmittedLine(terminal.buffer.active, prompt)
}

describe('the submitted command line (bottom-auxiliary-terminal Behaviour 20)', () => {
  it.each([
    ['a typed line', 'PS> npm run dev', 'npm run dev'],
    ['the cursor inside the line', 'PS> npm run dev\x1b[7D', 'npm run dev'],
    ['output above the prompt', 'done\r\nPS> npm test', 'npm test'],
    ['a coloured command', 'PS> \x1b[93mnpm\x1b[0m run dev', 'npm run dev'],
    ['a dim italic suggestion', 'PS> npm\x1b[97;2;3m run dev\x1b[0m\x1b[8D', 'npm'],
    ['a bright black suggestion', 'PS> npm\x1b[90m run dev\x1b[0m\x1b[8D', 'npm'],
    [
      'grey parameters of Windows PowerShell behind the cursor',
      'PS> npm \x1b[90m-w\x1b[0m web \x1b[90m-s\x1b[0m test\x1b[14D',
      'npm -w web -s test',
    ],
    [
      'a suggestion and a prompt at the right edge',
      'PS> npm\x1b[90m run\x1b[0m\x1b[35G12:30\x1b[8G',
      'npm',
    ],
    ['a prompt at the right edge', 'PS> npm\x1b[35G12:30\x1b[8G', 'npm'],
    ['wide gaps behind the cursor', 'PS> echo "a    b"\x1b[8D', 'echo "a    b"'],
    ['an empty line', 'PS> ', null],
    ['another prompt', '>>> 1 + 1', null],
  ])('reads %s', async (_name, stream, expected) => {
    expect(await submitted(stream)).toBe(expected)
  })

  it('reads nothing when the prompt is not known', async () => {
    expect(await submitted('PS> npm test', '')).toBeNull()
  })

  it.each(['', '\x1b[1A'])('adds no space where a wide character wraps', async (move) => {
    expect(await submitted(`PS> echo 日本語${move}`, 'PS> ', 12)).toBe('echo 日本語')
  })

  it('joins a wrapped line, also with the cursor in its first row', async () => {
    expect(await submitted('PS> node server.js --port 3000', 'PS> ', 12)).toBe(
      'node server.js --port 3000',
    )
    expect(await submitted('PS> node server.js --port 3000\x1b[2A', 'PS> ', 12)).toBe(
      'node server.js --port 3000',
    )
  })
})
