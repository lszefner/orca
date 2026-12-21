import {
  parseWorktreeHostIdentity,
  getWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  removeGroupLayoutLeaf,
  replaceLeaf
} from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import type { ProjectPaneOwner } from './project-panes'
import { worktreeOwnerIdentity } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

export type PaneLayout = TabGroupLayoutNode & { ownerKey?: string }
type PaneLeaf = Extract<PaneLayout, { type: 'leaf' }>
type Keep = (key: string, ownerKey?: string) => boolean
export type ProjectPanes = { tree: PaneLayout; focused: string }

const storageKey = 'orca.project-panes.v1'

// Leaves are host-qualified workspace identities. Never restore tabs or commands from storage.
export function readProjectPanes(): ProjectPanes | null {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    const seen = new Set<string>()
    let foundFocus = false
    function valid(node: PaneLayout, depth = 0): boolean {
      if (depth > 32) {
        return false
      }
      if (
        node?.type === 'leaf' &&
        typeof node.groupId === 'string' &&
        parseWorktreeHostIdentity(node.groupId) &&
        getExecutionHostIdFromWorktreeHostIdentity(node.groupId) &&
        (node.ownerKey === undefined || typeof node.ownerKey === 'string')
      ) {
        const id = getWorktreeIdFromHostIdentity(node.groupId)
        if (!id || seen.has(id)) {
          return false
        }
        seen.add(id)
        foundFocus ||= saved.focused === node.groupId
        // Legacy remote slots lack transport proof. Only migrate plain local Git leaves.
        if (
          node.ownerKey === undefined &&
          getExecutionHostIdFromWorktreeHostIdentity(node.groupId) === 'local' &&
          parseWorkspaceKey(id)?.type !== 'folder'
        ) {
          node.ownerKey = worktreeOwnerIdentity({
            repoId: getRepoIdFromWorktreeId(id),
            hostId: 'local'
          })
        }
        return true
      }
      return (
        node?.type === 'split' &&
        (node.direction === 'horizontal' || node.direction === 'vertical') &&
        (node.ratio === undefined ||
          (typeof node.ratio === 'number' && node.ratio > 0 && node.ratio < 1)) &&
        valid(node.first, depth + 1) &&
        valid(node.second, depth + 1)
      )
    }
    return valid(saved?.tree) && foundFocus ? saved : null
  } catch {
    return null
  }
}

export function saveProjectPanes(panes: ProjectPanes | null): void {
  try {
    if (panes) {
      localStorage.setItem(storageKey, JSON.stringify(panes))
    } else {
      localStorage.removeItem(storageKey)
    }
  } catch {
    // Storage may be disabled. Keep the live layout usable.
  }
}

function prune(node: PaneLayout, keep: Keep): PaneLayout | null {
  if (node.type === 'leaf') {
    return keep(node.groupId, node.ownerKey) ? node : null
  }
  const first = prune(node.first, keep)
  const second = prune(node.second, keep)
  if (!first || !second) {
    return first ?? second
  }
  return first === node.first && second === node.second ? node : { ...node, first, second }
}

function leaf(owner: ProjectPaneOwner): PaneLeaf {
  return { type: 'leaf', groupId: getWorktreeHostIdentity(owner), ownerKey: owner.ownerKey }
}

function workspaceLeaf(node: PaneLayout, id: string): PaneLeaf | undefined {
  return node.type === 'leaf'
    ? getWorktreeIdFromHostIdentity(node.groupId) === id
      ? node
      : undefined
    : (workspaceLeaf(node.first, id) ?? workspaceLeaf(node.second, id))
}

export function splitProjectPane(
  panes: ProjectPanes | null,
  source: ProjectPaneOwner,
  target: ProjectPaneOwner,
  { direction, position, ratio }: NonNullable<ReturnType<typeof landingPlacement>>
): ProjectPanes {
  const a = leaf(source)
  const b = leaf(target)
  const branch: PaneLayout = {
    type: 'split',
    direction,
    ratio,
    first: position === 'first' ? b : a,
    second: position === 'first' ? a : b
  }
  // An explicit choice supersedes any hidden copy of the same workspace.
  const prior = panes && workspaceLeaf(panes.tree, target.id)
  const tree = prior && panes ? removeGroupLayoutLeaf(panes.tree, prior.groupId) : panes?.tree
  const slot = tree && workspaceLeaf(tree, source.id)
  return {
    tree: tree && slot ? replaceLeaf(tree, slot.groupId, branch) : branch,
    focused: b.groupId
  }
}

export function selectProjectPane(
  panes: ProjectPanes,
  owner: ProjectPaneOwner,
  keep: Keep
): ProjectPanes | null {
  const active = leaf(owner)
  const slot = workspaceLeaf(panes.tree, owner.id)
  if (slot && (slot.groupId !== active.groupId || slot.ownerKey !== active.ownerKey)) {
    return panes
  }
  const tree = prune(slot ? panes.tree : replaceLeaf(panes.tree, panes.focused, active), keep)
  if (tree?.type !== 'split') {
    return null
  }
  return tree === panes.tree && panes.focused === active.groupId
    ? panes
    : { tree, focused: active.groupId }
}

export function projectVisiblePanes(
  panes: ProjectPanes,
  active: ProjectPaneOwner,
  visible: Keep
): ProjectPanes | null {
  const tree = prune(panes.tree, visible)
  return tree?.type === 'split' && workspaceLeaf(tree, active.id)
    ? { tree, focused: panes.focused }
    : null
}

export function retainedSplitPath(
  tree: PaneLayout,
  path: string[],
  visible: Keep
): string[] | null {
  function hasVisible(node: PaneLayout): boolean {
    return node.type === 'leaf'
      ? visible(node.groupId, node.ownerKey)
      : hasVisible(node.first) || hasVisible(node.second)
  }

  const retained: string[] = []
  let index = 0
  let node = tree
  while (node.type === 'split') {
    // Only splits with two visible branches consume a step in the projected path.
    const first = hasVisible(node.first)
    const second = hasVisible(node.second)
    if (first && second && index === path.length) {
      return retained
    }
    const side = first && second ? path[index++] : first ? 'first' : 'second'
    if (side !== 'first' && side !== 'second') {
      return null
    }
    retained.push(side)
    node = node[side]
  }
  return null
}

export function landingPlacement(
  node: PaneLayout | undefined,
  groupId: string
):
  | (Pick<Extract<PaneLayout, { type: 'split' }>, 'direction' | 'ratio'> & {
      position: 'first' | 'second'
    })
  | null {
  if (node?.type !== 'split') {
    return null
  }
  for (const position of ['first', 'second'] as const) {
    const child = node[position]
    if (child.type === 'leaf' && child.groupId === groupId) {
      return { direction: node.direction, ratio: node.ratio, position }
    }
  }
  return landingPlacement(node.first, groupId) ?? landingPlacement(node.second, groupId)
}
