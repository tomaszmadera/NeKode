import { expect, it } from 'vitest'
import { shorten } from './shorten'

it('keeps a text that fits and shortens a longer one with an ellipsis', () => {
  expect(shorten('12345', 5)).toBe('12345')
  expect(shorten('123456', 5)).toBe('1234…')
})

it('never cuts an emoji in half', () => {
  expect(shorten('abc😀def', 5)).toBe('abc…')
})
