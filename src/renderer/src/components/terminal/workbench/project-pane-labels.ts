import { getExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import { getRuntimePathBasename } from '../../../../../shared/file-access/cross-platform-path'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '../../../../../shared/repository/appearance/repo-display-labels'
import type { ProjectPaneOwner } from './project-panes'

// Only qualify visible owners, keeping the picker and pane headers on the same labels.
export function disambiguateProjectPaneLabels(
  owners: ProjectPaneOwner[],
  locations: ReadonlyMap<string, { path: string; group?: string }>
): void {
  const byLabel = Map.groupBy(owners, (owner) => owner.label)
  const used = new Set(byLabel.keys())
  for (const [label, matches] of byLabel) {
    if (matches.length < 2) {
      continue
    }
    const items = matches.map((owner) => ({
      owner,
      path: locations.get(owner.id)?.path ?? '',
      group: locations.get(owner.id)?.group,
      executionHostId: owner.hostId,
      displayName: label
    }))
    const multipleHosts = new Set(items.map((item) => item.executionHostId)).size > 1
    const groups = Map.groupBy(items, (item) => item.group)
    const paths = getRepoDisplayLabelsByPath(items)
    for (const item of items) {
      const host = multipleHosts ? `${getExecutionHostLabel(item.executionHostId)} · ` : ''
      const name =
        item.group && groups.get(item.group)?.length === 1
          ? `${item.group} / ${label}`
          : (paths.get(getRepoDisplayLabelKey(item)) ?? label)
      const candidate = host + name
      const base = used.has(candidate)
        ? `${getRuntimePathBasename(item.path)} · ${candidate}`
        : candidate
      let unique = base
      for (let n = 2; used.has(unique); n++) {
        unique = `${base} · ${n}`
      }
      item.owner.label = unique
      used.add(unique)
    }
  }
}
