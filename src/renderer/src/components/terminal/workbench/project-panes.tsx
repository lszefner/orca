import { createContext } from 'react'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type ProjectPaneOwner = {
  id: string
  hostId?: ExecutionHostId
  ownerKey?: string
  label: string
}

export const ProjectPanesContext = createContext<{
  owners: readonly ProjectPaneOwner[]
  openLanding: (worktreeId: string, groupId: string, targetId: string) => void
} | null>(null)

export const ProjectPaneFocusContext = createContext<{
  focused: boolean
  activate: () => boolean
} | null>(null)

export type ProjectPaneDrop = {
  worktreeId: string
  targetId: string
  hostId?: ExecutionHostId
  edge: 'left' | 'right' | 'top' | 'bottom'
}

export const PROJECT_PANE_DROP = 'orca:project-pane-drop'
