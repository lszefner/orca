import { resolveQualifiedWorktreeExecutionOwner } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { worktreeOwnerIdentity } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { findIndexedWorktrees } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

export function useRetainProjectWorktree(enabled: boolean, repos: readonly Repo[]) {
  const catalog = useAppStoreFieldsWhen(
    enabled,
    [
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'worktreeCatalogAuthorityByRepoHost',
      'runtimeEnvironments',
      'sshConnectionStates'
    ],
    (state) => state,
    null
  )
  return (id: string, host: ExecutionHostId, ownerKey?: string): boolean => {
    if (!catalog) {
      return true
    }
    const repoId = getRepoIdFromWorktreeId(id)
    const repo = findIndexedRepoOwnerForHost(repos, repoId, host)
    if (repo?.hiddenAt) {
      return false
    }
    const worktrees = selectWorktreesByRepo(catalog)
    const resolved = resolveQualifiedWorktreeExecutionOwner(worktrees, repos, id, host)
    if (resolved) {
      const { worktree } = resolved
      // A runtime alias can resolve a different physical checkout.
      const hostId = normalizeExecutionHostId(worktree.hostId) ?? resolved.hostId
      if (ownerKey && ownerKey !== worktreeOwnerIdentity({ ...worktree, hostId })) {
        return true
      }
      return !worktree.isArchived && !isWorktreeRetiredByRemoval(worktree)
    }
    // A rival transport can mask the saved host in the deduplicated catalog.
    if (findIndexedWorktrees(worktrees, id, host).length > 1) {
      return true
    }
    return !worktreeCatalogConfirmsAbsence({ ...catalog, repos }, id, host)
  }
}
