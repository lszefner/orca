import {
  isFocusKeepingPress,
  keepFocusPressProps
} from '@/lib/overlay-interaction/focus-keeping-press'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { ProjectPaneFocusContext, type ProjectPaneOwner } from './project-panes'
import { projectAnchor } from './ProjectPaneFrames'
import React from 'react'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'
import {
  useBrowserGuestPaintRetention,
  useWorktreeBrowserPageIds
} from '../../browser-pane/host-guest/retention/browser-guest-paint-retention'
import {
  shouldKeepHiddenWorktreeSurfacePaintable,
  shouldMountRetainedBrowserOverlay
} from '../../browser-pane/host-guest/retention/browser-worktree-surface-paintability'
import TabGroupSplitLayout from '../../tab-group/TabGroupSplitLayout'
import { useReleasedLayoutInputs } from './released-layout-inputs'
import { layoutHoldsOnlyOverlayViews } from './released-layout-eligibility'
import { useHasUnparkedEditorSlot } from './unparked-editor-slot-presence'
import { useIsQuickCommandEditorOpen } from '../../tab-bar/quick-commands/quick-command-editor-presence'
import { WorkspacePaneOverlayLayers } from './WorkspacePaneOverlayLayers'
import type { TerminalPrewarmStage } from '../worktree-prewarm/terminal-worktree-prewarm'

export const WorktreeSplitSurface = React.memo(function WorktreeSplitSurface({
  worktreeId,
  project,
  activateProject,
  closeProject,
  worktreePath,
  layout,
  focusedGroupId,
  isVisible,
  shouldMeasureHiddenWorktree,
  prewarmStage,
  shouldColdParkTerminalPanes,
  isForceParked,
  activityTerminalPortals,
  backgroundMountTabIds,
  hasPendingBackgroundMounts,
  activationDeferredMountTabIds
}: {
  worktreeId: string
  project?: ProjectPaneOwner
  activateProject: (owner: ProjectPaneOwner) => boolean
  closeProject: (owner: ProjectPaneOwner) => void
  worktreePath: string
  layout: TabGroupLayoutNode
  focusedGroupId?: string
  isVisible: boolean
  shouldMeasureHiddenWorktree: boolean
  /** Hover intent: mount, then lay out, then render the revealable terminals while hidden. */
  prewarmStage: TerminalPrewarmStage | null
  shouldColdParkTerminalPanes: boolean
  isForceParked: boolean
  activityTerminalPortals: ActivityTerminalPortalTarget[]
  backgroundMountTabIds: ReadonlySet<string> | null
  /** A restriction admission still has tabs to warm; a drained one no longer holds hidden overlays unmounted. */
  hasPendingBackgroundMounts: boolean
  activationDeferredMountTabIds: ReadonlySet<string> | null
}): React.JSX.Element {
  const browserPageIds = useWorktreeBrowserPageIds(worktreeId)
  const needsBrowserGuestPaint = useBrowserGuestPaintRetention(browserPageIds)
  // Allowlist: only views drawn outside the layout (terminals restore from parking snapshots, chats stay mounted).
  // Keyed on membership, not the tab array: title updates replace the array but never a tab's content type.
  const releaseGateOpen =
    shouldColdParkTerminalPanes && !isForceParked && browserPageIds.length === 0
  const { groups } = useReleasedLayoutInputs(worktreeId, releaseGateOpen)
  // Closing the dialog or finishing editor parking must re-check release; eligibility reads itself outside React.
  const quickCommandEditorOpen = useIsQuickCommandEditorOpen(worktreeId)
  const hasUnparkedEditor = useHasUnparkedEditorSlot(worktreeId, releaseGateOpen)
  const surfaceReleased =
    releaseGateOpen &&
    !quickCommandEditorOpen &&
    !hasUnparkedEditor &&
    layoutHoldsOnlyOverlayViews(worktreeId, groups ?? [])
  const shouldKeepPaintable = shouldKeepHiddenWorktreeSurfacePaintable({
    // A mount-stage prewarm stays display:none so its style/layout cost lands in a later task.
    shouldMeasureHiddenWorktree: shouldMeasureHiddenWorktree && prewarmStage !== 'mount',
    needsBrowserGuestPaint
  })

  const t = useTranslate()
  const focus = React.useMemo(
    () =>
      project
        ? { focused: Boolean(focusedGroupId), activate: () => activateProject(project) }
        : null,
    [project, focusedGroupId, activateProject]
  )
  function activate(event: React.SyntheticEvent): void {
    if (focus && !focus.activate()) {
      event.stopPropagation()
      event.preventDefault()
    }
  }
  const surface = (
    <div
      style={
        project
          ? {
              positionAnchor: projectAnchor(getWorktreeHostIdentity(project)),
              top: 'anchor(top)',
              left: 'anchor(left)',
              width: 'anchor-size(width)',
              height: 'anchor-size(height)'
            }
          : undefined
      }
      onPointerDownCapture={
        focus
          ? (event) => {
              if (!isFocusKeepingPress(event.target, event.button)) {
                activate(event)
              }
            }
          : undefined
      }
      onFocusCapture={focus ? activate : undefined}
      className={
        isVisible
          ? project
            ? 'absolute flex flex-col overflow-hidden'
            : 'absolute inset-0 flex'
          : shouldKeepPaintable
            ? 'absolute inset-0 flex opacity-0 pointer-events-none'
            : 'absolute inset-0 hidden'
      }
      inert={!isVisible}
      aria-hidden={!isVisible}
      data-workspace-surface-id={worktreeId}
    >
      {project ? (
        <div className="flex h-pane-card-header shrink-0 items-center gap-1 border-b border-border bg-background px-1">
          <Button
            type="button"
            variant={focus?.focused ? 'ghost-inset' : 'ghost-muted-inset'}
            size="xs"
            className="min-w-0 flex-1 justify-start"
            onClick={() => activateProject(project)}
          >
            <span className="truncate">{project.label}</span>
          </Button>
          <Button
            type="button"
            variant="ghost-muted-inset"
            size="icon-xs"
            {...keepFocusPressProps}
            aria-label={t('components.tabGroup.splitPaneLanding.closePane', 'Close pane')}
            onClick={() => closeProject(project)}
          >
            <X className="size-3" />
          </Button>
        </div>
      ) : null}
      {surfaceReleased ? null : (
        <TabGroupSplitLayout
          layout={layout}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isVisible}
        />
      )}
      <WorkspacePaneOverlayLayers
        worktreeId={worktreeId}
        worktreePath={worktreePath}
        isVisible={isVisible}
        shouldMeasureHiddenWorktree={shouldMeasureHiddenWorktree}
        hiddenTerminalPrewarm={prewarmStage === 'mount' ? null : prewarmStage}
        shouldColdParkTerminalPanes={shouldColdParkTerminalPanes}
        isForceParked={isForceParked}
        activityTerminalPortals={activityTerminalPortals}
        backgroundMountTabIds={backgroundMountTabIds}
        activationDeferredMountTabIds={activationDeferredMountTabIds}
        surfaceReleased={surfaceReleased}
        mountRetainedBrowserOverlay={shouldMountRetainedBrowserOverlay({
          isWorktreeVisible: isVisible,
          hasDeferredBackgroundMounts: hasPendingBackgroundMounts,
          needsBrowserGuestPaint
        })}
        mountEmulatorOverlay={isVisible || !hasPendingBackgroundMounts}
        ownsNativeChatToggleShortcut={focus?.focused ?? true}
        useWindowChatSurface={!project}
      />
    </div>
  )
  return <ProjectPaneFocusContext value={focus}>{surface}</ProjectPaneFocusContext>
})
