import {
  findIndexedRepoOwner,
  findIndexedRepoOwnerForHost
} from '@/lib/workspace/ownership/repo-owner-index'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  getWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import {
  hasWindowOwnershipSnapshotHydrated,
  isMainWindow,
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useCallback, useLayoutEffect, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { isSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isHostCatalogIdentityCurrent } from '@/store/host-catalog/host-catalog-fence'
import {
  getRuntimeTargetHostId,
  ipcOrRuntimeTargetForHostId
} from '@/runtime/rpc/targets/runtime-client-target'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import {
  buildSplitNode,
  findClosedGroupSuccessorId,
  removeGroupLayoutLeaf,
  replaceLeaf,
  updateSplitRatio
} from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { collectTabGroupLayoutGroupIds } from '../../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import {
  landingPlacement,
  readProjectPanes,
  retainedSplitPath,
  saveProjectPanes,
  selectProjectPane
} from './project-pane-layout'
import { disambiguateProjectPaneLabels, getPaneGroupName } from './project-pane-labels'
import { PROJECT_PANE_DROP, type ProjectPaneDrop, type ProjectPaneOwner } from './project-panes'
import type { TerminalWorkspaceStoreController } from './use-terminal-workspace-store-bindings'

function useOwners({ folderWorkspaces }: TerminalWorkspaceStoreController) {
  const snapshot = useWindowOwnershipSnapshot()
  const worktrees = useAllWorktrees()
  const repos = useAppStoreKey('repos')
  const groups = useAppStoreKey('projectGroups')
  return useMemo(() => {
    const byId = new Map<string, ProjectPaneOwner>()
    const seen = new Set<string>()
    function add(owner: ProjectPaneOwner, hidden: boolean): void {
      // Workbench surfaces are keyed by bare ID, so a host twin cannot safely share one.
      if (
        seen.has(owner.id) ||
        hidden ||
        !isWorkspaceOwnedByThisWindow(owner.id, owner.hostId, snapshot)
      ) {
        byId.delete(owner.id)
      } else {
        byId.set(owner.id, owner)
      }
      seen.add(owner.id)
    }
    const locations = new Map<string, { path: string; group?: string }>()
    for (const row of worktrees) {
      const unqualified = !row.hostId && findIndexedRepoOwner(repos, row.repoId)
      const hostId = row.hostId ?? (unqualified ? getRepoExecutionHostId(unqualified) : undefined)
      const repo = hostId && findIndexedRepoOwnerForHost(repos, row.repoId, hostId)
      locations.set(row.id, { path: row.path })
      const name = row.displayName || row.branch
      add(
        {
          id: row.id,
          hostId,
          label: repo && repo.displayName !== name ? `${repo.displayName} / ${name}` : name
        },
        !repo || Boolean(repo.hiddenAt) || row.isArchived || isWorktreeRetiredByRemoval(row)
      )
    }
    const groupsById = Map.groupBy(groups, (group) => group.id)
    const foldersByKey = new Map<string, (typeof folderWorkspaces)[number]>()
    for (const row of folderWorkspaces) {
      const id = folderWorkspaceKey(row.id)
      const owner = { id, hostId: getFolderWorkspaceHostId(row, groups), label: row.name }
      const group = getPaneGroupName(row, groupsById.get(row.projectGroupId), owner.hostId)
      locations.set(id, { path: row.folderPath, group })
      foldersByKey.set(getWorktreeHostIdentity(owner), row)
      add(owner, row.isArchived)
    }
    const owners = Array.from(byId.values())
    disambiguateProjectPaneLabels(owners, locations)
    return {
      repos,
      foldersByKey,
      owners,
      byId,
      byKey: new Map<string, ProjectPaneOwner>(owners.map((o) => [getWorktreeHostIdentity(o), o]))
    }
  }, [worktrees, repos, groups, folderWorkspaces, snapshot])
}

function activate(owner: ProjectPaneOwner): boolean {
  const state = useAppStore.getState()
  if (
    !isWorkspaceOwnedByThisWindow(owner.id, owner.hostId) ||
    getResolvedExecutionHostIdForWorktree(state, owner.id) !== owner.hostId
  ) {
    return false
  }
  if (state.activeWorktreeId !== owner.id) {
    void activateWorktreeFromSidebar(owner.id, owner.hostId)
  }
  return useAppStore.getState().activeWorktreeId === owner.id
}

export function useProjectPanes(controller: TerminalWorkspaceStoreController) {
  const { activeWorktreeId } = controller
  const { repos, foldersByKey, owners, byId, byKey } = useOwners(controller)
  const folderCatalogs = useAppStoreKey('folderWorkspaceCatalogByHost')
  const removedRuntimeEnvironmentIds = useAppStoreKey('removedRuntimeEnvironmentIds')
  const authority = useAppStoreKey('worktreeCatalogAuthorityByRepoHost')
  const [stored, setStored] = useState(readProjectPanes)
  const active = activeWorktreeId && byId.get(activeWorktreeId)
  const enabled =
    active &&
    isMainWindow() &&
    hasWindowOwnershipSnapshotHydrated() &&
    controller.hydrationSucceeded &&
    active.hostId === controller.activeWorktreeDeferralHostId &&
    controller.workspaceSessionReady &&
    controller.startupWorktreeRefreshCompleted &&
    controller.activeView === 'terminal' &&
    CSS.supports('position-anchor', '--project')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  // Pending hosts and host twins keep their saved slots without projecting a surface.
  function retain(key: string): boolean {
    if (byKey.has(key)) {
      return true
    }
    const host = getExecutionHostIdFromWorktreeHostIdentity(key)
    const id = getWorktreeIdFromHostIdentity(key)
    if (!host || !isWorkspaceOwnedByThisWindow(id, host)) {
      return false
    }
    if (parseWorkspaceKey(id)?.type === 'folder') {
      const folder = foldersByKey.get(key)
      if (folder) {
        return !folder.isArchived
      }
      const target = ipcOrRuntimeTargetForHostId(host)
      const catalog = target && folderCatalogs[getRuntimeTargetHostId(target)]
      return !catalog || !isHostCatalogIdentityCurrent({ removedRuntimeEnvironmentIds }, catalog)
    }
    const repoId = getRepoIdFromWorktreeId(id)
    if (!authority[worktreeCatalogVersionKey(repoId, host)]) {
      return host !== 'local' || Boolean(findIndexedRepoOwnerForHost(repos, repoId, host))
    }
    const rows = getIndexedWorktreesById(worktreesByRepo, id)
    return rows.length > 1 && rows.some((row) => row.hostId === host)
  }
  const next =
    enabled && stored ? selectProjectPane(stored, getWorktreeHostIdentity(active), retain) : null
  if (enabled && next !== stored) {
    setStored(next)
  }
  const panes = useMemo(
    () => next && selectProjectPane(next, next.focused, (key) => byKey.has(key)),
    [next, byKey]
  )
  useLayoutEffect(() => {
    if (enabled) {
      saveProjectPanes(next)
    }
  }, [enabled, next])

  const visible = useMemo(() => {
    const result = new Map<string, ProjectPaneOwner>()
    for (const key of collectTabGroupLayoutGroupIds(panes?.tree)) {
      const owner = byKey.get(key)
      if (owner) {
        result.set(owner.id, owner)
      }
    }
    return result
  }, [panes?.tree, byKey])

  useEffect(() => {
    for (const id of visible.keys()) {
      appStoreActions.ensureWorktreeRootGroup(id)
    }
  }, [visible])

  function split(
    sourceId: string,
    targetId: string,
    placement: NonNullable<ReturnType<typeof landingPlacement>>,
    landingId?: string
  ): void {
    const source = byId.get(sourceId)
    const target = byId.get(targetId)
    if (
      !enabled ||
      !source ||
      !target ||
      source === target ||
      (panes ? !visible.has(sourceId) : sourceId !== activeWorktreeId)
    ) {
      return
    }
    const sourceKey = getWorktreeHostIdentity(source)
    const focused = getWorktreeHostIdentity(target)
    if (!activate(target)) {
      return
    }
    if (landingId && !appStoreActions.closeEmptyGroup(sourceId, landingId)) {
      return
    }
    if (visible.has(targetId)) {
      return
    }
    const branch = {
      ...buildSplitNode(sourceKey, focused, placement.direction, placement.position),
      ratio: placement.ratio
    }
    setStored({ tree: next ? replaceLeaf(next.tree, sourceKey, branch) : branch, focused })
  }

  function openLanding(worktreeId: string, groupId: string, targetId: string): void {
    const state = useAppStore.getState()
    const group = state.groupsByWorktree[worktreeId]?.find((item) => item.id === groupId)
    const placement = landingPlacement(state.layoutByWorktree[worktreeId], groupId)
    if (placement && isSplitLandingGroup(state, worktreeId, group)) {
      split(worktreeId, targetId, placement, groupId)
    }
  }

  const drop = useEffectEvent((event: Event) => {
    if (!(event instanceof CustomEvent) || !event.detail) {
      return
    }
    const { worktreeId, targetId, hostId, edge }: ProjectPaneDrop = event.detail
    if (!['left', 'right', 'top', 'bottom'].includes(edge)) {
      return
    }
    if ((hostId ?? 'local') !== byId.get(targetId)?.hostId) {
      return
    }
    split(worktreeId, targetId, {
      direction: edge === 'left' || edge === 'right' ? 'horizontal' : 'vertical',
      position: edge === 'left' || edge === 'top' ? 'first' : 'second'
    })
  })
  useEffect(() => {
    window.addEventListener(PROJECT_PANE_DROP, drop)
    return () => window.removeEventListener(PROJECT_PANE_DROP, drop)
  }, [])

  const close = useCallback(
    (owner: ProjectPaneOwner): void => {
      if (!panes || !next) {
        return
      }
      const key = getWorktreeHostIdentity(owner)
      const focused =
        panes.focused === key ? findClosedGroupSuccessorId(panes.tree, key) : panes.focused
      const successor = focused && byKey.get(focused)
      if (!successor || !activate(successor)) {
        return
      }
      const tree = removeGroupLayoutLeaf(next.tree, key)
      setStored(tree?.type === 'split' ? { tree, focused } : null)
    },
    [panes, next, byKey]
  )
  function resize(path: string[], ratio: number): void {
    setStored((current) => {
      if (!current) {
        return null
      }
      const retained = retainedSplitPath(current.tree, path, (key) => byKey.has(key))
      return retained
        ? { ...current, tree: updateSplitRatio(current.tree, retained, ratio) }
        : current
    })
  }
  return {
    tree: panes?.tree,
    visible,
    landing: enabled ? { owners, openLanding } : null,
    activate,
    close,
    resize
  }
}
