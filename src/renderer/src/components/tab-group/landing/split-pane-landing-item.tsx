import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { ProjectPaneOwner } from '@/components/terminal/workbench/project-panes'
import { useEffect, useEffectEvent } from 'react'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

/** Hide shortcuts on narrow cards so labels keep the room. */
export function LandingItemShortcut({ label }: { label: string | null }): React.JSX.Element | null {
  if (!label) {
    return null
  }
  return (
    <span className="ml-auto shrink-0 text-xs tracking-normal tabular-nums text-muted-foreground @max-[280px]:hidden">
      {label}
    </span>
  )
}

// Remount a held option when its owner changes so release cannot select the replacement.
export function workspaceValue(owner: ProjectPaneOwner & { ownerKey?: string }): string {
  return `workspace:${JSON.stringify([owner.ownerKey, getWorktreeHostIdentity(owner)])}`
}

export function landingQueryMatches(label: string, query: string): boolean {
  const trimmed = query.trim()
  if (trimmed === '') {
    return true
  }
  return includesComposedSearchText(
    foldSearchText(label),
    toComposedSearchQuery(foldSearchText(trimmed))
  )
}

/** Fires after a result group commits a different set of rows, never on a re-render that
 *  keeps them, so ↑↓ over stable results is left alone. */
export function useLandingResultsChange(ids: readonly string[], onChange: () => void): void {
  const key = ids.join('\n')
  const notify = useEffectEvent(onChange)
  useEffect(() => {
    notify()
  }, [key])
}
