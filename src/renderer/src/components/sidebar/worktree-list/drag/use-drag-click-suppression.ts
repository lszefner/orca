import { useCallback, useEffect, type RefObject, type MouseEvent as ReactMouseEvent } from 'react'

export function useDragClickSuppression(suppressedPointerIdsRef: RefObject<number[]>) {
  const consumeDragClick = useCallback(
    (event: MouseEvent) => {
      if (
        event.detail === 0 ||
        !(event instanceof PointerEvent) ||
        !suppressedPointerIdsRef.current.includes(event.pointerId)
      ) {
        return false
      }
      suppressedPointerIdsRef.current = []
      return true
    },
    [suppressedPointerIdsRef]
  )

  const handleWorktreeRowClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (consumeDragClick(event.nativeEvent)) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    [consumeDragClick]
  )

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      // A new press starts a separate gesture, even immediately after a drop.
      if (suppressedPointerIdsRef.current.includes(event.pointerId)) {
        suppressedPointerIdsRef.current = []
      }
    }

    const handleClick = (event: MouseEvent): void => {
      if (!consumeDragClick(event)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
    }

    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('click', handleClick, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('click', handleClick, true)
    }
  }, [consumeDragClick, suppressedPointerIdsRef])

  return handleWorktreeRowClickCapture
}
