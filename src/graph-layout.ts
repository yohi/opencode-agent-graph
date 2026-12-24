import {
  cellWidth,
  evidencedModel,
  fitTitle,
  formatAgentLabel,
  formatNodeBody,
  nodeBodyWidth,
  treeLead,
  type NodeLine,
} from "./presentation.ts"
import { panelLayout } from "./registration.ts"
import type { SessionId, TreeRow } from "./types.ts"

/*
 * Pure drawing plan for the panel graph: boxed node rectangles plus connector cells.
 * Input is the verified rows of `flattenTree`; no I/O, host access or session operation.
 */

export type PlanNode = {
  readonly id: SessionId
  readonly x: number
  readonly y: number
  readonly width: number
  /** Content lines plus the two border rows. */
  readonly height: number
  readonly lines: readonly NodeLine[]
}

export type GraphPlan = {
  readonly orientation: "wide" | "vertical"
  readonly width: number
  readonly height: number
  /** Same order as the input rows. */
  readonly nodes: readonly PlanNode[]
  /** One string per row, drawn beneath the nodes. */
  readonly connectors: readonly string[]
}

/** Two border and two padding cells. */
const CHROME = 4
const MIN_NODE = 18
const MAX_NODE = 40
/** Body indent of a tree fallback row. */
const LIST_INDENT = 2
/** Cells between two generation columns; the trunk sits in the second one. */
const COLUMN_GAP = 4
/** Indent per generation, tried in order. */
const INDENTS = [3, 2]

const UP = 1
const DOWN = 2
const LEFT = 4
const RIGHT = 8
const UNICODE_LINES: Record<number, string> = {
  [LEFT | RIGHT]: "\u2500",
  [UP | DOWN]: "\u2502",
  [LEFT | RIGHT | DOWN]: "\u252c",
  [UP | DOWN | RIGHT]: "\u251c",
  [UP | RIGHT]: "\u2514",
}
const ASCII_LINES: Record<number, string> = {
  [LEFT | RIGHT]: "-",
  [UP | DOWN]: "|",
  [LEFT | RIGHT | DOWN]: "+",
  [UP | DOWN | RIGHT]: "+",
  [UP | RIGHT]: "`",
}

type Rect = { x: number; y: number; width: number; height: number }
type Link = (x: number, y: number, directions: number) => void

/** Rows whose model ID is also used with another provider, so the ID alone would not identify it. */
function ambiguousModels(rows: readonly TreeRow[]): boolean[] {
  const providers = new Map<string, Set<string>>()
  for (const row of rows) {
    const ref = evidencedModel(row.node)
    if (ref) providers.set(ref.modelID, (providers.get(ref.modelID) ?? new Set()).add(ref.providerID))
  }
  return rows.map((row) => (providers.get(evidencedModel(row.node)?.modelID ?? "")?.size ?? 0) > 1)
}

/** Distinct model IDs on display, so that shortening never makes two of them look alike. */
function shownModelIDs(rows: readonly TreeRow[]): string[] {
  return [...new Set(rows.flatMap((row) => evidencedModel(row.node)?.modelID ?? []))]
}

function naturalWidth(row: TreeRow, title: string, ascii: boolean, showProvider: boolean): number {
  return Math.max(MIN_NODE, Math.max(cellWidth(title), nodeBodyWidth(row.node, ascii, showProvider)) + CHROME)
}

/** Node content at the decided widths. Truncation never merges two titles of one generation. */
function nodeLines(
  rows: readonly TreeRow[],
  titles: readonly string[],
  widths: readonly number[],
  ascii: boolean,
): NodeLine[][] {
  const ambiguous = ambiguousModels(rows)
  const modelIDs = shownModelIDs(rows)
  const fitted = rows.map((_, i) => fitTitle(titles[i]!, widths[i]! - CHROME, ascii))
  const key = (i: number, title: string) => `${rows[i]!.depth}:${title}`
  const counts = new Map<string, number>()
  fitted.forEach((title, i) => counts.set(key(i, title), (counts.get(key(i, title)) ?? 0) + 1))
  const used = new Set(counts.keys())
  return rows.map((row, i) => {
    let name = fitted[i]!
    if (counts.get(key(i, name))! > 1) {
      let n = 0
      let candidate: string
      do {
        const suffix = ` (${++n})`
        candidate = `${fitTitle(titles[i]!, widths[i]! - CHROME - suffix.length, ascii)}${suffix}`
      } while (used.has(key(i, candidate)))
      used.add(key(i, candidate))
      name = candidate
    }
    const body = formatNodeBody(row.node, widths[i]! - CHROME, ascii, ambiguous[i], modelIDs)
    return [{ kind: "name", text: name }, ...body]
  })
}

function draw(width: number, height: number, ascii: boolean, route: (link: Link) => void): string[] {
  const cells = Array.from({ length: height }, () => new Array<number>(width).fill(0))
  route((x, y, directions) => {
    cells[y]![x]! |= directions
  })
  const glyphs = ascii ? ASCII_LINES : UNICODE_LINES
  return cells.map((line) =>
    line
      .map((bits) => glyphs[bits] ?? " ")
      .join("")
      .trimEnd(),
  )
}

function assemble(
  orientation: GraphPlan["orientation"],
  rows: readonly TreeRow[],
  rects: readonly Rect[],
  lines: readonly NodeLine[][],
  ascii: boolean,
  route: (link: Link) => void,
): GraphPlan {
  const width = Math.max(...rects.map((r) => r.x + r.width))
  const height = Math.max(...rects.map((r) => r.y + r.height))
  return {
    orientation,
    width,
    height,
    nodes: rows.map((row, i) => ({ id: row.id, ...rects[i]!, lines: lines[i]! })),
    connectors: draw(width, height, ascii, route),
  }
}

/** Centers a graph plan in the drawable panel width without changing its internal geometry. */
function centerPlan(plan: GraphPlan, available: number): GraphPlan {
  const offset = Math.floor(Math.max(0, available - plan.width) / 2)
  if (offset === 0) return plan
  return {
    ...plan,
    width: Math.max(plan.width + offset, available),
    nodes: plan.nodes.map((node) => ({ ...node, x: node.x + offset })),
    connectors: plan.connectors.map((line) => (line.length === 0 ? "" : `${" ".repeat(offset)}${line}`)),
  }
}

/** Row indexes of each node's direct children, one generation below it. */
function childIndexes(rows: readonly TreeRow[]): number[][] {
  const byID = new Map(rows.map((row, i) => [row.id, i]))
  const children = rows.map((): number[] => [])
  rows.forEach((row, i) => {
    const parent = row.node.parentID === undefined ? undefined : byID.get(row.node.parentID)
    if (parent !== undefined && rows[parent]!.depth === row.depth - 1) children[parent]!.push(i)
  })
  return children
}

/** Generations as columns, left to right; a parent is top-aligned with its first child. */
function planWide(
  rows: readonly TreeRow[],
  titles: readonly string[],
  available: number,
  ascii: boolean,
): GraphPlan | undefined {
  const columns: number[] = []
  const ambiguous = ambiguousModels(rows)
  rows.forEach((row, i) => {
    const wanted = Math.min(MAX_NODE, naturalWidth(row, titles[i]!, ascii, ambiguous[i]!))
    columns[row.depth] = Math.max(columns[row.depth] ?? MIN_NODE, wanted)
  })
  const gaps = COLUMN_GAP * (columns.length - 1)
  if (MIN_NODE * columns.length + gaps > available) return undefined
  let total = columns.reduce((sum, width) => sum + width, gaps)
  while (total > available) {
    columns[columns.indexOf(Math.max(...columns))]!--
    total--
  }

  const lefts = columns.map((_, depth) => columns.slice(0, depth).reduce((sum, width) => sum + width + COLUMN_GAP, 0))
  const widths = rows.map((row) => columns[row.depth]!)
  const lines = nodeLines(rows, titles, widths, ascii)
  const children = childIndexes(rows)
  const rects: Rect[] = rows.map((row, i) => ({
    x: lefts[row.depth]!,
    y: 0,
    width: widths[i]!,
    height: lines[i]!.length + 2,
  }))
  const place = (i: number, y: number): number => {
    rects[i]!.y = y
    let below = y
    for (const child of children[i]!) below += place(child, below)
    return Math.max(rects[i]!.height, below - y)
  }
  let top = 0
  rows.forEach((row, i) => {
    if (row.depth === 0) top += place(i, top)
  })

  return assemble("wide", rows, rects, lines, ascii, (link) => {
    children.forEach((list, i) => {
      if (list.length === 0) return
      const parent = rects[i]!
      const port = parent.y + 1
      const start = parent.x + parent.width
      const trunk = start + 1
      link(start, port, LEFT | RIGHT)
      link(trunk, port, LEFT)
      for (const childIndex of list) {
        const child = rects[childIndex]!
        const row = child.y + 1
        if (row === port) link(trunk, port, RIGHT)
        else {
          link(trunk, port, DOWN)
          for (let y = port + 1; y < row; y++) link(trunk, y, UP | DOWN)
          link(trunk, row, UP | RIGHT)
        }
        for (let x = trunk + 1; x < child.x; x++) link(x, row, LEFT | RIGHT)
      }
    })
  })
}

/** One node per row group, indented by generation. */
function planVertical(
  rows: readonly TreeRow[],
  titles: readonly string[],
  available: number,
  ascii: boolean,
): GraphPlan | undefined {
  const deepest = rows.reduce((depth, row) => Math.max(depth, row.depth), 0)
  const indent = INDENTS.find((cells) => available - deepest * cells >= MIN_NODE)
  if (indent === undefined) return undefined

  const ambiguous = ambiguousModels(rows)
  const widths = rows.map((row, i) =>
    Math.min(MAX_NODE, available - row.depth * indent, naturalWidth(row, titles[i]!, ascii, ambiguous[i]!)),
  )
  const lines = nodeLines(rows, titles, widths, ascii)
  let top = 0
  const rects: Rect[] = rows.map((row, i) => {
    const rect = { x: row.depth * indent, y: top, width: widths[i]!, height: lines[i]!.length + 2 }
    top += rect.height
    return rect
  })

  return assemble("vertical", rows, rects, lines, ascii, (link) => {
    childIndexes(rows).forEach((list, i) => {
      const parent = rects[i]!
      const trunk = parent.x + indent - 2
      const start = parent.y + parent.height
      for (const childIndex of list) {
        const child = rects[childIndex]!
        const row = child.y + 1
        for (let y = start; y < row; y++) link(trunk, y, UP | DOWN)
        link(trunk, row, UP | RIGHT)
        for (let x = trunk + 1; x < child.x; x++) link(x, row, LEFT | RIGHT)
      }
    })
  })
}

/**
 * Plans boxed nodes for the host-given panel width. Returns undefined when there is nothing to
 * draw or boxes cannot fit; the panel then shows the summary or the compact tree list.
 */
export function planGraph(rows: readonly TreeRow[], width: number, ascii: boolean): GraphPlan | undefined {
  const { mode, rowWidth } = panelLayout(width)
  if (mode === "summary" || rows.length === 0) return undefined
  // One cell stays free for the host scrollbox's vertical scrollbar.
  const available = rowWidth - 1
  const titles = rows.map((row) => formatAgentLabel(row, rows, ascii))
  const wide = mode === "graph" ? planWide(rows, titles, available, ascii) : undefined
  const plan = wide ?? planVertical(rows, titles, available, ascii)
  return plan === undefined ? undefined : centerPlan(plan, available)
}

export type TreeItem = { readonly id: SessionId; readonly lines: readonly string[] }

/**
 * Text rows for a hierarchy too deep for boxes: each name followed by the same content as its node.
 * `width` is the host-given panel width, as for planGraph, so the information never depends on the
 * scrollbar cell that is reserved here.
 */
export function planTreeList(rows: readonly TreeRow[], width: number, ascii: boolean): TreeItem[] {
  const { mode, rowWidth } = panelLayout(width)
  if (mode === "summary") return []
  const available = rowWidth - 1
  const ambiguous = ambiguousModels(rows)
  const modelIDs = shownModelIDs(rows)
  return rows.map((row, i) => {
    const lead = treeLead(row, Math.floor(available / 2), ascii)
    const name = fitTitle(formatAgentLabel(row, rows, ascii), available - cellWidth(lead), ascii)
    const body = formatNodeBody(row.node, available - LIST_INDENT, ascii, ambiguous[i], modelIDs)
    return { id: row.id, lines: [`${lead}${name}`, ...body.map((line) => `${" ".repeat(LIST_INDENT)}${line.text}`)] }
  })
}
