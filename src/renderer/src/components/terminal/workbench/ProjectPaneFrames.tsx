import { ResizeHandle } from '../../pane-resize/PaneSplitResizeHandle'
import type { PaneLayout } from './project-pane-layout'
import { tabGroupBodyAnchorName } from '../../tab-group/retained-pane/tab-group-body-anchor'

const rootPath: string[] = []

export function projectAnchor(key: string): string {
  return tabGroupBodyAnchorName(`project:${key}`)
}

// Keep the actual surfaces as keyed siblings. Nesting them here would remount live PTYs on every split.
export function ProjectPaneFrames({
  node,
  resize,
  path = rootPath
}: {
  node: PaneLayout
  resize: (path: string[], ratio: number) => void
  path?: string[]
}): React.JSX.Element {
  if (node.type === 'leaf') {
    return <div className="flex-1" style={{ anchorName: projectAnchor(node.groupId) }} />
  }
  const ratio = node.ratio ?? 0.5
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1"
      style={{ flexDirection: node.direction === 'horizontal' ? 'row' : 'column' }}
    >
      <div className="flex min-h-0 min-w-0" style={{ flex: ratio }}>
        <ProjectPaneFrames node={node.first} resize={resize} path={[...path, 'first']} />
      </div>
      <ResizeHandle
        direction={node.direction}
        ratio={ratio}
        gutter
        onResizeStart={() => undefined}
        onRatioChange={(next) => resize(path, next)}
      />
      <div className="flex min-h-0 min-w-0" style={{ flex: 1 - ratio }}>
        <ProjectPaneFrames node={node.second} resize={resize} path={[...path, 'second']} />
      </div>
    </div>
  )
}
