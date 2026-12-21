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

/**
 * Start of the current run, or undefined when it cannot be confirmed.
 * A running session whose idle time is at/after its busy time still carries the
 * previous run's busyAt, so that value is not treated as the current start.
 */
function currentStart(record: SessionRecord, status: Status, now: number): number | undefined {
  if (status !== "running") return undefined
  const { busyAt, idleAt } = record
  if (busyAt === undefined || busyAt > now) return undefined
  if (idleAt !== undefined && idleAt >= busyAt) return undefined
  return busyAt
}

function elapsed(record: SessionRecord, status: Status, now: number): number | undefined {
  if (status === "running") {
    const start = currentStart(record, status, now)
    return start === undefined ? undefined : now - start
  }
  if (status === "idle") {
    const { busyAt, idleAt } = record
    if (busyAt === undefined || idleAt === undefined) return undefined
    if (busyAt > idleAt || idleAt > now) return undefined
    return idleAt - busyAt
  }
  return undefined
}

function model(
  record: SessionRecord,
  start: number | undefined,
  messages: SessionMessages | undefined,
): Pick<GraphNode, "observedModel" | "modelProvenance" | "tools"> {
  const fallback: Provenance = record.selectedModel ? "selected" : "unknown"
  if (!messages || !messages.boundaryKnown) return { modelProvenance: fallback, tools: [] }
  const latest = messages.assistants.at(-1)
  if (!latest) return { modelProvenance: fallback, tools: [] }
  const isCurrent = start !== undefined && latest.createdAt !== undefined && latest.createdAt >= start
  if (!isCurrent) return { observedModel: { ...latest.model }, modelProvenance: "last-observed", tools: [] }
  const tools: ToolObservation[] = []
  for (const assistant of messages.assistants) {
    if (assistant.createdAt === undefined || assistant.createdAt < start) continue
    for (const t of assistant.tools) tools.push({ ...t })
  }
  return { observedModel: { ...latest.model }, modelProvenance: "current-observed", tools }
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
): GraphSnapshot {
  const ids = new Set(membership.records.map((r) => r.id))
  const rootLocation = membership.scope?.rootLocationKey
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  for (const record of membership.records) {
    const status: Status = freshness === "fresh" ? (activity.get(record.id) ?? "unknown") : "unknown"
    const start = currentStart(record, status, now)
    const node: GraphNode = {
      id: record.id,
      ...model(record, start, observations.get(record.id)),
      currentStatus: status,
      crossLocation: rootLocation !== undefined && record.locationKey !== rootLocation,
    }
    if (record.parentID !== undefined) node.parentID = record.parentID
    if (record.agent !== undefined) node.agent = record.agent
    if (record.selectedModel !== undefined) node.selectedModel = { ...record.selectedModel }
    if (record.lastOutcome !== undefined) node.lastOutcome = record.lastOutcome
    if (record.createdAt !== undefined) node.createdAt = record.createdAt
    if (record.busyAt !== undefined) node.busyAt = record.busyAt
    if (record.idleAt !== undefined) node.idleAt = record.idleAt
    const ms = elapsed(record, status, now)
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
