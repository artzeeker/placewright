import { describe, expect, it } from 'vitest'
import type { GitCommitSummary } from '@shared/contracts'
import { layoutCommitGraph } from '../../src/renderer/src/lib/gitGraph'

function commit(
  hash: string,
  parents: string[] = []
): GitCommitSummary {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    parents,
    authorName: 'Test',
    authorEmail: 'test@example.com',
    authoredAt: '2026-01-01T00:00:00Z',
    committedAt: '2026-01-01T00:00:00Z',
    subject: hash,
    refs: []
  }
}

describe('layoutCommitGraph', () => {
  it('lays out linear history on a single lane', () => {
    const layout = layoutCommitGraph([
      commit('c3', ['c2']),
      commit('c2', ['c1']),
      commit('c1', [])
    ])

    expect(layout.maxLanes).toBe(1)
    expect(layout.rows.map((row) => [row.hash, row.lane, row.outgoing.length])).toEqual([
      ['c3', 0, 1],
      ['c2', 0, 1],
      ['c1', 0, 0]
    ])
    expect(layout.rows[0].newHead).toBe(true)
    expect(layout.rows[1].newHead).toBe(false)
    expect(layout.rows[1].parentEdges).toEqual([{ toLane: 0 }])
  })

  it('fans out merge parents and collapses them back to a shared base', () => {
    const layout = layoutCommitGraph([
      commit('merge', ['a', 'b']),
      commit('a', ['base']),
      commit('b', ['base']),
      commit('base', [])
    ])

    expect(layout.maxLanes).toBe(2)
    expect(layout.rows[0]).toMatchObject({
      hash: 'merge',
      lane: 0,
      outgoing: ['a', 'b'],
      parentEdges: [{ toLane: 0 }, { toLane: 1 }]
    })
    expect(layout.rows[1]).toMatchObject({
      hash: 'a',
      lane: 0,
      outgoing: ['base', 'b'],
      passEdges: [{ fromLane: 1, toLane: 1 }]
    })
    expect(layout.rows[2]).toMatchObject({
      hash: 'b',
      lane: 1,
      outgoing: ['base'],
      passEdges: [{ fromLane: 0, toLane: 0 }],
      parentEdges: [{ toLane: 0 }]
    })
    expect(layout.rows[3]).toMatchObject({
      hash: 'base',
      lane: 0,
      outgoing: []
    })
  })

  it('allocates a new lane for a second branch head and joins it at the fork point', () => {
    const layout = layoutCommitGraph([
      commit('main2', ['fork']),
      commit('feature1', ['fork']),
      commit('fork', ['base']),
      commit('base', [])
    ])

    expect(layout.maxLanes).toBe(2)
    expect(layout.rows[0]).toMatchObject({
      hash: 'main2',
      lane: 0,
      outgoing: ['fork']
    })
    expect(layout.rows[1]).toMatchObject({
      hash: 'feature1',
      lane: 1,
      incoming: ['fork', 'feature1'],
      outgoing: ['fork'],
      newHead: true,
      parentEdges: [{ toLane: 0 }],
      passEdges: [{ fromLane: 0, toLane: 0 }]
    })
    expect(layout.rows[2]).toMatchObject({
      hash: 'fork',
      lane: 0,
      parentEdges: [{ toLane: 0 }]
    })
  })
})
