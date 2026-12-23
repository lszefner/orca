import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { resolveQualifiedFolderWorkspaceResult } from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import type { Store } from '../../persistence/loading-store/store'

export type ClaudeWorkspaceAccountStore = Pick<
  Store,
  'getRepos' | 'getFolderWorkspaces' | 'getProjectGroups' | 'getProjectHostSetups'
>

export const CLAUDE_WORKSPACE_SYSTEM_ACCOUNT = 'system'

export function claudeWorkspaceIdentity(
  email: string | null | undefined,
  orgId: string | null | undefined
): string | undefined {
  const account = email?.trim().toLowerCase()
  const organization = orgId?.trim().toLowerCase()
  return account && organization
    ? createHash('sha256')
        .update(JSON.stringify([account, organization]))
        .digest('hex')
    : undefined
}

export function claudeWorkspaceAccountId(
  routing: GlobalSettings['claudeWorkspaceAccountRouting'],
  store: ClaudeWorkspaceAccountStore | undefined,
  workspaceId: string | null | undefined
): string | undefined {
  if (!routing || !store || !workspaceId) {
    return undefined
  }
  const physical = physicalWorkspaceOf(workspaceId)
  const scope = parseWorkspaceKey(physical)
  if (
    typeof routing.root !== 'string' ||
    !isAbsolute(routing.root) ||
    typeof routing.workAccountId !== 'string' ||
    !routing.workAccountId ||
    typeof routing.personalAccountId !== 'string' ||
    !routing.personalAccountId ||
    routing.workAccountId === routing.personalAccountId
  ) {
    throw new Error('Choose a project root and two distinct Claude accounts in Accounts settings.')
  }
  if (isFloatingWorkspaceId(scope?.type === 'worktree' ? scope.worktreeId : physical)) {
    return routing.personalAccountId
  }
  let roots: string[]
  if (scope?.type === 'folder') {
    const selection = resolveQualifiedFolderWorkspaceResult(
      {
        folderWorkspaces: store.getFolderWorkspaces(),
        projectGroups: store.getProjectGroups(),
        repos: store.getRepos()
      },
      scope.folderWorkspaceId,
      'local'
    )
    if (selection.kind !== 'selected') {
      throw new Error(
        'Orca could not determine the registered local folder for this project account.'
      )
    }
    const folder = selection.value.workspace
    const projectRoots = folder.projectId
      ? store
          .getProjectHostSetups()
          .filter((setup) => setup.projectId === folder.projectId && setup.hostId === 'local')
          .map((setup) => setup.path)
      : []
    roots = projectRoots.length ? projectRoots : [folder.folderPath]
  } else {
    const checkout = splitWorktreeIdForFilesystem(scope?.worktreeId ?? physical)
    const repos =
      checkout &&
      store.getRepos().filter((row) => row.id === checkout.repoId && isRepoOnCatalogHost(row))
    if (!repos || repos.length !== 1) {
      throw new Error(
        'Orca could not verify the registered repository for this Claude project account.'
      )
    }
    roots = [repos[0].path]
  }
  let root: string
  try {
    root = realpathSync.native(routing.root)
  } catch {
    throw new Error('Orca could not open the Claude project root saved in Accounts settings.')
  }
  if (root !== routing.root) {
    throw new Error(
      'The Claude project root moved. Verify the folder and save it again in Accounts settings.'
    )
  }
  const choices = new Set(
    roots.map((path) => {
      if (!isAbsolute(path)) {
        throw new Error('Orca could not verify an absolute registered project root for Claude.')
      }
      const suffix = relative(root, realpathSync.native(path))
      return suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
        ? routing.workAccountId
        : routing.personalAccountId
    })
  )
  if (choices.size !== 1) {
    throw new Error('This project has folders on both sides of the configured Claude project root.')
  }
  return choices.values().next().value
}
