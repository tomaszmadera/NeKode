import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type DictationHotkeySurface,
  installDictationHotkey,
  registerDictationHotkeySurface,
  resolveDictationHotkeyTarget,
} from './hotkey'

// Expected results come from spec dictation-hotkey Behaviour 1-4 and AC1-AC3.

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  document.body.innerHTML = ''
})

function surface(id: string): { root: HTMLDivElement; entry: DictationHotkeySurface } {
  const root = document.createElement('div')
  root.id = id
  root.innerHTML = '<textarea></textarea><button type="button">b</button>'
  document.body.append(root)
  return { root, entry: { root: () => root, trigger: vi.fn() } }
}

function press(target: EventTarget, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'F8',
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

describe('resolveDictationHotkeyTarget', () => {
  it('prefers the surface that contains the focused element', () => {
    const a = surface('a')
    const b = surface('b')
    const field = b.root.querySelector('textarea') as HTMLTextAreaElement
    expect(resolveDictationHotkeyTarget([a.entry, b.entry], field)).toBe(b.entry)
  })

  it('falls back to the only shown surface when focus is on a non-editable element', () => {
    const a = surface('a')
    const hidden = surface('hidden')
    hidden.root.style.display = 'none'
    expect(resolveDictationHotkeyTarget([a.entry, hidden.entry], document.body)).toBe(a.entry)
    const outside = document.createElement('button')
    document.body.append(outside)
    expect(resolveDictationHotkeyTarget([a.entry, hidden.entry], outside)).toBe(a.entry)
  })

  it('has no target with several shown surfaces and focus outside them', () => {
    const a = surface('a')
    const b = surface('b')
    expect(resolveDictationHotkeyTarget([a.entry, b.entry], document.body)).toBeNull()
  })

  it('has no target when focus is in an editable element outside every surface', () => {
    const a = surface('a')
    const input = document.createElement('input')
    document.body.append(input)
    expect(resolveDictationHotkeyTarget([a.entry], input)).toBeNull()
  })

  it('ignores a surface inside a hidden ancestor or detached from the document', () => {
    const a = surface('a')
    const wrapper = document.createElement('div')
    wrapper.style.display = 'none'
    document.body.append(wrapper)
    wrapper.append(a.root)
    expect(resolveDictationHotkeyTarget([a.entry], document.body)).toBeNull()
    a.root.remove()
    expect(resolveDictationHotkeyTarget([a.entry], document.body)).toBeNull()
  })
})

describe('installDictationHotkey', () => {
  it('triggers the target once, consumes F8 before the focused element sees it, and consumes repeats without acting', () => {
    cleanups.push(installDictationHotkey(window))
    const a = surface('a')
    cleanups.push(registerDictationHotkeySurface(a.entry))
    const field = a.root.querySelector('textarea') as HTMLTextAreaElement
    const seen = vi.fn()
    field.addEventListener('keydown', seen)
    field.focus()

    const first = press(field)
    expect(a.entry.trigger).toHaveBeenCalledOnce()
    expect(first.defaultPrevented).toBe(true)
    const repeat = press(field, { repeat: true })
    expect(repeat.defaultPrevented).toBe(true)
    expect(a.entry.trigger).toHaveBeenCalledOnce()
    expect(seen).not.toHaveBeenCalled()
  })

  it.each([
    { ctrlKey: true },
    { altKey: true },
    { shiftKey: true },
    { metaKey: true },
    { key: 'F7' },
  ])('leaves %o alone', (init) => {
    cleanups.push(installDictationHotkey(window))
    const a = surface('a')
    cleanups.push(registerDictationHotkeySurface(a.entry))
    const event = press(a.root.querySelector('textarea') as HTMLTextAreaElement, init)
    expect(a.entry.trigger).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('does not consume F8 without a target and stops routing after unregistering', () => {
    cleanups.push(installDictationHotkey(window))
    const a = surface('a')
    const unregister = registerDictationHotkeySurface(a.entry)
    unregister()
    const event = press(document.body)
    expect(event.defaultPrevented).toBe(false)
    expect(a.entry.trigger).not.toHaveBeenCalled()
  })
})
