import { APP_STATE_KEY } from '@shared/ipc-contract'
import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage } from '../../lib/app-error-message'
import { isLeftPanelChord, isRightPanelChord } from '../../lib/panel-chords'
import type { ThemeId } from '../../lib/theme'
import {
  BOTTOM_REGION_SIZE,
  clampRegionSize,
  fitBottomRegion,
  LEFT_REGION_SIZE,
  type RegionSizeLimits,
  RIGHT_REGION_SIZE,
  useResizableRegion,
} from '../useResizableRegion'
import type { AppApi, SetNotice } from './useWorkspaceRuntime'

export type WorkspaceLayoutMode = 'two' | 'three'

/** Null lets the panel follow its current theme or viewport default. */
function parsePersistedSize(value: string | null, limits: RegionSizeLimits): number | null {
  if (value === null || value.trim().length === 0 || !Number.isFinite(Number(value))) {
    return null
  }
  return clampRegionSize(Number(value), limits)
}

function readViewport(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight }
}

export function parseWorkspaceLayout(value: string | null): WorkspaceLayoutMode {
  return value === 'three' ? 'three' : 'two'
}

/** Missing or any value other than `0` means shown (workspace-layout spec Behaviour 10). */
export function parsePanelOpen(value: string | null): boolean {
  return value !== '0'
}

/** Left and right panel width, layout mode, open flags, and bottom panel height. */
export function useLayoutRegions(app: AppApi, setNotice: SetNotice, theme: ThemeId) {
  const [chosenLeftWidth, setChosenLeftWidth] = useState<number | null>(null)
  const leftWidth =
    chosenLeftWidth ?? (theme === 'nekode-midnight' ? 264 : LEFT_REGION_SIZE.default)
  const [rightWidth, setRightWidth] = useState(RIGHT_REGION_SIZE.default)
  const [chosenBottomHeight, setChosenBottomHeight] = useState<number | null>(null)
  const [viewport, setViewport] = useState(readViewport)
  useEffect(() => {
    const onResize = (): void => setViewport(readViewport())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const { height: bottomHeight, max: bottomMaxHeight } = fitBottomRegion(
    chosenBottomHeight,
    viewport,
  )
  const [mode, setModeState] = useState<WorkspaceLayoutMode>('two')
  const [wideLeftOpen, setWideLeftOpen] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const leftDrawer = theme === 'nekode-midnight' && viewport.width <= 900
  if (!leftDrawer && drawerOpen) setDrawerOpen(false)
  const leftOpen = leftDrawer ? drawerOpen : wideLeftOpen
  const [rightOpen, setRightOpenState] = useState(true)
  const layoutTouchedRef = useRef(false)
  const leftOpenTouchedRef = useRef(false)
  const rightOpenTouchedRef = useRef(false)

  const persist = useCallback(
    (key: string, value: string, failure: string): void => {
      void app.state.set(key, value).catch((error: unknown) => {
        setNotice(errorMessage(error, failure))
      })
    },
    [app, setNotice],
  )

  const handleLeftResizeEnd = useCallback(
    (size: number): void => {
      persist(APP_STATE_KEY.leftRegionWidth, String(size), 'Failed to save the panel width.')
    },
    [persist],
  )

  const handleRightResizeEnd = useCallback(
    (size: number): void => {
      persist(APP_STATE_KEY.rightRegionWidth, String(size), 'Failed to save the panel width.')
    },
    [persist],
  )

  const handleBottomResizeEnd = useCallback(
    (size: number): void => {
      persist(APP_STATE_KEY.bottomRegionHeight, String(size), 'Failed to save the panel height.')
    },
    [persist],
  )

  // An empty value means that nobody set a height.
  const resetBottomHeight = useCallback((): void => {
    setChosenBottomHeight(null)
    persist(APP_STATE_KEY.bottomRegionHeight, '', 'Failed to save the panel height.')
  }, [persist])

  const restoreRegionSizes = useCallback(
    (savedLeftWidth: string | null, savedBottomHeight: string | null): void => {
      setChosenLeftWidth(parsePersistedSize(savedLeftWidth, LEFT_REGION_SIZE))
      setChosenBottomHeight(parsePersistedSize(savedBottomHeight, BOTTOM_REGION_SIZE))
    },
    [],
  )

  const restoreWorkspaceLayout = useCallback(
    (
      savedLayout: string | null,
      savedRightWidth: string | null,
      savedLeftOpen: string | null,
      savedRightOpen: string | null,
    ): void => {
      if (!layoutTouchedRef.current) {
        setModeState(parseWorkspaceLayout(savedLayout))
      }
      setRightWidth(
        parsePersistedSize(savedRightWidth, RIGHT_REGION_SIZE) ?? RIGHT_REGION_SIZE.default,
      )
      if (!leftOpenTouchedRef.current) {
        setWideLeftOpen(parsePanelOpen(savedLeftOpen))
      }
      if (!rightOpenTouchedRef.current) {
        setRightOpenState(parsePanelOpen(savedRightOpen))
      }
    },
    [],
  )

  const updateLeftOpen = useCallback(
    (update: (current: boolean) => boolean): void => {
      if (leftDrawer) {
        setDrawerOpen(update)
        return
      }
      leftOpenTouchedRef.current = true
      setWideLeftOpen((current) => {
        const open = update(current)
        if (current === open) {
          return current
        }
        persist(APP_STATE_KEY.leftRegionOpen, open ? '1' : '0', 'Failed to save the left panel.')
        return open
      })
    },
    [leftDrawer, persist],
  )

  const setLeftOpen = useCallback((open: boolean) => updateLeftOpen(() => open), [updateLeftOpen])
  const toggleLeft = useCallback(() => updateLeftOpen((current) => !current), [updateLeftOpen])

  const toggleRight = useCallback((): void => {
    const next = !(mode === 'three' && rightOpen)
    const nextMode = next ? 'three' : 'two'
    layoutTouchedRef.current = true
    rightOpenTouchedRef.current = true
    setModeState(nextMode)
    setRightOpenState(next)
    persist(APP_STATE_KEY.workspaceLayout, nextMode, 'Failed to save the layout.')
    persist(APP_STATE_KEY.rightRegionOpen, next ? '1' : '0', 'Failed to save the right panel.')
  }, [mode, rightOpen, persist])

  const toggleLeftRef = useRef(toggleLeft)
  toggleLeftRef.current = toggleLeft
  const toggleRightRef = useRef(toggleRight)
  toggleRightRef.current = toggleRight

  // Ctrl+B toggles the left panel, Ctrl+Alt+B toggles the right panel,
  // capture phase so it wins over a focused terminal or editor;
  // an open modal dialog swallows the chord.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat) {
        return
      }
      const isLeft = isLeftPanelChord(event)
      const isRight = isRightPanelChord(event)
      if (!isLeft && !isRight) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (document.querySelector('[aria-modal="true"]') !== null) {
        return
      }
      if (isLeft) {
        toggleLeftRef.current()
      } else {
        toggleRightRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [])

  const leftRegion = useResizableRegion({
    axis: 'x',
    minSize: LEFT_REGION_SIZE.min,
    maxSize: LEFT_REGION_SIZE.max,
    size: leftWidth,
    onSizeChange: setChosenLeftWidth,
    onResizeEnd: handleLeftResizeEnd,
  })
  const rightRegion = useResizableRegion({
    axis: 'x',
    edge: 'end',
    minSize: RIGHT_REGION_SIZE.min,
    maxSize: RIGHT_REGION_SIZE.max,
    size: rightWidth,
    onSizeChange: setRightWidth,
    onResizeEnd: handleRightResizeEnd,
  })
  const bottomRegion = useResizableRegion({
    axis: 'y',
    minSize: BOTTOM_REGION_SIZE.min,
    maxSize: bottomMaxHeight,
    size: bottomHeight,
    onSizeChange: setChosenBottomHeight,
    onResizeEnd: handleBottomResizeEnd,
  })

  return {
    mode,
    leftDrawer,
    leftOpen,
    rightOpen,
    leftWidth,
    rightWidth,
    bottomHeight,
    bottomMaxHeight,
    resetBottomHeight,
    leftRegion,
    rightRegion,
    bottomRegion,
    setLeftOpen,
    toggleLeft,
    toggleRight,
    restoreRegionSizes,
    restoreWorkspaceLayout,
  }
}
