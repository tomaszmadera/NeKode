import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { RightPanel } from './RightPanel'

describe('RightPanel', () => {
  afterEach(cleanup)

  it('has only a left border in an attached theme', () => {
    render(
      <RightPanel width={280} floating={false} onResizeStart={() => {}} onResizeNudge={() => {}}>
        content
      </RightPanel>,
    )
    const classes = screen.getByTestId(TEST_ID.rightRegion).classList
    expect(classes.contains('border-l')).toBe(true)
    expect(classes.contains('m-2')).toBe(false)
  })
})
