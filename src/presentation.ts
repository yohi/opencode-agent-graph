import type { GraphNode, ModelRef, TreeRow } from "./types.ts"
import { graphIndent } from "./tree.ts"

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|[@-Z\\-_]|[ -/]+[0-~])/g
// C0, DEL, C1, Bidi controls (LRM/RLM, embeddings, isolates, ALM)
// eslint-disable-next-line no-control-regex
const CONTROLS =
  /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060\u2066-\u206f\ufeff\u{e0000}-\u{e007f}]/gu

export function sanitizeLabel(value: string): string {
  return value.replace(ANSI, "").replace(CONTROLS, "")
}

export function canHandlePanelKey(
  focused: boolean,
  targetFocused: boolean,
  ownPanel: boolean,
  interactive: boolean,
): boolean {
  return focused && targetFocused && ownPanel && interactive
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const WIDE =
  /[\u1100-\u115f\u231a\u231b\u2329\u232a\u23e9-\u23ec\u23f0\u23f3\u25fd\u25fe\u2614\u2615\u2648-\u2653\u267f\u2693\u26a1\u26aa\u26ab\u26bd\u26be\u26c4\u26c5\u26ce\u26d4\u26ea\u26f2\u26f3\u26f5\u26fa\u26fd\u2705\u270a\u270b\u2728\u274c\u274e\u2753-\u2755\u2757\u2795-\u2797\u27b0\u27bf\u2b1b\u2b1c\u2b50\u2b55\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f1e6}-\u{1f1ff}\u{1f300}-\u{1f64f}\u{1f680}-\u{1f6ff}\u{1f900}-\u{1f9ff}\u{1fa70}-\u{1faff}\u{20000}-\u{3fffd}]/u
const PICTO = /\p{Extended_Pictographic}/u
const ZERO = /^[\p{M}\p{Cf}\p{Cc}]+$/u

function graphemeWidth(g: string): number {
  if (ZERO.test(g)) return 0
  if (WIDE.test(g) || PICTO.test(g)) return 2
  // Ambiguous or unknown: ordinary printable counts as one cell.
  return 1
}

/** Conservative terminal cell width (no public host cell-width API is exported). */
export function cellWidth(text: string): number {
  let w = 0
  for (const { segment } of segmenter.segment(text)) w += graphemeWidth(segment)
  return w
}

function truncate(text: string, width: number, ascii: boolean): string {
  if (width <= 0) return ""
  if (cellWidth(text) <= width) return text
  const ell = ascii ? "..." : "\u2026"
  const ellW = ascii ? 3 : 1
  const budget = Math.max(0, width - ellW)
  let out = ""
  let used = 0
  for (const { segment } of segmenter.segment(text)) {
    const w = graphemeWidth(segment)
    if (used + w > budget) break
    out += segment
    used += w
  }
  if (width < ellW) return ell.slice(0, width)
  return out + ell
}

function label(value: string, ascii: boolean): string {
  const s = sanitizeLabel(value)
  if (!ascii) return s
  let out = ""
  for (const { segment } of segmenter.segment(s)) out += /^[\x20-\x7e]+$/.test(segment) ? segment : "?"
  return out
}

function prefix(row: TreeRow, ascii: boolean): string {
  if (row.depth === 0) return ""
  const vert = ascii ? "|   " : "\u2502  "
  const blank = ascii ? "    " : "   "
  let out = ""
  for (let i = 1; i < row.depth; i++) out += row.ancestorContinues[i] ? vert : blank
  const tee = ascii ? "+--" : "\u251c\u2500 "
  const elbow = ascii ? "`--" : "\u2514\u2500 "
  return out + (row.isLast ? elbow : tee) + (ascii ? " " : "")
}

/** Tree connector for a fallback row; ancestry too deep to draw becomes a depth number. */
export function treeLead(row: TreeRow, width: number, ascii: boolean): string {
  const full = prefix(row, ascii)
  if (cellWidth(full) <= width) return full
  const elbow = ascii ? "`-- " : "\u2514\u2500 "
  const tee = ascii ? "+-- " : "\u251c\u2500 "
  return `${ascii ? "..." : "\u2026"}${row.depth} ${row.isLast ? elbow : tee}`
}

function statusText(node: GraphNode): string {
  if (node.currentStatus === "idle" && node.lastOutcome !== undefined) return `idle (${node.lastOutcome})`
  return node.currentStatus
}

function compactPrimary(row: TreeRow, agent: string, status: string, width: number, ascii: boolean): string {
  const statusBudget = Math.min(cellWidth(status), Math.max(0, width - 3))
  const shownStatus = truncate(status, statusBudget, ascii)
  const marker =
    row.node.locationRelation === "different-directory"
      ? ascii ? "!" : "≠"
      : row.node.locationRelation === "unknown"
        ? "?"
        : "="
  const labelBudget = Math.max(0, width - cellWidth(shownStatus) - cellWidth(marker) - 2)
  const tree = prefix(row, ascii)
  const treeBudget = Math.min(cellWidth(tree), Math.max(0, labelBudget - 1))
  const shownTree = truncate(tree, treeBudget, ascii)
  const agentBudget = Math.max(0, labelBudget - cellWidth(shownTree))
  const shownAgent = truncate(agent, agentBudget, ascii)
  return `${shownTree}${shownAgent} ${marker} ${shownStatus}`
}

function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${s % 60}s`
  return `${Math.floor(m / 60)}h${m % 60}m`
}

/** The model that the provenance actually vouches for. */
export function evidencedModel(node: GraphNode): ModelRef | undefined {
  if (node.modelProvenance === "selected") return node.selectedModel
  return node.modelProvenance === "unknown" ? undefined : node.observedModel
}

function modelText(node: GraphNode, ascii: boolean): string {
  const ref = evidencedModel(node)
  const tag =
    node.modelProvenance === "current-observed"
      ? "current"
      : node.modelProvenance === "last-observed"
        ? "last"
        : node.modelProvenance
  // Provenance tag goes first so right-side truncation can never drop it.
  if (ref === undefined) return `[${tag}] model ?`
  return `[${tag}] ${label(ref.providerID, ascii)}/${label(ref.modelID, ascii)}`
}

/** Truncates an agent title while keeping its duplicate suffix, e.g. ` (2)`. */
export function fitTitle(title: string, width: number, ascii: boolean): string {
  if (cellWidth(title) <= width) return title
  const suffix = / \(\d+\)$/.exec(title)?.[0] ?? ""
  if (suffix === "" || width - suffix.length < 4) return truncate(title, width, ascii)
  return `${truncate(title.slice(0, -suffix.length), width - suffix.length, ascii)}${suffix}`
}

export type NodeLine = { readonly kind: "name" | "status" | "model" | "extra"; readonly text: string }

/** Truncates the middle, so both the family and the version of a model ID survive. */
function truncateMiddle(text: string, width: number, ascii: boolean): string {
  if (cellWidth(text) <= width) return text
  const ell = ascii ? "..." : "\u2026"
  const room = width - ell.length
  if (room < 2) return truncate(text, width, ascii)
  const parts = Array.from(segmenter.segment(text), (s) => s.segment)
  let head = ""
  while (parts.length > 0 && cellWidth(head + parts[0]) <= Math.ceil(room / 2)) head += parts.shift()
  let tail = ""
  while (parts.length > 0 && cellWidth(parts.at(-1)! + tail) <= room - cellWidth(head)) tail = parts.pop() + tail
  return `${head}${ell}${tail}`
}

const PROVENANCE_MARK = { selected: "sel", "current-observed": "cur", "last-observed": "last", unknown: "" } as const

/** Short node form: provenance marker and model ID. The details keep provider and full provenance. */
function nodeModel(node: GraphNode, ascii: boolean): { mark: string; id: string; provider: string } | undefined {
  const ref = evidencedModel(node)
  if (ref === undefined) return undefined
  return {
    mark: `${PROVENANCE_MARK[node.modelProvenance]}: `,
    id: label(ref.modelID, ascii) || "?",
    provider: label(ref.providerID, ascii) || "?",
  }
}

function statusSymbol(node: GraphNode, ascii: boolean): string {
  if (node.currentStatus === "running") return ascii ? "*" : "\u25cf"
  if (node.currentStatus === "idle") return ascii ? "o" : "\u25cb"
  return "?"
}

/**
 * Supplements below the model; the full evidence stays in the details region. The tool state is
 * always stated, so unknown is never read as a confirmed zero.
 */
function extraParts(node: GraphNode, width: number): string[] {
  const parts: string[] = []
  if (node.locationRelation === "different-directory") parts.push("cross-location")
  if (node.locationRelation === "unknown")
    parts.push(cellWidth("location unknown") <= width ? "location unknown" : "location ?")
  if (node.elapsedMs !== undefined) parts.push(elapsed(node.elapsedMs))
  parts.push(node.runningToolCount === undefined ? "tools: ?" : `tools: ${node.runningToolCount}`)
  return parts
}

/** Widest untruncated line of a node below its title. */
export function nodeBodyWidth(node: GraphNode, ascii: boolean, showProvider = false): number {
  const separator = ascii ? " | " : " \u00b7 "
  const model = nodeModel(node, ascii)
  return Math.max(
    cellWidth(`${statusSymbol(node, ascii)} ${statusText(node)}`),
    cellWidth(model === undefined ? "model ?" : `${model.mark}${model.id}`),
    showProvider && model !== undefined ? cellWidth(`via ${model.provider}`) : 0,
    cellWidth(extraParts(node, Number.POSITIVE_INFINITY).join(separator)),
  )
}

/**
 * The model ID, shortened in the middle. It wraps in full instead when another of `modelIDs`, the
 * ones shown beside it, would shorten to the same text.
 */
function modelIDLines(
  model: { mark: string; id: string },
  width: number,
  ascii: boolean,
  modelIDs: readonly string[],
): string[] {
  const room = width - cellWidth(model.mark)
  const short = truncateMiddle(model.id, room, ascii)
  const collides =
    short !== model.id &&
    modelIDs.some((modelID) => {
      const other = label(modelID, ascii) || "?"
      return other !== model.id && truncateMiddle(other, room, ascii) === short
    })
  return collides ? wrap(`${model.mark}${model.id}`, width) : [`${model.mark}${short}`]
}

/** Node lines below the title. Status is split, never truncated, when the outcome does not fit. */
export function formatNodeBody(
  node: GraphNode,
  width: number,
  ascii: boolean,
  showProvider = false,
  modelIDs: readonly string[] = [],
): NodeLine[] {
  const symbol = statusSymbol(node, ascii)
  const status = `${symbol} ${statusText(node)}`
  const statusLines =
    cellWidth(status) > width && node.currentStatus === "idle" && node.lastOutcome !== undefined
      ? [`${symbol} ${node.currentStatus}`, `(${node.lastOutcome})`]
      : [status]
  const separator = ascii ? " | " : " \u00b7 "
  const extra: string[] = []
  for (const part of extraParts(node, width)) {
    const last = extra.at(-1)
    if (last !== undefined && cellWidth(`${last}${separator}${part}`) <= width)
      extra[extra.length - 1] = `${last}${separator}${part}`
    else extra.push(part)
  }
  const model = nodeModel(node, ascii)
  const modelLines = model === undefined ? ["model ?"] : modelIDLines(model, width, ascii, modelIDs)
  // Wrapped, never truncated: providers that differ only near the end must stay distinct.
  if (showProvider && model !== undefined) modelLines.push(...wrap(`via ${model.provider}`, width))
  return [
    ...statusLines.map((text): NodeLine => ({ kind: "status", text })),
    ...modelLines.map((text): NodeLine => ({ kind: "model", text })),
    ...extra.map((text): NodeLine => ({ kind: "extra", text })),
  ]
}

/** The full model on one line when it fits, otherwise wrapped below its provenance. */
function modelDetails(node: GraphNode, width: number, ascii: boolean): string[] {
  const full = `Model: ${modelText(node, ascii)}`
  if (cellWidth(full) <= width || evidencedModel(node) === undefined) return [full]
  const split = full.indexOf("] ") + 1
  return [full.slice(0, split), ...wrap(full.slice(split + 1), width, "  ")]
}

/** Wraps by grapheme without dropping any; continuation lines are indented. */
function wrap(text: string, width: number, lead = ""): string[] {
  const lines: string[] = []
  let line = lead
  for (const { segment } of segmenter.segment(text)) {
    if (cellWidth(line + segment) > width && line.trim() !== "") {
      lines.push(line)
      line = "  "
    }
    line += segment
  }
  return [...lines, line]
}

export function formatDetails(node: GraphNode, width: number, ascii: boolean, parentAgent?: string): string[] {
  const agent = label(node.agent ?? "", ascii) || "agent"
  const separator = ascii ? " | " : " \u00b7 "
  const toolNames = node.tools
    .slice(0, 3)
    .map((tool) => {
      const name = label(tool.name, ascii)
      return name ? `${name} (${tool.state})` : ""
    })
    .filter(Boolean)
  const tools = node.runningToolCount === undefined ? "tools: ?" : `tools: ${node.runningToolCount} running`
  const lines = [
    `Agent: ${agent}${separator}${statusText(node)}`,
    // An idle status already carries its outcome.
    ...(node.lastOutcome !== undefined && node.currentStatus !== "idle" ? [`Last outcome: ${node.lastOutcome}`] : []),
    ...modelDetails(node, Math.floor(width), ascii),
    `Parent: ${node.parentID === undefined ? "root" : label(parentAgent ?? "", ascii) || "parent"}`,
    `Location: ${locationText(node.locationRelation)}`,
    `Elapsed: ${node.elapsedMs === undefined ? "unknown" : elapsed(node.elapsedMs)}`,
    `${tools}${toolNames.length === 0 ? "" : ` | ${toolNames.join(",")}`}`,
  ]
  return lines.map((line) => truncate(line, Math.max(0, Math.floor(width)), ascii))
}

function locationText(relation: GraphNode["locationRelation"]): string {
  if (relation === "same-directory") return "same directory"
  if (relation === "different-directory") return "different directory (cross-location)"
  return "unknown"
}

function graphLocationText(relation: GraphNode["locationRelation"]): string {
  if (relation === "same-directory") return "same directory"
  if (relation === "different-directory") return "cross-location"
  return "unknown"
}

export function formatAgentLabel(target: TreeRow, rows: readonly TreeRow[], ascii: boolean): string {
  const peers = rows.filter((row) => row.depth === target.depth)
  const names = peers.map((row) => label(row.node.agent ?? "", ascii) || "agent")
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  const reserved = new Set(names)
  const used = new Set<string>()
  const nextSuffix = new Map<string, number>()
  const displayNames = peers.map((row, index) => {
    const name = names[index]!
    if (counts.get(name) === 1) {
      used.add(name)
      return name
    }
    let suffix = nextSuffix.get(name) ?? 1
    let candidate = `${name} (${suffix})`
    while (reserved.has(candidate) || used.has(candidate)) {
      suffix++
      candidate = `${name} (${suffix})`
    }
    nextSuffix.set(name, suffix + 1)
    used.add(candidate)
    return candidate
  })
  const index = peers.findIndex((row) => row.id === target.id)
  return index < 0 ? label(target.node.agent ?? "", ascii) || "agent" : displayNames[index]!
}

export function formatParentLabel(parent: TreeRow, rows: readonly TreeRow[], ascii: boolean): string {
  return formatAgentLabel(parent, rows, ascii)
}

export function formatRow(
  row: TreeRow,
  width: number,
  ascii: boolean,
  agentName?: string,
): { primary: string; detail?: string; status: string } {
  const node = row.node
  const agent = label(agentName ?? node.agent ?? "", ascii) || "agent"
  const head = prefix(row, ascii) + agent
  const status = statusText(node)
  if (width < 24) return { primary: truncate(head, width, ascii), status }
  const relation =
    node.locationRelation === "different-directory"
      ? "cross-location"
      : node.locationRelation === "unknown"
        ? "location unknown"
        : ""
  const primary =
    width < 40
      ? compactPrimary(row, agent, status, width, ascii)
      : truncate(`${prefix(row, ascii)}${relation ? `${relation} ` : ""}${agent} ${status}`, width, ascii)
  if (width < 40) return { primary, status }
  const toolStatus = node.runningToolCount === undefined ? "tools: ?" : `tools: ${node.runningToolCount} running`
  const tools = node.tools.slice(0, 3).map((t) => label(t.name, ascii))
  const toolNames = tools.join(",")
  const context = [modelText(node, ascii)]
  if (node.elapsedMs !== undefined) context.push(elapsed(node.elapsedMs))

  const availableAfterStatus = Math.max(0, width - cellWidth(toolStatus) - 1)
  const nameBudget = toolNames ? Math.floor(availableAfterStatus / 3) : 0
  const shownNames = nameBudget > 0 ? truncate(toolNames, nameBudget, ascii) : ""
  const toolSection = `${toolStatus}${shownNames ? ` ${shownNames}` : ""}`
  const separator = ascii ? " | " : " \u00b7 "
  const contextBudget = Math.max(0, width - cellWidth(toolSection) - cellWidth(separator))
  const shownContext = truncate(context.join(separator), contextBudget, ascii)
  const detail = shownContext ? `${toolSection}${separator}${shownContext}` : toolSection
  return { primary, detail: truncate(detail, width, ascii), status }
}

export function formatGraphRow(
  row: TreeRow,
  width: number,
  maxDepth: number,
  ascii: boolean,
  parent?: TreeRow,
  parentAgent?: string,
  agentName?: string,
): { primary: string; detail?: string; status: string } | undefined {
  const panelWidth = Math.max(0, Math.floor(width))
  if (row.depth > 0 && (parent === undefined || parent.id !== row.node.parentID)) return undefined
  const offset = graphIndent(row.depth, panelWidth, maxDepth)
  const connector =
      row.depth === 0
      ? ascii ? "* " : "\u25cf "
      : `${row.isLast ? (ascii ? "`-- " : "\u2514\u2500 ") : (ascii ? "+-- " : "\u251c\u2500 ")}${
          label(parentAgent ?? parent?.node.agent ?? "", ascii) || "agent"
        } ${ascii ? "->" : "\u2192"} `
  const connectorWidth = cellWidth(connector)
  const contentWidth = Math.max(0, panelWidth - offset - connectorWidth)
  if (contentWidth < 24) return undefined
  const flat = { ...row, depth: 0, ancestorContinues: [] }
  const normalizedAgentName = label(agentName ?? row.node.agent ?? "", ascii) || "agent"
  const content = formatRow(flat, contentWidth, ascii, normalizedAgentName)
  if (agentName !== undefined && !content.primary.includes(normalizedAgentName)) return undefined
  const model = modelText(row.node, ascii)
  const detail = `Location: ${graphLocationText(row.node.locationRelation)}${
    ascii ? " | Model: " : " \u00b7 Model: "
  }${model}`
  return {
    primary: `${" ".repeat(offset)}${connector}${content.primary}`,
    detail: truncate(detail, panelWidth, ascii),
    status: content.status,
  }
}
