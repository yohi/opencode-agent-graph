import test from "node:test"
import assert from "node:assert/strict"
import { canHandlePanelKey, cellWidth, formatRow, sanitizeLabel } from "../src/presentation.ts"
import type { GraphNode, TreeRow } from "../src/types.ts"

function mk(extra: Partial<GraphNode> = {}, depth = 0, isLast = true, anc: boolean[] = []): TreeRow {
  const node: GraphNode = {
    id: "s1",
    agent: "build",
    modelProvenance: "unknown",
    currentStatus: "running",
    tools: [],
    crossLocation: false,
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
  const narrow = formatRow(row, 20, false)
  assert.equal(narrow.detail, undefined)
  assert.ok(!narrow.primary.includes("running"))
  const mid = formatRow(row, 30, false)
  assert.equal(mid.detail, undefined)
  assert.ok(mid.primary.includes("build") && mid.primary.includes("running"))
  const wide = formatRow(
    mk({ observedModel: { providerID: "anthropic", modelID: "m1" }, modelProvenance: "current-observed", elapsedMs: 5000 }),
    80,
    false,
  )
  assert.ok(wide.detail?.includes("anthropic/m1"))
  assert.ok(wide.detail?.includes("current"))
  assert.ok(wide.detail?.includes("5s"))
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
  const td = d({ tools })
  assert.ok(td.includes("t1") && td.includes("t3"))
  assert.ok(!td.includes("t4"))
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

test("canHandlePanelKey only when all true", () => {
  for (let i = 0; i < 16; i++) {
    const [a, b, c, d] = [!!(i & 1), !!(i & 2), !!(i & 4), !!(i & 8)]
    assert.equal(canHandlePanelKey(a, b, c, d), i === 15)
  }
})
