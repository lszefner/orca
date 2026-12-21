import {
  parseWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { replaceLeaf } from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { collectTabGroupLayoutGroupIds } from '../../../../../shared/workspace-layout/tab-groups/tab-group-moves'

export type PaneLayout = TabGroupLayoutNode
export type ProjectPanes = { tree: PaneLayout; focused: string }

const storageKey = 'orca.project-panes.v1'

// Leaves are host-qualified workspace identities. Never restore tabs or commands from storage.
export function readProjectPanes(): ProjectPanes | null {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    const seen = new Set<string>()
    function valid(node: PaneLayout, depth = 0): boolean {
      if (depth > 32) {
        return false
      }
      if (
        node?.type === 'leaf' &&
        typeof node.groupId === 'string' &&
        parseWorktreeHostIdentity(node.groupId) &&
        getExecutionHostIdFromWorktreeHostIdentity(node.groupId) &&
        !seen.has(node.groupId)
      ) {
        seen.add(node.groupId)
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
    return valid(saved?.tree) && seen.has(saved.focused) ? saved : null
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

function prune(node: PaneLayout, keep: (id: string) => boolean): PaneLayout | null {
  if (node.type === 'leaf') {
    return keep(node.groupId) ? node : null
  }
  const first = prune(node.first, keep)
  const second = prune(node.second, keep)
  if (!first || !second) {
    return first ?? second
  }
  return first === node.first && second === node.second ? node : { ...node, first, second }
}

export function selectProjectPane(
  panes: ProjectPanes,
  active: string,
  keep: (id: string) => boolean
): ProjectPanes | null {
  const next =
    panes.focused !== active && !collectTabGroupLayoutGroupIds(panes.tree).has(active)
      ? replaceLeaf(panes.tree, panes.focused, { type: 'leaf', groupId: active })
      : panes.tree
  const tree = prune(next, keep)
  if (tree?.type !== 'split') {
    return null
  }
  return tree === panes.tree && panes.focused === active ? panes : { tree, focused: active }
}

export function retainedSplitPath(
  tree: PaneLayout,
  path: string[],
  visible: (key: string) => boolean
): string[] | null {
  function hasVisible(node: PaneLayout): boolean {
    return node.type === 'leaf'
      ? visible(node.groupId)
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
