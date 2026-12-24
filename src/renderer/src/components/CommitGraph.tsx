import {
  GIT_LANE_COLORS,
  type GitGraphRow
} from '../lib/gitGraph'

const LANE_WIDTH = 12
const PADDING_X = 6
const ROW_HEIGHT = 44

function colorForLane(index: number): string {
  return GIT_LANE_COLORS[index % GIT_LANE_COLORS.length]
}

export function CommitGraph({
  row,
  maxLanes
}: {
  row: GitGraphRow
  maxLanes: number
}): React.JSX.Element {
  const width = Math.max(1, maxLanes) * LANE_WIDTH + PADDING_X * 2
  const x = (lane: number): number => PADDING_X + lane * LANE_WIDTH + LANE_WIDTH / 2
  const nodeX = x(row.lane)
  const hasIncomingLine =
    !row.newHead && row.incoming.includes(row.hash)

  return (
    <svg
      className="commit-graph"
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      aria-hidden="true"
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
        />
      ) : null}
      {row.parentEdges.map((edge, index) => {
        const toX = x(edge.toLane)
        return (
          <path
            key={`parent-${index}`}
            d={`M ${nodeX} ${ROW_HEIGHT / 2} C ${nodeX} 31, ${toX} 30, ${toX} ${ROW_HEIGHT}`}
            fill="none"
            stroke={colorForLane(edge.toLane === row.lane ? row.lane : edge.toLane)}
            strokeWidth={1.8}
            strokeOpacity={0.9}
          />
        )
      })}
      <circle
        cx={nodeX}
        cy={ROW_HEIGHT / 2}
        r={4}
        fill="#0b131c"
        stroke={colorForLane(row.lane)}
        strokeWidth={2.2}
      />
    </svg>
  )
}
