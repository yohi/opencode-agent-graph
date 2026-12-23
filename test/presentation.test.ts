import test from "node:test"
import assert from "node:assert/strict"
import {
  canHandlePanelKey,
  cellWidth,
  formatAgentLabel,
  formatDetails,
  formatGraphRow,
  formatNodeBody,
  formatParentLabel,
  formatRow,
  sanitizeLabel,
} from "../src/presentation.ts"
import type { GraphNode, TreeRow } from "../src/types.ts"

function mk(extra: Partial<GraphNode> = {}, depth = 0, isLast = true, anc: boolean[] = []): TreeRow {
  const node: GraphNode = {
    id: "s1",
    agent: "build",
    modelProvenance: "unknown",
    currentStatus: "running",
    tools: [],
    locationRelation: "unknown",
    ...extra,
  }
  return { id: node.id, depth, isLast, ancestorContinues: anc, node }
}

test("sanitizeLabel strips ANSI/ESC, controls, bidi", () => {
  assert.equal(sanitizeLabel("\x1b[31mred\x1b[0m"), "red")
  assert.equal(sanitizeLabel("a\x1b]0;title\x07b"), "ab")
  assert.equal(sanitizeLabel("a\x00b\x07c\x7fd\u0085e\u009bf"), "abcdef")
  assert.equal(sanitizeLabel("a\u202eb\u2066c\u2069d\u200ee\u200ff\u061cg"), "abcdefg")
  assert.equal(sanitizeLabel("a\nb\tc"), "abc")
  assert.equal(sanitizeLabel("plain"), "plain")
})

test("cellWidth: ascii, CJK, emoji, combining", () => {
  assert.equal(cellWidth("abc"), 3)
  assert.equal(cellWidth("日本"), 4)
  assert.equal(cellWidth("😀"), 2)
  assert.equal(cellWidth("e\u0301"), 1)
  assert.equal(cellWidth("👨‍👩‍👧"), 2)
})

function maxW(row: TreeRow, width: number, ascii: boolean): void {
  const r = formatRow(row, width, ascii)
  assert.ok(cellWidth(r.primary) <= width, `primary ${r.primary} > ${width}`)
  if (r.detail !== undefined) assert.ok(cellWidth(r.detail) <= width, `detail ${r.detail} > ${width}`)
}

test("formatRow never overflows for CJK/emoji/combining/long model ids", () => {
  const row = mk(
    {
      agent: "日本語エージェント😀e\u0301",
      observedModel: { providerID: "p", modelID: "very-long-model-identifier-".repeat(5) },
      modelProvenance: "current-observed",
      elapsedMs: 65000,
      tools: [1, 2, 3, 4].map((i) => ({ id: `t${i}`, name: `tool日本${i}`, state: "running" as const })),
    },
    3,
    false,
    [false, true, false],
  )
  for (let w = 1; w <= 120; w++) {
    maxW(row, w, false)
    maxW(row, w, true)
  }
})

test("formatRow width tiers", () => {
  const row = mk({ agent: "build", currentStatus: "running" })
  const narrow = formatRow(row, 23, false)
  assert.equal(narrow.detail, undefined)
  assert.ok(!narrow.primary.includes("running"))
  const compact = formatRow(row, 24, false)
  assert.equal(compact.detail, undefined)
  assert.ok(compact.primary.includes("build") && compact.primary.includes("running"))
  const mid = formatRow(row, 39, false)
  assert.equal(mid.detail, undefined)
  assert.ok(mid.primary.includes("build") && mid.primary.includes("running"))
  const wide = formatRow(
    mk({ observedModel: { providerID: "anthropic", modelID: "m1" }, modelProvenance: "current-observed", elapsedMs: 5000 }),
    40,
    false,
  )
  assert.ok(wide.detail?.includes("anthropic/m1"))
  assert.ok(wide.detail?.includes("current"))
  assert.ok(wide.detail?.includes("5s"))
})

test("formatRow reserves status before truncating long agents at 24–39 columns", () => {
  for (const width of [24, 30, 39]) {
    const longAgent = mk(
      { agent: "agent-name-that-is-much-too-long", currentStatus: "idle", lastOutcome: "interrupted" },
      2,
      false,
      [false, true],
    )
    const result = formatRow(longAgent, width, false)
    assert.ok(result.primary.includes("idle (interrupted)"), result.primary)
    maxW(longAgent, width, false)

    const shortAgent = mk({ agent: "build", currentStatus: "running" })
    const short = formatRow(shortAgent, width, false)
    assert.ok(short.primary.includes("build") && short.primary.includes("running"), short.primary)
    maxW(shortAgent, width, false)
  }
})

test("formatRow: provenance labels distinct; tools max 3", () => {
  const d = (extra: Partial<GraphNode>) => formatRow(mk(extra), 100, false).detail ?? ""
  const m = { providerID: "p", modelID: "m" }
  const cur = d({ observedModel: m, modelProvenance: "current-observed" })
  const last = d({ observedModel: m, modelProvenance: "last-observed" })
  const sel = d({ selectedModel: m, modelProvenance: "selected" })
  const unk = d({ modelProvenance: "unknown" })
  assert.equal(new Set([cur, last, sel, unk]).size, 4)
  assert.match(cur, /current/)
  assert.match(last, /last/)
  assert.match(sel, /selected/)
  assert.match(unk, /unknown/)
  const tools = ["t1", "t2", "t3", "t4", "t5"].map((n) => ({ id: n, name: n, state: "running" as const }))
  const td = d({ tools: tools.slice(0, 3), runningToolCount: tools.length })
  assert.ok(td.includes("t1") && td.includes("t3"))
  assert.ok(!td.includes("t4"))
})

test("formatRow: cross-location and unknown location/tool states are distinct at detail width", () => {
  const different = formatRow(
    mk({ locationRelation: "different-directory", runningToolCount: 2, tools: [{ id: "t", name: "edit", state: "running" }] }),
    40,
    false,
  )
  const unknown = formatRow(
    mk({ locationRelation: "unknown" }),
    40,
    false,
  )
  assert.match(different.primary, /cross-location/)
  assert.match(different.detail ?? "", /2 running.*edit/)
  assert.match(unknown.primary, /location unknown/)
  assert.match(unknown.detail ?? "", /tools: \?/)
})

test("formatRow sanitizes labels and connectors have ascii fallback", () => {
  const evil = mk({ agent: "\x1b[31mevil\u202e" }, 2, false, [false, true])
  const u = formatRow(evil, 60, false).primary
  const a = formatRow(evil, 60, true).primary
  assert.ok(!u.includes("\x1b") && !u.includes("\u202e"))
  assert.ok(u.includes("│") && u.includes("├"))
  assert.ok(a.includes("|") && a.includes("+--"))
  assert.ok(!/[^\x20-\x7e]/.test(a))
  const last = formatRow(mk({}, 1, true, [false]), 60, true).primary
  assert.ok(last.includes("`--"))
  assert.ok(formatRow(mk({}, 1, true, [false]), 60, false).primary.includes("└"))
})

test("formatRow sanitizes supplied agent names and falls back for empty names", () => {
  const row = mk({ agent: "node-agent" })
  const sanitized = formatRow(row, 80, true, "\x1b[31mcafé\u202e")
  const fallback = formatRow(row, 80, true, "")

  assert.ok(!/[^\x20-\x7e]/.test(sanitized.primary))
  assert.ok(!sanitized.primary.includes("\x1b"))
  assert.ok(sanitized.primary.includes("caf?"))
  assert.ok(fallback.primary.includes("agent"))
})

test("formatGraphRow sanitizes supplied agent names and falls back for empty names", () => {
  const row = mk({ agent: "node-agent" })
  const sanitized = formatGraphRow(row, 80, 2, true, undefined, undefined, "\x1b[31mcafé\u202e")
  const fallback = formatGraphRow(row, 80, 2, true, undefined, undefined, "")

  assert.ok(sanitized)
  assert.ok(!/[^\x20-\x7e]/.test(sanitized.primary))
  assert.ok(!sanitized.primary.includes("\x1b"))
  assert.ok(sanitized.primary.includes("caf?"))
  assert.ok(fallback?.primary.includes("agent"))
})

test("canHandlePanelKey only when all true", () => {
  for (let i = 0; i < 16; i++) {
    const [a, b, c, d] = [!!(i & 1), !!(i & 2), !!(i & 4), !!(i & 8)]
    assert.equal(canHandlePanelKey(a, b, c, d), i === 15)
  }
})

test("sanitizeLabel strips line separators, zero-width/format chars, tags", () => {
  assert.equal(sanitizeLabel("a\u2028b\u2029c"), "abc")
  assert.equal(sanitizeLabel("a\u200bb\u200cc\u200dd\u2060e\ufefff\u206ag\u206fh"), "abcdefgh")
  assert.equal(sanitizeLabel("a\u{e0001}\u{e0041}\u{e007f}b"), "ab")
})

test("provenance tag survives long model IDs at every detail width", () => {
  const m = { providerID: "prov", modelID: "very-long-model-identifier-".repeat(6) }
  const cases: [Partial<GraphNode>, string][] = [
    [{ observedModel: m, modelProvenance: "current-observed" }, "current"],
    [{ observedModel: m, modelProvenance: "last-observed" }, "last"],
    [{ selectedModel: m, modelProvenance: "selected" }, "selected"],
    [{ modelProvenance: "unknown" }, "unknown"],
  ]
  for (const [extra, tag] of cases) {
    for (let w = 40; w <= 150; w++) {
      for (const ascii of [false, true]) {
        const d = formatRow(mk({ ...extra, elapsedMs: 9000 }), w, ascii).detail ?? ""
        assert.ok(d.includes(tag), `${tag} missing at ${w}: ${d}`)
        assert.ok(cellWidth(d) <= w)
      }
    }
  }
})

test("40-column detail keeps Tool state visible ahead of long model names", () => {
  const longModel = {
    providerID: "provider-name-that-is-deliberately-long",
    modelID: "model-name-that-is-deliberately-long",
  }
  const running = formatRow(
    mk({
      observedModel: longModel,
      modelProvenance: "current-observed",
      runningToolCount: 12,
      tools: [{ id: "t1", name: "representative-tool-name", state: "running" }],
    }),
    40,
    false,
  )
  const unknown = formatRow(
    mk({ observedModel: longModel, modelProvenance: "current-observed" }),
    40,
    false,
  )
  assert.match(running.detail ?? "", /tools:\s*12 running/)
  assert.match(unknown.detail ?? "", /tools:\s*\?/)
  assert.ok(running.detail?.includes("repres…"))
  assert.ok(cellWidth(running.detail ?? "") <= 40)
  assert.ok(cellWidth(unknown.detail ?? "") <= 40)
})

test("ascii connectors have equal width per level", () => {
  const w = (r: TreeRow) => formatRow(r, 100, true).primary.indexOf("build")
  assert.equal(w(mk({}, 1, false, [false])), w(mk({}, 1, true, [false])))
  const deepVert = w(mk({}, 3, true, [false, true, true]))
  const deepBlank = w(mk({}, 3, true, [false, false, false]))
  assert.equal(deepVert, deepBlank)
  assert.equal(w(mk({}, 2, true, [false, true])) - w(mk({}, 1, true, [false])), 4)
})

test("empty-after-sanitize agent falls back to placeholder", () => {
  assert.ok(formatRow(mk({ agent: "\x1b[31m\u202e" }), 60, false).primary.includes("agent"))
  assert.ok(formatRow(mk({ agent: "" }), 30, true).primary.includes("agent"))
})

test("formatDetails shows selected agent evidence, unknowns, and bounded sanitized lines", () => {
  const details = formatDetails(
    mk({
      agent: "build\x1b[31m\u202e",
      selectedModel: { providerID: "openai", modelID: "gpt-6" },
      modelProvenance: "selected",
      currentStatus: "running",
      elapsedMs: 12_000,
      parentID: "parent-1",
      runningToolCount: 2,
      tools: [{ id: "t1", name: "read_file", state: "running" }],
    }).node,
    32,
    false,
    "Coordinator",
  )
  assert.ok(details[0]?.includes("build"))
  assert.ok(details.some((line) => line.includes("running")))
  assert.ok(details.some((line) => line.includes("openai/gpt-6")))
  assert.ok(details.some((line) => line.includes("Parent: Coordinator")))
  assert.ok(details.every((line) => !line.includes("parent-1")))
  assert.ok(details.some((line) => line.includes("read_file")))
  assert.ok(details.every((line) => !line.includes("\u202e") && cellWidth(line) <= 32))

  const unknown = formatDetails(mk({ agent: "review" }).node, 24, true)
  assert.ok(unknown.some((line) => line.includes("model ?")))
  assert.ok(unknown.some((line) => line.includes("tools: ?")))
})

test("formatDetails reports a recorded last outcome for a non-idle agent only when evidence exists", () => {
  const retried = formatDetails(mk({ currentStatus: "running", lastOutcome: "failed" }).node, 80, false)
  assert.ok(retried.includes("Last outcome: failed"))
  for (const extra of [{ currentStatus: "running" }, { currentStatus: "idle", lastOutcome: "failed" }] as const) {
    assert.ok(!formatDetails(mk(extra).node, 80, false).join("\n").includes("Last outcome"))
  }
})

test("formatNodeBody splits only an idle status that carries an outcome", () => {
  const status = (extra: Partial<GraphNode>, width: number) =>
    formatNodeBody(mk(extra).node, width, false)
      .filter((line) => line.kind === "status")
      .map((line) => line.text)

  assert.deepEqual(status({ currentStatus: "idle", lastOutcome: "interrupted" }, 8), ["○ idle", "(interrupted)"])
  assert.deepEqual(status({ currentStatus: "idle" }, 5), ["○ idle"])
  assert.deepEqual(status({ currentStatus: "running" }, 8), ["● running"])
  assert.deepEqual(status({ currentStatus: "running", lastOutcome: "failed" }, 8), ["● running"])
  assert.deepEqual(status({ currentStatus: "unknown" }, 8), ["? unknown"])
})

test("formatDetails wraps a long model so provider, name and provenance stay complete", () => {
  const node = mk({
    modelProvenance: "last-observed",
    observedModel: { providerID: "provider-name", modelID: "a-very-long-model-identifier-20260101" },
  }).node
  for (const width of [19, 30, 40]) {
    const details = formatDetails(node, width, false)
    assert.ok(details.every((line) => cellWidth(line) <= width))
    const model = details.slice(details.findIndex((l) => l.startsWith("Model:")), details.findIndex((l) => l.startsWith("Parent:")))
    assert.match(model[0]!, /^Model: \[last\]/)
    assert.equal(model.slice(1).map((l) => l.trim()).join(""), "provider-name/a-very-long-model-identifier-20260101")
  }
  assert.ok(formatDetails(node, 120, false).includes("Model: [last] provider-name/a-very-long-model-identifier-20260101"))
})

test("formatGraphRow preserves evidence and displays only verified parent-child links", () => {
  const root = mk(
    {
      id: "root-id",
      agent: "Coordinator",
      selectedModel: { providerID: "openai", modelID: "root-model" },
      modelProvenance: "selected",
      currentStatus: "idle",
    },
  )
  const left = mk(
    {
      id: "left-id",
      parentID: "root-id",
      agent: "worker",
      observedModel: { providerID: "anthropic", modelID: "model-a" },
      modelProvenance: "current-observed",
      currentStatus: "running",
    },
    1,
    false,
    [false],
  )
  const right = mk(
    {
      id: "right-id",
      parentID: "root-id",
      agent: "worker",
      selectedModel: { providerID: "google", modelID: "model-b" },
      modelProvenance: "selected",
      currentStatus: "unknown",
    },
    1,
    true,
    [false],
  )
  const grandchild = mk(
    {
      id: "grandchild-id",
      parentID: "left-id",
      agent: "grandchild",
      modelProvenance: "unknown",
      currentStatus: "idle",
    },
    2,
    true,
    [false, false],
  )
  const otherGrandchild = mk(
    {
      id: "other-grandchild-id",
      parentID: "right-id",
      agent: "grandchild",
      modelProvenance: "unknown",
      currentStatus: "running",
    },
    2,
    true,
    [true, false],
  )
  const parentRows = [left, right]
  const leftParentLabel = formatParentLabel(left, parentRows, false)
  const rightParentLabel = formatParentLabel(right, parentRows, false)
  assert.equal(leftParentLabel, "worker (1)")
  assert.equal(rightParentLabel, "worker (2)")
  const graph = (row: TreeRow, parent?: TreeRow, ascii = false, parentLabel?: string) =>
    (formatGraphRow as unknown as (...args: unknown[]) => { primary: string; detail?: string; status: string })(
      row,
      100,
      2,
      ascii,
      parent,
      parentLabel,
      formatAgentLabel(row, [root, left, right, grandchild, otherGrandchild], ascii),
    )

  const rootView = graph(root)
  const leftView = graph(left, root)
  const rightView = graph(right, root)
  const grandchildView = graph(grandchild, left, false, leftParentLabel)
  const otherGrandchildView = graph(otherGrandchild, right, false, rightParentLabel)
  assert.match(rootView.primary, /Coordinator.*idle/)
  assert.equal(rootView.status, "idle")
  assert.match(rootView.detail ?? "", /selected.*openai\/root-model/)
  assert.match(leftView.primary, /Coordinator.*worker.*running/)
  assert.equal(leftView.status, "running")
  assert.match(leftView.primary, /worker \(1\)/)
  assert.match(leftView.detail ?? "", /current.*anthropic\/model-a/)
  assert.match(rightView.primary, /Coordinator.*worker.*unknown/)
  assert.equal(rightView.status, "unknown")
  assert.match(rightView.primary, /worker \(2\)/)
  assert.match(rightView.detail ?? "", /selected.*google\/model-b/)
  assert.match(grandchildView.primary, /worker \(1\).*grandchild.*idle/)
  assert.match(grandchildView.detail ?? "", /unknown.*model \?/)
  assert.match(otherGrandchildView.primary, /worker \(2\).*grandchild.*running/)
  assert.match(otherGrandchildView.detail ?? "", /unknown.*model \?/)
  assert.ok(
    formatDetails(grandchild.node, 100, false, leftParentLabel).some((line) => line.includes("Parent: worker (1)")),
  )
  assert.ok(
    formatDetails(otherGrandchild.node, 100, false, rightParentLabel).some((line) => line.includes("Parent: worker (2)")),
  )
  for (const view of [rootView, leftView, rightView, grandchildView, otherGrandchildView]) {
    assert.ok(cellWidth(view.primary) <= 100)
    assert.ok(view.detail === undefined || cellWidth(view.detail) <= 100)
    assert.ok(!view.primary.includes("root-id") && !view.primary.includes("left-id"))
  }
  assert.equal(graph(left, right), undefined)
  const ascii = graph(left, root, true)
  assert.match(ascii.primary, /Coordinator.*worker.*running/)
  assert.match(ascii.detail ?? "", /current.*anthropic\/model-a/)
  assert.ok(!/[^\x20-\x7e]/.test(ascii.primary + (ascii.detail ?? "")))
})

test("wide graph keeps unselected status and matching duplicate labels within width", () => {
  const rows = [
    mk(
      {
        id: "root",
        agent: "Coordinator",
        currentStatus: "idle",
        selectedModel: { providerID: "openai", modelID: "root-model" },
        modelProvenance: "selected",
        locationRelation: "same-directory",
      },
    ),
    mk(
      {
        id: "parent-a",
        parentID: "root",
        agent: "worker",
        currentStatus: "running",
        modelProvenance: "unknown",
        locationRelation: "same-directory",
      },
      1,
      false,
      [false],
    ),
    mk(
      {
        id: "parent-b",
        parentID: "root",
        agent: "worker",
        currentStatus: "unknown",
        modelProvenance: "unknown",
        locationRelation: "unknown",
      },
      1,
      true,
      [false],
    ),
    mk(
      {
        id: "child-a",
        parentID: "parent-a",
        agent: "a".repeat(45),
        currentStatus: "running",
        observedModel: { providerID: "anthropic", modelID: "model-a" },
        modelProvenance: "current-observed",
        locationRelation: "different-directory",
      },
      2,
      false,
      [false, false],
    ),
    mk(
      {
        id: "child-b",
        parentID: "parent-b",
        agent: "b".repeat(45),
        currentStatus: "idle",
        lastOutcome: "failed",
        selectedModel: { providerID: "google", modelID: "model-b" },
        modelProvenance: "selected",
        locationRelation: "unknown",
      },
      2,
      true,
      [false, false],
    ),
  ]
  const parentA = formatParentLabel(rows[1]!, rows, false)
  const parentB = formatParentLabel(rows[2]!, rows, false)
  assert.notEqual(parentA, parentB)

  for (const width of [79, 80, 120]) {
    for (const [row, parent, label, status, model, location] of [
      [rows[1]!, rows[0]!, "Coordinator", "running", "model ?", "Location: same directory"],
      [rows[2]!, rows[0]!, "Coordinator", "unknown", "model ?", "Location: unknown"],
      [rows[3]!, rows[1]!, parentA, "running", "anthropic/model-a", "cross-location"],
      [rows[4]!, rows[2]!, parentB, "idle (failed)", "google/model-b", "Location: unknown"],
    ] as const) {
      const view = formatGraphRow(row, width, 2, false, parent, label)!
      assert.ok(cellWidth(view.primary) <= width)
      assert.ok(view.detail !== undefined && cellWidth(view.detail) <= width)
      assert.equal(view.status, status)
      assert.match(view.primary, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      assert.match(`${view.detail}`, new RegExp(model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      assert.match(`${view.detail}`, new RegExp(location))
      assert.ok(!view.primary.includes(row.id) && !view.detail?.includes(row.id))
    }
  }
})

test("parent labels disambiguate original names and ASCII-collapsed names", () => {
  const rows = [
    mk({ id: "worker-a", agent: "worker" }, 1),
    mk({ id: "worker-b", agent: "worker" }, 1),
    mk({ id: "literal", agent: "worker (1)" }, 1),
    mk({ id: "unicode-a", agent: "wörker" }, 1),
    mk({ id: "ascii-a", agent: "w?rker" }, 1),
  ]
  const labels = rows.map((row) => formatParentLabel(row, rows, false))
  assert.equal(new Set(labels).size, labels.length)
  assert.ok(labels.includes("worker (1)"))
  assert.ok(labels.includes("worker (2)"))
  assert.ok(labels.includes("worker (3)"))
  assert.equal(formatAgentLabel(rows[0]!, rows, false), labels[0])

  const asciiLabels = rows.map((row) => formatParentLabel(row, rows, true))
  assert.equal(new Set(asciiLabels).size, asciiLabels.length)
  assert.notEqual(asciiLabels[3], asciiLabels[4])
  assert.equal(formatAgentLabel(rows[3]!, rows, true), asciiLabels[3])
  assert.ok(asciiLabels.every((value) => /^[\x20-\x7e]+$/.test(value)))
})

test("wide graph falls back when a duplicate parent label would be truncated", () => {
  const root = mk({ id: "root", agent: "R".repeat(30), locationRelation: "same-directory" })
  const parentA = mk(
    {
      id: "parent-a",
      parentID: "root",
      agent: "longname",
      currentStatus: "idle",
      lastOutcome: "failed",
      locationRelation: "same-directory",
    },
    1,
    false,
    [false],
  )
  const parentB = mk(
    {
      id: "parent-b",
      parentID: "root",
      agent: "longname",
      currentStatus: "idle",
      lastOutcome: "failed",
      locationRelation: "same-directory",
    },
    1,
    true,
    [false],
  )
  const childA = mk({ id: "child-a", parentID: "parent-a", agent: "child-a" }, 2, false, [false, false])
  const childB = mk({ id: "child-b", parentID: "parent-b", agent: "child-b" }, 2, true, [false, false])
  const rows = [root, parentA, parentB, childA, childB]

  for (const ascii of [false, true]) {
    const labels = [parentA, parentB].map((parent) => formatAgentLabel(parent, rows, ascii))
    assert.notEqual(labels[0], labels[1])
    for (const [index, parent, child] of [
      [0, parentA, childA],
      [1, parentB, childB],
    ] as const) {
      const parentLabel = labels[index]!
      const parentGraph = formatGraphRow(parent, 80, 2, ascii, root, formatAgentLabel(root, rows, ascii), parentLabel)
      assert.equal(parentGraph, undefined, "truncated graph parent must use the Tree row")
      const displayedParent = parentGraph ?? formatRow(parent, 80, ascii, parentLabel)
      const displayedChild = formatGraphRow(
        child,
        80,
        2,
        ascii,
        parent,
        parentLabel,
        formatAgentLabel(child, rows, ascii),
      )!
      assert.ok(displayedParent.primary.includes(parentLabel))
      assert.ok(displayedChild.primary.includes(parentLabel))
      assert.ok(cellWidth(displayedParent.primary) <= 80)
      assert.ok(cellWidth(displayedChild.primary) <= 80)
    }

    const wideParentLabel = formatAgentLabel(parentA, rows, ascii)
    const wideParent = formatGraphRow(
      parentA,
      120,
      2,
      ascii,
      root,
      formatAgentLabel(root, rows, ascii),
      wideParentLabel,
    )
    assert.ok(wideParent?.primary.includes(wideParentLabel))
  }
})

test("formatGraphRow lays generations out horizontally without exceeding panel width", () => {
  const parent = mk({ id: "parent", agent: "parent-agent" })
  const row = mk({ id: "child", parentID: "parent", agent: "child", currentStatus: "running" }, 2)
  const unicode = formatGraphRow(row, 80, 2, false, parent)!
  const ascii = formatGraphRow(row, 80, 2, true, parent)!
  assert.match(unicode.primary, /^ {36}└─ parent-agent → child/)
  assert.match(ascii.primary, /^ {36}`-- parent-agent -> child/)
  assert.ok(cellWidth(unicode.primary) <= 80)
  assert.ok(cellWidth(ascii.primary) <= 80)
  const deepParent = mk({ id: "depth-15", agent: "parent" }, 15)
  const deep = formatGraphRow(
    mk({ id: "depth-16", parentID: "depth-15", agent: "grandchild" }, 16),
    80,
    16,
    false,
    deepParent,
  )!
  assert.match(deep.primary, /grandchild/)
  assert.match(deep.primary, /running/)
  assert.ok(cellWidth(deep.primary) <= 80)
  assert.ok(deep.detail === undefined || cellWidth(deep.detail) <= 80)
})

test("wide graph truncates long labels safely and falls back when an edge label cannot fit", () => {
  const parent = mk({ id: "parent", agent: "親エージェント" })
  const child = mk(
    {
      id: "child",
      parentID: "parent",
      agent: "子Agentの非常に長い名称".repeat(4),
      observedModel: { providerID: "provider", modelID: "model-id" },
      modelProvenance: "last-observed",
      locationRelation: "unknown",
    },
    1,
  )
  for (const width of [80, 120]) {
    const view = formatGraphRow(child, width, 1, false, parent)
    assert.ok(view)
    assert.ok(cellWidth(view.primary) <= width)
    assert.ok(view.detail !== undefined && cellWidth(view.detail) <= width)
    assert.match(view.detail ?? "", /unknown.*last.*provider\/model-id/)
  }
  assert.equal(
    formatGraphRow(child, 80, 1, true, mk({ id: "parent", agent: "parent-name-that-cannot-fit-".repeat(4) })),
    undefined,
  )
})

test("selected details preserve same, different, and unknown location without exposing paths", () => {
  const details = (relation: GraphNode["locationRelation"]) =>
    formatDetails(mk({ locationRelation: relation }).node, 80, false).join("\n")
  const same = details("same-directory")
  const different = details("different-directory")
  const unknown = details("unknown")
  assert.match(same, /Location: same directory/)
  assert.match(different, /Location: different directory/)
  assert.match(unknown, /Location: unknown/)
  assert.equal(new Set([same, different, unknown]).size, 3)
  for (const value of [same, different, unknown]) {
    assert.doesNotMatch(value, /\/home\/|\/workspace\/|loc-[a-f0-9]{16}/)
  }
})

test("location relation survives compact and graph width transitions", () => {
  const row = mk({
    id: "child",
    parentID: "root",
    agent: "worker",
    currentStatus: "running",
    locationRelation: "different-directory",
  }, 1)
  const unknown = mk({
    id: "child",
    parentID: "root",
    agent: "worker",
    currentStatus: "running",
    locationRelation: "unknown",
  }, 1)
  const root = mk({ id: "root", agent: "root", locationRelation: "same-directory" })
  assert.ok(formatRow(root, 24, false).primary.includes("="))
  const graph = (target: TreeRow) =>
    (formatGraphRow as unknown as (...args: unknown[]) => { primary: string; detail?: string })(
      target,
      80,
      2,
      false,
      root,
    )
  for (const width of [24, 39, 40, 79]) {
    const marker = width < 40 ? "≠" : "cross-location"
    assert.ok(formatRow(row, width, false).primary.includes(marker), `cross-location missing at ${width}`)
    assert.ok(
      formatRow(unknown, width, false).primary.includes(width < 40 ? "?" : "location unknown"),
      `unknown location missing at ${width}`,
    )
  }
  for (const target of [row, unknown]) {
    const rendered = graph(target)
    assert.match(`${rendered.primary}\n${rendered.detail ?? ""}`, /cross-location|location unknown/)
  }
})
