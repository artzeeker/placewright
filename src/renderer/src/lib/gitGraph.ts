import type { GitCommitSummary } from '@shared/contracts'
import { DEFAULT_THEME_MODE, ROBLUE_THEME_TOKENS, type ThemeMode } from '@shared/themeTokens'

export const GIT_LANE_COLORS = [
  ...ROBLUE_THEME_TOKENS[DEFAULT_THEME_MODE].gitLaneColors
]

export function getGitLaneColors(mode: ThemeMode = DEFAULT_THEME_MODE): readonly string[] {
  return ROBLUE_THEME_TOKENS[mode].gitLaneColors
}

export interface GitGraphPassEdge {
  fromLane: number
  toLane: number
}

export interface GitGraphParentEdge {
  toLane: number
}

export interface GitGraphRow {
  hash: string
  lane: number
  incoming: string[]
  outgoing: string[]
  passEdges: GitGraphPassEdge[]
  parentEdges: GitGraphParentEdge[]
  newHead: boolean
}

export interface GitGraphLayout {
  rows: GitGraphRow[]
  maxLanes: number
}

/**
 * Lays out commit lanes for a topo-ordered `git log` list. Lanes track active
 * parent hashes flowing downward; merge commits fan out to multiple parents.
 */
export function layoutCommitGraph(commits: GitCommitSummary[]): GitGraphLayout {
  let lanes: string[] = []
  let maxLanes = 0
  const rows: GitGraphRow[] = []

  for (const commit of commits) {
    const incoming = [...lanes]
    let lane = incoming.indexOf(commit.hash)
    const newHead = lane === -1
    if (newHead) {
      lane = incoming.length
      incoming.push(commit.hash)
    }

    const outgoing = incoming.filter((_, index) => index !== lane)
    const uniqueParents: string[] = []
    for (const parent of commit.parents) {
      if (!uniqueParents.includes(parent)) {
        uniqueParents.push(parent)
      }
    }

    let insertAt = Math.min(lane, outgoing.length)
    for (const parent of uniqueParents) {
      if (!outgoing.includes(parent)) {
        outgoing.splice(insertAt, 0, parent)
        insertAt += 1
      }
    }

    const passEdges: GitGraphPassEdge[] = []
    for (let index = 0; index < incoming.length; index += 1) {
      const hash = incoming[index]
      if (hash === commit.hash) continue
      const toLane = outgoing.indexOf(hash)
      if (toLane >= 0) {
        passEdges.push({ fromLane: index, toLane })
      }
    }

    const parentEdges: GitGraphParentEdge[] = []
    for (const parent of uniqueParents) {
      const toLane = outgoing.indexOf(parent)
      if (toLane >= 0) {
        parentEdges.push({ toLane })
      }
    }

    rows.push({
      hash: commit.hash,
      lane,
      incoming,
      outgoing,
      passEdges,
      parentEdges,
      newHead
    })
    maxLanes = Math.max(maxLanes, incoming.length, outgoing.length, lane + 1)
    lanes = outgoing
  }

  return { rows, maxLanes }
}
