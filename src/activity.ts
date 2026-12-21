import type {
  Freshness,
  GraphEdge,
  GraphNode,
  GraphSnapshot,
  Membership,
  SessionId,
  SessionMessages,
  SessionRecord,
  Status,
  ToolObservation,
} from "./types.ts"

type Provenance = GraphNode["modelProvenance"]

/** Start of the current run, only from a witnessed execution.started event. */
function currentStart(status: Status, now: number, evidence: number | undefined): number | undefined {
  if (status !== "running") return undefined
  if (evidence === undefined || evidence > now) return undefined
  return evidence
}

function elapsed(start: number | undefined, status: Status, now: number): number | undefined {
  if (status !== "running" || start === undefined || start > now) return undefined
  return now - start
}

function model(
  record: SessionRecord,
  start: number | undefined,
  messages: SessionMessages | undefined,
): Pick<GraphNode, "observedModel" | "modelProvenance" | "tools" | "runningToolCount"> {
  const fallback: Provenance = record.selectedModel ? "selected" : "unknown"
  if (!messages || !messages.boundaryKnown) return { modelProvenance: fallback, tools: [] }
  const latest = messages.assistants.at(-1)
  if (!latest) return { modelProvenance: fallback, tools: [] }
  const isCurrent = start !== undefined && latest.createdAt !== undefined && latest.createdAt >= start
  if (!isCurrent) return { observedModel: { ...latest.model }, modelProvenance: "last-observed", tools: [] }
  const running = latest.tools.filter((tool) => tool.state === "running" || tool.state === "streaming")
  const runningToolCount = running.length
  const tools = running.slice(0, 3).map((tool) => ({ ...tool }))
  return { observedModel: { ...latest.model }, modelProvenance: "current-observed", tools, runningToolCount }
}

/**
 * Pure projection of membership + activity into a GraphSnapshot.
 * Only scoped records become nodes; activity for other IDs is ignored. Status is
 * unknown unless the activity snapshot is fresh and has an entry for the node.
 */
export function projectGraph(
  membership: Membership,
  activity: ReadonlyMap<SessionId, Status>,
  freshness: Freshness,
  observations: ReadonlyMap<SessionId, SessionMessages>,
  now: number,
  observedAt?: number,
  currentStarts: ReadonlyMap<SessionId, number> = new Map(),
): GraphSnapshot {
  const ids = new Set(membership.records.map((r) => r.id))
  const rootLocation = membership.scope?.rootLocationKey
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  for (const record of membership.records) {
    const status: Status = freshness === "fresh" ? (activity.get(record.id) ?? "unknown") : "unknown"
    const start = currentStart(status, now, currentStarts.get(record.id))
    const node: GraphNode = {
      id: record.id,
      ...model(record, start, observations.get(record.id)),
      currentStatus: status,
      locationRelation:
        rootLocation === undefined || record.locationKey === undefined
          ? "unknown"
          : record.locationKey === rootLocation
            ? "same-directory"
            : "different-directory",
    }
    if (record.parentID !== undefined) node.parentID = record.parentID
    if (record.agent !== undefined) node.agent = record.agent
    if (record.selectedModel !== undefined) node.selectedModel = { ...record.selectedModel }
    if (record.lastOutcome !== undefined) node.lastOutcome = record.lastOutcome
    if (record.createdAt !== undefined) node.createdAt = record.createdAt
    if (record.busyAt !== undefined) node.busyAt = record.busyAt
    if (record.idleAt !== undefined) node.idleAt = record.idleAt
    const ms = elapsed(start, status, now)
    if (ms !== undefined) node.elapsedMs = ms
    nodes.push(node)
    if (record.parentID !== undefined && ids.has(record.parentID)) {
      edges.push({ kind: "session-parent", from: record.parentID, to: record.id })
    }
  }
  const snapshot: GraphSnapshot = {
    nodes,
    edges,
    completeness: membership.completeness,
    activityFreshness: freshness,
  }
  if (membership.scope) snapshot.scope = { ...membership.scope }
  if (observedAt !== undefined) snapshot.observedAt = observedAt
  if (membership.reason !== undefined) snapshot.reason = membership.reason
  return snapshot
}
