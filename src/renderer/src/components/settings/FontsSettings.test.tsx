import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_TERMINAL_FONT_FAMILIES, DEFAULT_TERMINAL_FONT_SIZE } from '../../lib/terminal-font'
import { FontsSettings } from './FontsSettings'

afterEach(cleanup)

describe('FontsSettings', () => {
  it.each([
    ['empty name', '   '],
    ['disallowed character', 'Fira;Code'],
    ['longer than 100 characters', 'A'.repeat(101)],
  ])(
    'shows validation message and returns focus to text font on %s (settings-fonts.invalid)',
    (_case, invalidValue) => {
      const onFamiliesChange = vi.fn()
      render(
        <FontsSettings
          families={DEFAULT_TERMINAL_FONT_FAMILIES}
          size={DEFAULT_TERMINAL_FONT_SIZE}
          defaultSize={DEFAULT_TERMINAL_FONT_SIZE}
          onFamiliesChange={onFamiliesChange}
          onSizeChange={vi.fn()}
        />,
      )

      const textInput = screen.getByLabelText('Text font')
      const apply = screen.getByRole('button', { name: 'Apply' })
      fireEvent.change(textInput, { target: { value: invalidValue } })
      apply.focus()
      expect(document.activeElement).toBe(apply)

      fireEvent.click(apply)

      expect(screen.getByText('Enter a valid single font family name.')).toBeTruthy()
      expect(textInput.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(textInput)
      expect(onFamiliesChange).not.toHaveBeenCalled()
    },
  )

  it('returns focus to the icon font input when only icon font is invalid (settings-fonts.invalid)', () => {
    const onFamiliesChange = vi.fn()
    render(
      <FontsSettings
        families={DEFAULT_TERMINAL_FONT_FAMILIES}
        size={DEFAULT_TERMINAL_FONT_SIZE}
        defaultSize={DEFAULT_TERMINAL_FONT_SIZE}
        onFamiliesChange={onFamiliesChange}
        onSizeChange={vi.fn()}
      />,
    )

    const iconInput = screen.getByLabelText('Icon font')
    const apply = screen.getByRole('button', { name: 'Apply' })
    fireEvent.change(iconInput, { target: { value: 'Bad<Font>' } })
    apply.focus()

    fireEvent.click(apply)

    expect(screen.getByText('Enter a valid single font family name.')).toBeTruthy()
    expect(iconInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(iconInput)
    expect(onFamiliesChange).not.toHaveBeenCalled()
  })

  it('steps from the fractional theme default to adjacent integer sizes', () => {
    const onSizeChange = vi.fn()
    render(
      <FontsSettings
        families={DEFAULT_TERMINAL_FONT_FAMILIES}
        size={null}
        defaultSize={12.48}
        onFamiliesChange={vi.fn()}
        onSizeChange={onSizeChange}
      />,
    )

    expect(screen.getByText('12.48 px')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Smaller' }))
    fireEvent.click(screen.getByRole('button', { name: 'Larger' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
    expect(onSizeChange.mock.calls).toEqual([[12], [13], [null]])
  })
})
