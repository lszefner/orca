import {
  findIndexedWorktreeOwnerForHost,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '@/store/slices/worktrees/listing/worktree-host-ownership'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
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
  return (id: string, host: ExecutionHostId): boolean => {
    if (!catalog) {
      return true
    }
    const repoId = getRepoIdFromWorktreeId(id)
    const repo = findIndexedRepoOwnerForHost(repos, repoId, host)
    if (repo?.hiddenAt || (!repo && host === 'local')) {
      return false
    }
    const options = worktreeHostMatchOptions({ repos }, repoId, host)
    const worktrees = selectWorktreesByRepo(catalog)
    // A rival transport can mask the saved host in the deduplicated catalog.
    if (
      findIndexedWorktrees(worktrees, id, host).length > 1 &&
      !findIndexedWorktreeOwnerForHost(worktrees, id, host)
    ) {
      return true
    }
    const rows = getIndexedWorktreesById(worktrees, id)
    if (
      rows.some(
        (row) =>
          (row.isArchived || isWorktreeRetiredByRemoval(row)) &&
          worktreeMatchesHost(row, host, options)
      )
    ) {
      return false
    }
    return !worktreeCatalogConfirmsAbsence({ ...catalog, repos }, id, host)
  }
}
