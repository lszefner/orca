import { resolveQualifiedWorktreeExecutionOwner } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { worktreeOwnerIdentity } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { ProjectPaneOwner } from './project-panes'

export function gitPaneOwner(
  worktreesByRepo: AppState['worktreesByRepo'],
  repos: AppState['repos'],
  id: string
) {
  if (!id) {
    return null
  }
  const resolved = resolveQualifiedWorktreeExecutionOwner(worktreesByRepo, repos, id)
  if (!resolved?.owner) {
    return null
  }
  const { hostId, worktree } = resolved
  return { hostId, ownerKey: worktreeOwnerIdentity({ ...worktree, hostId }) }
}

export function activateProjectPane(owner: ProjectPaneOwner): boolean {
  const state = useAppStore.getState()
  if (
    !isWorkspaceOwnedByThisWindow(owner.id, owner.hostId) ||
    (owner.ownerKey &&
      gitPaneOwner(selectWorktreesByRepo(state), state.repos, owner.id)?.ownerKey !==
        owner.ownerKey) ||
    getResolvedExecutionHostIdForWorktree(state, owner.id) !== owner.hostId
  ) {
    return false
  }
  if (state.activeWorktreeId !== owner.id) {
    void activateWorktreeFromSidebar(
      owner.id,
      owner.hostId,
      owner.ownerKey ? { fromProjectPane: true } : undefined
    )
  }
  return useAppStore.getState().activeWorktreeId === owner.id
}
