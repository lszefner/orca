import { selectWorktreesByRepo } from '../catalog/workspace-record-fields'
import type { QualifiedFolderHostState } from '../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { HostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  resolveIndexedRepoOwner,
  resolveQualifiedIndexedRepoOwnerForHost
} from '../../../lib/workspace/ownership/repo-owner-index'
import { resolveQualifiedWorktreeExecutionOwner } from '../../../lib/workspace/ownership/qualified-worktree-execution-owner'
import type { WorktreeRuntimeOwnerState } from '../../../lib/workspace/ownership/worktree-runtime-owner-state'
import {
  findIndexedWorktreeOwnerForHost,
  resolveIndexedWorktreeOwner
} from '../../../lib/workspace/ownership/worktree-runtime-owner-index'
import type { AppState } from '../../types'
import { getFolderWorkspaceWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { resolveQualifiedIndexedFolderWorkspace } from '../../folder-workspaces/folder-workspace-record-index'

export type WorkspaceRecordState = Pick<AppState, 'worktreesByRepo' | 'folderWorkspaces'> &
  Pick<QualifiedFolderHostState, 'projectGroups'> &
  Pick<WorktreeRuntimeOwnerState, 'repos'>

/**
 * The row that owns `target` on its host, including a paired runtime's logical host alias.
 * An ambiguous owner on that host answers undefined.
 */
export function selectWorkspaceByHostTarget(
  state: WorkspaceRecordState,
  target: HostWorktreeTarget
): Worktree | undefined {
  const scope = parseWorkspaceKey(target.id)
  if (scope?.type === 'folder') {
    const result = resolveQualifiedIndexedFolderWorkspace(
      state,
      scope.folderWorkspaceId,
      target.hostId
    )
    return result.kind === 'selected'
      ? getFolderWorkspaceWorktree(result.value.workspace, result.value)
      : undefined
  }
  const rows = selectWorktreesByRepo(state)
  const direct = findIndexedWorktreeOwnerForHost(rows, target.id, target.hostId)
  if (
    direct &&
    (direct.hostId ||
      direct.runtimeOwnerEnvironmentId?.trim() ||
      resolveIndexedRepoOwner(state.repos, direct.repoId).kind === 'missing')
  ) {
    return direct
  }
  // A stamped sibling makes the id ambiguous, but leaves a registered local twin identifiable.
  if (
    direct &&
    resolveIndexedWorktreeOwner(rows, target.id).kind === 'ambiguous' &&
    resolveQualifiedIndexedRepoOwnerForHost(state.repos, direct.repoId, target.hostId).kind ===
      'resolved'
  ) {
    return direct
  }
  // The raw index files unstamped rows under local even when their sole repo is remote.
  const owner = resolveQualifiedWorktreeExecutionOwner(rows, state.repos, target.id)
  return owner?.hostId === target.hostId && !owner.worktree.hostId ? owner.worktree : undefined
}
