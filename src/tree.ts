import type { GraphNode, GraphSnapshot, SessionId, TreeRow } from "./types.ts"

function compareNodes(a: GraphNode, b: GraphNode): number {
  const ta = a.createdAt
  const tb = b.createdAt
  if (ta !== undefined && tb !== undefined && ta !== tb) return ta - tb
  if (ta !== undefined && tb === undefined) return -1
  if (ta === undefined && tb !== undefined) return 1
  if (a.id < b.id) return -1
  if (a.id > b.id) return 1
  return 0
}

/**
 * Depth-first flatten of session-parent structure. Only nodes reachable from a
 * parentless root are emitted (orphans and cycles are dropped); the first node
 * seen for a duplicate ID wins. `ancestorContinues[i]` tells whether the
 * ancestor at depth i has a later sibling (length === depth).
 */
export function flattenTree(snapshot: GraphSnapshot): readonly TreeRow[] {
  const byID = new Map<SessionId, GraphNode>()
  for (const n of snapshot.nodes) if (!byID.has(n.id)) byID.set(n.id, n)
  const children = new Map<SessionId, GraphNode[]>()
  const roots: GraphNode[] = []
  for (const n of byID.values()) {
    if (n.parentID === undefined) roots.push(n)
    else if (n.parentID !== n.id && byID.has(n.parentID)) {
      const list = children.get(n.parentID)
      if (list) list.push(n)
      else children.set(n.parentID, [n])
    }
  }
  roots.sort(compareNodes)
  const rows: TreeRow[] = []
  const visited = new Set<SessionId>()
  const walk = (list: readonly GraphNode[], depth: number, anc: readonly boolean[]): void => {
    list.forEach((n, i) => {
      if (visited.has(n.id)) return
      visited.add(n.id)
      const isLast = i === list.length - 1
      rows.push({ id: n.id, depth, isLast, ancestorContinues: anc, node: n })
      const kids = (children.get(n.id) ?? []).slice().sort(compareNodes)
      walk(kids, depth + 1, [...anc, !isLast])
    })
  }
  walk(roots, 0, [])
  return rows
}

export function summarize(snapshot: GraphSnapshot): { running: number; idle: number; unknown: number } {
  const out = { running: 0, idle: 0, unknown: 0 }
  for (const n of snapshot.nodes) out[n.currentStatus]++
  return out
}

export function resolveSelection(rows: readonly TreeRow[], selectedID?: SessionId): SessionId | undefined {
  if (selectedID !== undefined && rows.some((r) => r.id === selectedID)) return selectedID
  return rows[0]?.id
}

export function moveSelection(
  rows: readonly TreeRow[],
  selectedID: SessionId | undefined,
  delta: -1 | 1,
): SessionId | undefined {
  if (selectedID === undefined) return undefined
  const i = rows.findIndex((r) => r.id === selectedID)
  if (i < 0) return undefined
  const j = Math.min(rows.length - 1, Math.max(0, i + delta))
  return rows[j]?.id
}

/** Horizontal offset for a generation column, bounded by the final terminal cell. */
export function graphIndent(depth: number, width: number, maxDepth: number): number {
  if (
    !Number.isFinite(depth) ||
    !Number.isFinite(width) ||
    !Number.isFinite(maxDepth) ||
    width <= 43 ||
    depth <= 0 ||
    maxDepth <= 0
  )
    return 0
  const columns = Math.min(24, Math.floor((Math.floor(width) - 43) / Math.max(1, Math.floor(maxDepth))))
  return Math.min(Math.floor(depth) * columns, Math.floor(width) - 1)
}

/** Selects the nearest row in an adjacent generation; ties follow tree order. */
export function moveSelectionHorizontal(
  rows: readonly TreeRow[],
  selectedID: SessionId | undefined,
  delta: -1 | 1,
): SessionId | undefined {
  if (selectedID === undefined) return undefined
  const current = rows.findIndex((row) => row.id === selectedID)
  if (current < 0) return undefined
  const selected = rows[current]!
  const depth = selected.depth + delta
  const related = rows.filter(
    (row) => row.depth === depth && (delta === 1 ? row.node.parentID === selected.id : selected.node.parentID === row.id),
  )
  if (related.length > 0) {
    return related.reduce(
      (best, row) =>
        Math.abs(rows.indexOf(row) - current) < Math.abs(rows.indexOf(best) - current) ? row : best,
      related[0]!,
    ).id
  }
  return undefined
}
