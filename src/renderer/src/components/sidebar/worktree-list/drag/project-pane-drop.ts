import { resolveQualifiedWorktreeExecutionOwner } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { worktreeOwnerIdentity } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { useAppStore } from '@/store'
import {
  resolveQualifiedIndexedFolderWorkspace,
  selectFolderWorkspaceCopies
} from '@/store/workspaces/catalog/folder-workspace-record-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { resolveDropZone } from '@/components/tab-group/drag/tab-drop-zone'
import {
  PROJECT_PANE_DROP,
  type ProjectPaneDrop
} from '@/components/terminal/workbench/project-panes'
import type { DraggedWorktreeCopies } from './dragged-worktree-copies'
import type { WorktreePointerDrag } from './row-state'

const SURFACE = '[data-workspace-surface-id]:not([inert], [aria-hidden="true"])'

export function projectPaneDragOwner(
  copy: DraggedWorktreeCopies[number]
): WorktreePointerDrag['projectPaneOwner'] {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(copy.id)
  if (scope?.type === 'folder') {
    // The sidebar copy defaults unstamped folders to local, losing inherited hosts.
    const { folderWorkspaceId } = scope
    if (selectFolderWorkspaceCopies(state, folderWorkspaceId).length !== 1) {
      return undefined
    }
    const folder = resolveQualifiedIndexedFolderWorkspace(state, folderWorkspaceId)
    if (folder.kind !== 'selected' || folder.value.workspace.isArchived) {
      return undefined
    }
    return { hostId: folder.value.hostId, identity: folder.value.connectionId ?? undefined }
  }
  const owner = resolveQualifiedWorktreeExecutionOwner(
    selectWorktreesByRepo(state),
    state.repos,
    copy.id
  )
  if (!owner?.owner || (copy.hostId && copy.hostId !== owner.hostId)) {
    return undefined
  }
  return {
    hostId: owner.hostId,
    identity: worktreeOwnerIdentity({ ...owner.worktree, hostId: owner.hostId })
  }
}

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
    const { id: targetId } = drag.pickedCopies[0]
    const pickup = drag.projectPaneOwner
    const current = projectPaneDragOwner(drag.pickedCopies[0])
    if (
      targetId !== drag.worktreeId ||
      !pickup ||
      !current ||
      pickup.hostId !== current.hostId ||
      pickup.identity !== current.identity
    ) {
      return true
    }
    const edge = zone === 'up' ? 'top' : zone === 'down' ? 'bottom' : zone
    window.dispatchEvent(
      new CustomEvent<ProjectPaneDrop>(PROJECT_PANE_DROP, {
        detail: { worktreeId, targetId, hostId: pickup.hostId, edge }
      })
    )
  }
  return true
}
