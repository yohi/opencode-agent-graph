import test from "node:test"
import assert from "node:assert/strict"
import { planGraph, planTreeList, type GraphPlan, type PlanNode } from "../src/graph-layout.ts"
import { cellWidth } from "../src/presentation.ts"
import { flattenTree } from "../src/tree.ts"
import type { GraphNode, GraphSnapshot, TreeRow } from "../src/types.ts"

function node(id: string, parentID?: string, extra: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    parentID,
    agent: id,
    createdAt: undefined,
    modelProvenance: "unknown",
    currentStatus: "running",
    tools: [],
    locationRelation: "same-directory",
    ...extra,
  }
}

function rowsOf(nodes: GraphNode[]): readonly TreeRow[] {
  const snapshot: GraphSnapshot = {
    nodes: nodes.map((n, i) => ({ ...n, createdAt: n.createdAt ?? i })),
    edges: [],
    completeness: "complete",
    activityFreshness: "fresh",
  }
  return flattenTree(snapshot)
}

/** Root, two branches with the same agent name, and a grandchild under each. */
const FAMILY = [
  node("root", undefined, { agent: "build" }),
  node("a", "root", { agent: "worker" }),
  node("b", "root", { agent: "worker", currentStatus: "idle", lastOutcome: "interrupted" }),
  node("c", "root", { agent: "review", currentStatus: "unknown" }),
  node("c1", "c", { agent: "grand" }),
  node("a1", "a", { agent: "grand" }),
  node("b1", "b", { agent: "grand" }),
  node("b2", "b", { agent: "grand" }),
]

const WIDTHS = [0, 23, 24, 39, 40, 79, 80, 100, 160]

const UP = 1
const DOWN = 2
const LEFT = 4
const RIGHT = 8
const LINKS: Record<string, number> = {
  "─": LEFT | RIGHT,
  "│": UP | DOWN,
  "┬": LEFT | RIGHT | DOWN,
  "├": UP | DOWN | RIGHT,
  "└": UP | RIGHT,
}

const at = (plan: GraphPlan, x: number, y: number) => plan.connectors[y]?.[x] ?? " "

/** Follows drawn line cells from a parent's port and returns the IDs of the nodes they reach. */
function reached(plan: GraphPlan, parent: PlanNode): string[] {
  const found = new Set<string>()
  const seen = new Set<string>()
  const queue: Array<[number, number, number]> =
    plan.orientation === "wide"
      ? [[parent.x + parent.width, parent.y + 1, LEFT]]
      : Array.from({ length: parent.width }, (_, i): [number, number, number] => [parent.x + i, parent.y + parent.height, UP])
  while (queue.length > 0) {
    const [x, y, from] = queue.pop()!
    const links = LINKS[at(plan, x, y)] ?? 0
    if ((links & from) === 0 || seen.has(`${x},${y}`)) continue
    seen.add(`${x},${y}`)
    if (links & RIGHT) {
      const child = plan.nodes.find((n) => n.x === x + 1 && n.y + 1 === y)
      if (child) found.add(child.id)
      else queue.push([x + 1, y, LEFT])
    }
    if (links & LEFT && from !== LEFT) queue.push([x - 1, y, RIGHT])
    if (links & UP && from !== UP) queue.push([x, y - 1, DOWN])
    if (links & DOWN && from !== DOWN) queue.push([x, y + 1, UP])
  }
  return [...found].sort()
}

function assertLinks(plan: GraphPlan, rows: readonly TreeRow[]): void {
  for (const parent of plan.nodes) {
    const children = rows.filter((r) => r.node.parentID === parent.id).map((r) => r.id)
    assert.deepEqual(reached(plan, parent), children.sort(), `links of ${parent.id} (${plan.orientation})`)
  }
  assertNoLooseEnds(plan)
}

/** Every stroke of every cell continues into another stroke or into a node edge it may attach to. */
function assertNoLooseEnds(plan: GraphPlan): void {
  const links = (x: number, y: number) => LINKS[at(plan, x, y)] ?? 0
  plan.connectors.forEach((line, y) => {
    for (let x = 0; x < line.length; x++) {
      const own = links(x, y)
      if (line[x] !== " ") assert.ok(own !== 0, `unknown glyph ${line[x]}`)
      const ends: Array<[number, boolean, string]> = [
        [
          LEFT,
          (links(x - 1, y) & RIGHT) !== 0 ||
            (plan.orientation === "wide" && plan.nodes.some((n) => n.x + n.width === x && n.y + 1 === y)),
          "left",
        ],
        [RIGHT, (links(x + 1, y) & LEFT) !== 0 || plan.nodes.some((n) => n.x === x + 1 && n.y + 1 === y), "right"],
        [
          UP,
          (links(x, y - 1) & DOWN) !== 0 ||
            (plan.orientation === "vertical" &&
              plan.nodes.some((n) => n.y + n.height === y && x >= n.x && x < n.x + n.width)),
          "up",
        ],
        [DOWN, (links(x, y + 1) & UP) !== 0, "down"],
      ]
      for (const [direction, joined, name] of ends)
        if (own & direction) assert.ok(joined, `loose ${name} stroke at ${x},${y} (${plan.orientation})`)
    }
  })
}

function assertGeometry(plan: GraphPlan, width: number): void {
  assert.ok(plan.width <= Math.max(0, width - 1), `plan ${plan.width} leaves no scrollbar cell in ${width}`)
  for (const n of plan.nodes) {
    assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.width <= plan.width && n.y + n.height <= plan.height, `${n.id} in bounds`)
    assert.equal(n.height, n.lines.length + 2, "border rows plus content")
    for (const line of n.lines) assert.ok(cellWidth(line.text) <= n.width - 4, `${n.id} "${line.text}" > ${n.width - 4}`)
    for (const m of plan.nodes) {
      if (m === n) continue
      const apart = n.x + n.width <= m.x || m.x + m.width <= n.x || n.y + n.height <= m.y || m.y + m.height <= n.y
      assert.ok(apart, `${n.id} overlaps ${m.id}`)
    }
    for (let y = n.y; y < n.y + n.height; y++)
      for (let x = n.x; x < n.x + n.width; x++) assert.equal(at(plan, x, y), " ", `connector inside ${n.id} at ${x},${y}`)
  }
  assert.equal(plan.connectors.length, plan.height)
  for (const line of plan.connectors) assert.ok(cellWidth(line) <= plan.width)
}

const text = (n: PlanNode) => n.lines.map((l) => l.text).join("\n")
const byID = (plan: GraphPlan, id: string) => plan.nodes.find((n) => n.id === id)!

test("a lone root is one boxed node without connectors", () => {
  const plan = planGraph(rowsOf([node("root", undefined, { agent: "build" })]), 100, false)!
  assert.equal(plan.nodes.length, 1)
  assert.ok(plan.nodes[0]!.x > 0, "the graph is horizontally centered in the available panel width")
  assert.ok(
    Math.abs(plan.nodes[0]!.x - (plan.width - plan.nodes[0]!.width - plan.nodes[0]!.x)) <= 1,
    "left and right graph margins are balanced",
  )
  assert.ok(plan.connectors.every((line) => line === ""), "centering keeps connector blank rows empty")
  assert.equal(plan.connectors.join("").trim(), "")
  assert.match(text(plan.nodes[0]!), /build[\s\S]*running[\s\S]*model \?/)
  assert.ok(plan.nodes[0]!.width < 50, "node is sized to its content, not to the panel")
  assertGeometry(plan, 100)
})

test("wide: generations are columns and only direct parent-child pairs are connected", () => {
  const rows = rowsOf(FAMILY)
  for (const width of [80, 100, 160]) {
    const plan = planGraph(rows, width, false)!
    assert.equal(plan.orientation, "wide", `${width}`)
    for (const row of rows) {
      const own = byID(plan, row.id)
      for (const other of rows) {
        const peer = byID(plan, other.id)
        if (other.depth === row.depth) assert.deepEqual([peer.x, peer.width], [own.x, own.width])
        if (other.depth > row.depth) assert.ok(peer.x >= own.x + own.width)
      }
    }
    assertLinks(plan, rows)
    assertGeometry(plan, width)
  }
})

test("vertical: narrow and compact widths indent by generation and keep verified links", () => {
  const rows = rowsOf(FAMILY)
  for (const width of [30, 39, 40, 79]) {
    const plan = planGraph(rows, width, false)!
    assert.equal(plan.orientation, "vertical", `${width}`)
    for (const row of rows.filter((r) => r.node.parentID !== undefined))
      assert.ok(byID(plan, row.id).x > byID(plan, row.node.parentID!).x)
    assertLinks(plan, rows)
    assertGeometry(plan, width)
  }
})

test("width boundaries: summary has no graph, and every plan stays inside the panel", () => {
  const rows = rowsOf(FAMILY)
  for (const width of WIDTHS) {
    for (const ascii of [false, true]) {
      const plan = planGraph(rows, width, ascii)
      if (width < 24) assert.equal(plan, undefined, `${width}`)
      if (plan === undefined) continue
      assert.equal(plan.orientation, width >= 80 ? "wide" : "vertical", `${width}`)
      assertGeometry(plan, width)
    }
  }
  assert.equal(planGraph([], 100, false), undefined)
})

test("a graph too deep for columns falls back to vertical as a whole, then to the tree list", () => {
  const chain = (length: number) =>
    rowsOf(Array.from({ length }, (_, i) => node(`n${i}`, i === 0 ? undefined : `n${i - 1}`)))
  const deep = planGraph(chain(6), 80, false)!
  assert.equal(deep.orientation, "vertical")
  assertLinks(deep, chain(6))
  assertGeometry(deep, 80)
  const deeper = planGraph(chain(17), 80, false)!
  assert.equal(deeper.orientation, "vertical")
  assertLinks(deeper, chain(17))
  assertGeometry(deeper, 80)
  assert.equal(planGraph(chain(17), 40, false), undefined, "no room for boxes: caller uses the tree list")
})

test("ascii plans use printable ASCII and the same geometry as unicode", () => {
  const rows = rowsOf(FAMILY)
  for (const width of [40, 100]) {
    const unicode = planGraph(rows, width, false)!
    const ascii = planGraph(rows, width, true)!
    const all = [...ascii.connectors, ...ascii.nodes.map(text)].join("")
    assert.ok(!/[^\x20-\x7e\n]/.test(all))
    const occupied = (plan: GraphPlan) => plan.connectors.map((line) => line.replace(/\S/g, "#"))
    assert.deepEqual(occupied(ascii), occupied(unicode))
  }
})

test("status is never truncated and is readable without color", () => {
  const rows = rowsOf([
    node("root", undefined, { currentStatus: "running" }),
    node("a", "root", { currentStatus: "idle", lastOutcome: "interrupted" }),
    node("b", "root", { currentStatus: "unknown" }),
  ])
  for (const width of [24, 39, 80, 160]) {
    const plan = planGraph(rows, width, false)!
    const status = (id: string) =>
      byID(plan, id)
        .lines.filter((l) => l.kind === "status")
        .map((l) => l.text)
        .join(" ")
    assert.equal(status("root"), "● running")
    assert.equal(status("a"), "○ idle (interrupted)")
    assert.equal(status("b"), "? unknown")
  }
})

test("long, wide and hostile labels stay bounded, sanitized and distinguishable", () => {
  const long = "非常に長い名称の子Agent👨‍👩‍👧e\u0301".repeat(4)
  const rows = rowsOf([
    node("root", undefined, { agent: "\x1b[31mbuild\u202e" }),
    node("a", "root", { agent: long }),
    node("b", "root", { agent: long }),
    node("c", "root", { agent: `${"shared-prefix-".repeat(4)}one` }),
    node("d", "root", {
      agent: `${"shared-prefix-".repeat(4)}two`,
      modelProvenance: "last-observed",
      observedModel: { providerID: "provider", modelID: "very-long-model-".repeat(8) },
    }),
  ])
  for (const width of [30, 80, 160]) {
    const plan = planGraph(rows, width, false)!
    assertGeometry(plan, width)
    const names = plan.nodes.map((n) => n.lines.find((l) => l.kind === "name")!.text)
    assert.equal(new Set(names).size, names.length, `${width}: ${names.join(" / ")}`)
    assert.match(names[1]!, /\(1\)$/)
    assert.match(names[2]!, /\(2\)$/)
    assert.doesNotMatch(plan.nodes.map(text).join(""), /\x1b|\u202e/)
    assert.match(text(byID(plan, "d")), /^last: very/m)
    assert.doesNotMatch(plan.nodes.map(text).join(""), /\b(root|a|b)-id\b/)
  }
})

test("supplementary evidence appears only when recorded, apart from the explicit tool state", () => {
  const bare = planGraph(rowsOf([node("root")]), 100, false)!
  assert.deepEqual(
    bare.nodes[0]!.lines.filter((l) => l.kind === "extra").map((l) => l.text),
    ["tools: ?"],
  )
  const full = planGraph(
    rowsOf([node("root", undefined, { locationRelation: "different-directory", elapsedMs: 65_000, runningToolCount: 2 })]),
    100,
    false,
  )!
  assert.match(text(full.nodes[0]!), /cross-location[\s\S]*1m5s[\s\S]*tools: 2/)
  const small = planGraph(rowsOf([node("root", undefined, { locationRelation: "unknown" })]), 24, false)!
  assert.match(text(small.nodes[0]!), /location (unknown|\?)/)
})

test("orphans and cycles never become nodes or links", () => {
  const rows = rowsOf([node("root"), node("orphan", "missing"), node("x", "y"), node("y", "x")])
  const plan = planGraph(rows, 100, false)!
  assert.deepEqual(
    plan.nodes.map((n) => n.id),
    ["root"],
  )
  assert.equal(plan.connectors.join("").trim(), "")
})

const modelLine = (plan: GraphPlan, id: string) => byID(plan, id).lines.find((l) => l.kind === "model")!.text
const ref = (providerID: string, modelID: string) => ({ providerID, modelID })

test("node model: short name with a distinct provenance marker, provider left to the details", () => {
  const rows = rowsOf([
    node("root", undefined, { modelProvenance: "selected", selectedModel: ref("openai", "gpt-6-luna") }),
    node("a", "root", { modelProvenance: "current-observed", observedModel: ref("openai", "gpt-6-luna") }),
    node("b", "root", { modelProvenance: "last-observed", observedModel: ref("openai", "gpt-6-luna") }),
    node("c", "root", { modelProvenance: "unknown", selectedModel: ref("openai", "never-shown") }),
  ])
  for (const ascii of [false, true]) {
    const plan = planGraph(rows, 100, ascii)!
    assert.deepEqual(
      ["root", "a", "b", "c"].map((id) => modelLine(plan, id)),
      ["sel: gpt-6-luna", "cur: gpt-6-luna", "last: gpt-6-luna", "model ?"],
    )
    assert.ok(!plan.nodes.map(text).join("").includes("openai"))
  }
})

test("node model: the same name from different providers shows the provider", () => {
  const rows = rowsOf([
    node("root", undefined, { modelProvenance: "selected", selectedModel: ref("openai", "gpt-6") }),
    node("a", "root", { modelProvenance: "selected", selectedModel: ref("azure", "gpt-6") }),
    node("b", "root", { modelProvenance: "selected", selectedModel: ref("openai", "other") }),
  ])
  const plan = planGraph(rows, 100, false)!
  assert.match(text(byID(plan, "root")), /sel: gpt-6\nvia openai/)
  assert.match(text(byID(plan, "a")), /sel: gpt-6\nvia azure/)
  assert.doesNotMatch(text(byID(plan, "b")), /via /)
  assertGeometry(plan, 100)
})

test("node model: a long provider name wraps so providers sharing a prefix stay distinct", () => {
  const providers = ["azure-openai-eastus", "azure-openai-westus"]
  const rows = rowsOf([
    node("root", undefined, { modelProvenance: "selected", selectedModel: ref(providers[0]!, "gpt-6") }),
    node("a", "root", { modelProvenance: "selected", selectedModel: ref(providers[1]!, "gpt-6") }),
  ])
  for (const ascii of [false, true]) {
    const plan = planGraph(rows, 24, ascii)!
    for (const [i, id] of ["root", "a"].entries()) {
      // Every line after the model ID belongs to the provider.
      const via = byID(plan, id).lines.filter((l) => l.kind === "model").slice(1)
      assert.equal(via.map((l) => l.text.trim()).join(""), `via ${providers[i]}`)
    }
    assertGeometry(plan, 24)
  }
})

test("node model: long IDs that would look the same after shortening wrap in full", () => {
  const ids = ["us.anthropic.claude-sonnet-4-5-20250929-v1:0", "us.anthropic.claude-opus-4-5-20250929-v1:0"]
  const unrelated = "gemini-3-pro-preview-with-a-long-suffix-09"
  const rows = rowsOf(
    [...ids, unrelated].map((id, i) =>
      node(`n${i}`, i === 0 ? undefined : "n0", { modelProvenance: "selected", selectedModel: ref("p", id) }),
    ),
  )
  for (const ascii of [false, true]) {
    const plan = planGraph(rows, 24, ascii)!
    const list = planTreeList(rows, 24, ascii)
    for (const [i, id] of ids.entries()) {
      const model = byID(plan, `n${i}`).lines.filter((l) => l.kind === "model")
      assert.equal(model.map((l) => l.text.trim()).join(""), `sel: ${id}`)
      const item = list.find((entry) => entry.id === `n${i}`)!
      assert.ok(item.lines.map((l) => l.trim()).join("").includes(`sel: ${id}`), item.lines.join("\n"))
    }
    // A shortened ID that no other model shares stays on one line.
    assert.equal(byID(plan, "n2").lines.filter((l) => l.kind === "model").length, 1)
    assertGeometry(plan, 24)
  }
})

test("node model: a long name keeps both ends and wide columns use spare panel width", () => {
  const id = "us.anthropic.claude-sonnet-4-5-20250929-v1:0"
  const rows = rowsOf([node("root", undefined, { modelProvenance: "selected", selectedModel: ref("p", id) })])
  const wide = planGraph(rows, 160, false)!
  assert.equal(wide.nodes[0]!.width, 40)
  for (const [width, ascii] of [[160, false], [40, false], [24, false], [24, true]] as const) {
    const line = modelLine(planGraph(rows, width, ascii)!, "root")
    assert.match(line, ascii ? /^sel: us.*\.\.\..*v1:0$/ : /^sel: us.*\u2026.*v1:0$/, `${width}: ${line}`)
  }
})

test("node tool state: unknown, confirmed zero and running stay distinct beside long model names", () => {
  const long = {
    modelProvenance: "selected" as const,
    selectedModel: { providerID: "provider", modelID: "extremely-long-model-identifier-".repeat(4) },
  }
  const rows = rowsOf([
    node("root", undefined, long),
    node("zero", "root", { ...long, runningToolCount: 0, locationRelation: "unknown" }),
    node("busy", "root", { ...long, runningToolCount: 3, locationRelation: "different-directory", elapsedMs: 65_000 }),
  ])
  for (const width of [40, 80]) {
    for (const ascii of [false, true]) {
      const plan = planGraph(rows, width, ascii)!
      const extras = (id: string) =>
        byID(plan, id)
          .lines.filter((l) => l.kind === "extra")
          .flatMap((l) => l.text.split(ascii ? " | " : " \u00b7 "))
      for (const [id, expected] of [["root", "tools: ?"], ["zero", "tools: 0"], ["busy", "tools: 3"]] as const) {
        assert.deepEqual(
          extras(id).filter((part) => part.startsWith("tools")),
          [expected],
          `${id} @${width}`,
        )
      }
      assertGeometry(plan, width)
    }
  }
})

/** A single chain d0 > d1 > ... whose boxes cannot fit; IDs differ from the visible names. */
function deepChain(depth: number): readonly TreeRow[] {
  return rowsOf(
    Array.from({ length: depth + 1 }, (_, i) =>
      node(`ses_raw_${i}`, i === 0 ? undefined : `ses_raw_${i - 1}`, {
        agent: `d${i}`,
        ...(i === depth
          ? {
              currentStatus: "idle",
              lastOutcome: "interrupted",
              locationRelation: "different-directory",
              runningToolCount: 2,
              modelProvenance: "last-observed",
              observedModel: { providerID: "provider", modelID: "very-long-model-".repeat(6) },
            }
          : {
              locationRelation: "unknown",
              modelProvenance: "selected",
              selectedModel: { providerID: "provider", modelID: "model" },
            }),
      }),
    ),
  )
}

/** The strings the panel shows for each row when boxes cannot fit. */
function fallbackText(rows: readonly TreeRow[], width: number, ascii: boolean): string[][] {
  return planTreeList(rows, width, ascii).map((item) => [...item.lines])
}

test("tree fallback keeps name, status, location, tool state and provenance inside the drawable width", () => {
  for (const [depth, width] of [[3, 24], [16, 40]] as const) {
    const rows = deepChain(depth)
    for (const ascii of [false, true]) {
      assert.equal(planGraph(rows, width, ascii), undefined, `boxes must not fit: depth ${depth} @${width}`)
      const shown = fallbackText(rows, width, ascii)
      assert.equal(shown.length, depth + 1)
      for (const [i, lines] of shown.entries()) {
        for (const line of lines) assert.ok(cellWidth(line) <= width - 1, `"${line}" > ${width - 1}`)
        const all = lines.join("\n")
        const at = `d${i} @${width}: ${all}`
        assert.match(lines[0]!, new RegExp(`\\bd${i}$`), at)
        if (i === depth) {
          assert.match(all, /idle \(interrupted\)/, at)
          assert.match(all, /cross-location/, at)
          assert.match(all, /tools: 2/, at)
          assert.match(all, /(^|\s)(last:|\[last\])/m, at)
        } else {
          assert.match(all, /running/, at)
          assert.match(all, /location (unknown|\?)/, at)
          assert.match(all, /tools: \?/, at)
          assert.match(all, /(^|\s)(sel:|\[selected\])/m, at)
        }
        assert.doesNotMatch(all, /ses_raw|\/home\/|\/sb\//, at)
        if (ascii) assert.ok(!/[^\x20-\x7e\n]/.test(all), at)
      }
    }
  }
})
