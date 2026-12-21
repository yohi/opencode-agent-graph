import test from "node:test"
import assert from "node:assert/strict"
import { flattenTree, summarize, resolveSelection, moveSelection } from "../src/tree.ts"
import type { GraphNode, GraphSnapshot, Status } from "../src/types.ts"

function node(id: string, parentID?: string, extra: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    ...(parentID === undefined ? {} : { parentID }),
    modelProvenance: "unknown",
    currentStatus: "idle",
    tools: [],
    locationRelation: "unknown",
    ...extra,
  }
}

function snap(nodes: readonly GraphNode[]): GraphSnapshot {
  return { nodes, edges: [], completeness: "complete", activityFreshness: "fresh" }
}

test("flattenTree: depth, isLast, ancestorContinues for R->A->G, R->B", () => {
  const rows = flattenTree(
    snap([
      node("R", undefined, { createdAt: 1 }),
      node("A", "R", { createdAt: 2 }),
      node("G", "A", { createdAt: 3 }),
      node("B", "R", { createdAt: 4 }),
    ]),
  )
  assert.deepEqual(rows.map((r) => r.id), ["R", "A", "G", "B"])
  assert.deepEqual(rows.map((r) => r.depth), [0, 1, 2, 1])
  assert.deepEqual(rows.map((r) => r.isLast), [true, false, true, true])
  assert.deepEqual(rows.map((r) => r.ancestorContinues), [[], [false], [false, true], [false]])
})

test("flattenTree: ordering by createdAt, id tiebreak, unknown time last", () => {
  const rows = flattenTree(
    snap([
      node("R", undefined, { createdAt: 1 }),
      node("z", "R"),
      node("b", "R", { createdAt: 5 }),
      node("a", "R", { createdAt: 5 }),
      node("c", "R", { createdAt: 2 }),
      node("y", "R"),
    ]),
  )
  assert.deepEqual(rows.map((r) => r.id), ["R", "c", "a", "b", "y", "z"])
})

test("flattenTree: duplicates and cycles do not recurse forever; orphans excluded", () => {
  const rows = flattenTree(
    snap([
      node("R"),
      node("A", "R"),
      node("A", "R"),
      node("X", "Y"),
      node("Y", "X"),
      node("O", "missing"),
      node("S", "S"),
    ]),
  )
  assert.deepEqual(rows.map((r) => r.id), ["R", "A"])
})

test("flattenTree/summarize: empty", () => {
  assert.deepEqual(flattenTree(snap([])), [])
  assert.deepEqual(summarize(snap([])), { running: 0, idle: 0, unknown: 0 })
})

test("summarize counts statuses", () => {
  const s = (id: string, st: Status) => node(id, undefined, { currentStatus: st })
  assert.deepEqual(summarize(snap([s("a", "running"), s("b", "running"), s("c", "idle"), s("d", "unknown")])), {
    running: 2,
    idle: 1,
    unknown: 1,
  })
})

const rows3 = flattenTree(snap([node("R"), node("A", "R"), node("B", "R")]))

test("resolveSelection keeps ID across reorder/update, falls back to first row", () => {
  assert.equal(resolveSelection(rows3, "B"), "B")
  const reordered = flattenTree(snap([node("R"), node("B", "R", { createdAt: 1 }), node("A", "R", { createdAt: 2 })]))
  assert.equal(resolveSelection(reordered, "B"), "B")
  assert.equal(resolveSelection(rows3, "gone"), "R")
  assert.equal(resolveSelection(rows3, undefined), "R")
  assert.equal(resolveSelection([], "A"), undefined)
})

test("moveSelection clamps at ends and rejects vanished/empty", () => {
  assert.equal(moveSelection(rows3, "R", 1), "A")
  assert.equal(moveSelection(rows3, "A", 1), "B")
  assert.equal(moveSelection(rows3, "B", 1), "B")
  assert.equal(moveSelection(rows3, "R", -1), "R")
  assert.equal(moveSelection(rows3, "B", -1), "A")
  assert.equal(moveSelection(rows3, "gone", 1), undefined)
  assert.equal(moveSelection(rows3, undefined, 1), undefined)
  assert.equal(moveSelection([], "A", 1), undefined)
})
