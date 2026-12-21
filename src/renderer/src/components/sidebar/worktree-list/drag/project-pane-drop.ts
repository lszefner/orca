import { resolveDropZone } from '@/components/tab-group/drag/tab-drop-zone'
import {
  PROJECT_PANE_DROP,
  type ProjectPaneDrop
} from '@/components/terminal/workbench/project-panes'
import type { WorktreePointerDrag } from './row-state'

const SURFACE = '[data-workspace-surface-id]:not([inert], [aria-hidden="true"])'

export function canDragToProjectPane(drag: WorktreePointerDrag): boolean {
  return (
    drag.pickedCopies.length === 1 &&
    Array.from(document.querySelectorAll<HTMLElement>(SURFACE)).some(
      (surface) => surface.dataset.workspaceSurfaceId !== drag.worktreeId
    )
  )
}

export function projectPaneAt(hit: Element | null): HTMLElement | null {
  return hit?.closest<HTMLElement>(SURFACE) ?? null
}

export function dropOnProjectPane(event: PointerEvent, drag: WorktreePointerDrag): boolean {
  const { clientX: x, clientY: y } = event
  const surface = projectPaneAt(document.elementFromPoint(x, y))
  const worktreeId = surface?.dataset.workspaceSurfaceId
  if (!surface || !worktreeId) {
    return false
  }
  // Even a center release must not fall through to a sidebar reorder at the same Y.
  const rect = surface.getBoundingClientRect()
  if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) {
    return true
  }
  const zone = resolveDropZone(rect, { x, y })
  if (zone !== 'center' && drag.pickedCopies.length === 1 && worktreeId !== drag.worktreeId) {
    const { id: targetId, hostId } = drag.pickedCopies[0]
    const edge = zone === 'up' ? 'top' : zone === 'down' ? 'bottom' : zone
    window.dispatchEvent(
      new CustomEvent<ProjectPaneDrop>(PROJECT_PANE_DROP, {
        detail: { worktreeId, targetId, hostId, edge }
      })
    )
  }
  return true
}
