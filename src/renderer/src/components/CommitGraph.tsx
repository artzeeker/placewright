import {
  getGitLaneColors,
  type GitGraphRow
} from '../lib/gitGraph'
import { useResolvedThemeMode } from '../lib/theme'

const LANE_WIDTH = 12
const PADDING_X = 6
const ROW_HEIGHT = 44
const MAX_VISIBLE_LANES = 10
const MAX_GRAPH_WIDTH = MAX_VISIBLE_LANES * LANE_WIDTH + PADDING_X * 2

export function CommitGraph({
  row,
  maxLanes
}: {
  row: GitGraphRow
  maxLanes: number
}): React.JSX.Element {
  const resolvedTheme = useResolvedThemeMode()
  const laneColors = getGitLaneColors(resolvedTheme)
  const colorForLane = (index: number): string => laneColors[index % laneColors.length]
  const width = Math.max(1, maxLanes) * LANE_WIDTH + PADDING_X * 2
  const visibleWidth = Math.min(width, MAX_GRAPH_WIDTH)
  const scrollable = width > visibleWidth
  const x = (lane: number): number => PADDING_X + lane * LANE_WIDTH + LANE_WIDTH / 2
  const nodeX = x(row.lane)
  const hasIncomingLine = !row.newHead && row.incoming.includes(row.hash)

  return (
    <div
      className={`commit-graph ${scrollable ? 'commit-graph--scroll' : ''}`}
      style={{ width: visibleWidth }}
      title={scrollable ? 'Scroll horizontally to see all lanes' : undefined}
      aria-hidden="true"
    >
      <svg
        className="commit-graph__svg"
        width={width}
        height="100%"
        viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
        preserveAspectRatio="none"
      >
        {row.passEdges.map((edge, index) => {
          const fromX = x(edge.fromLane)
          const toX = x(edge.toLane)
          return (
            <path
              key={`pass-${index}`}
              d={`M ${fromX} 0 C ${fromX} 16, ${toX} 28, ${toX} ${ROW_HEIGHT}`}
              fill="none"
              stroke={colorForLane(edge.toLane)}
              strokeWidth={1.6}
              strokeOpacity={0.75}
              vectorEffect="non-scaling-stroke"
            />
          )
        })}
        {hasIncomingLine ? (
          <line
            x1={nodeX}
            y1={0}
            x2={nodeX}
            y2={ROW_HEIGHT / 2}
            stroke={colorForLane(row.lane)}
            strokeWidth={1.8}
            strokeOpacity={0.9}
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
        {row.parentEdges.map((edge, index) => {
          const toX = x(edge.toLane)
          return (
            <path
              key={`parent-${index}`}
              d={`M ${nodeX} ${ROW_HEIGHT / 2} C ${nodeX} 31, ${toX} 30, ${toX} ${ROW_HEIGHT}`}
              fill="none"
              stroke={colorForLane(edge.toLane)}
              strokeWidth={1.8}
              strokeOpacity={0.9}
              vectorEffect="non-scaling-stroke"
            />
          )
        })}
      </svg>
      <span
        className="commit-graph__node"
        style={{
          left: nodeX,
          borderColor: colorForLane(row.lane)
        }}
      />
    </div>
  )
}
