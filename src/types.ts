export const SUPPORTED_HOST = "2.5.1" as const

export function supportsHost(version: unknown): boolean {
  return version === SUPPORTED_HOST
}

export const LIMITS = {
  nodes: 250,
  depth: 16,
  page: 50,
  requests: 300,
  membershipDeadlineMs: 20000,
  requestDeadlineMs: 5000,
  membershipIntervalMs: 30000,
  activeIntervalMs: 5000,
  activeTtlMs: 15000,
  debounceMs: 250,
} as const

export type SessionId = string
export type Status = "running" | "idle" | "unknown"
export type Outcome = "succeeded" | "failed" | "interrupted"
export type Completeness = "loading" | "complete" | "partial" | "unavailable"
export type Freshness = "fresh" | "stale" | "unknown"
export type Reason =
  | "READ_FAILED"
  | "TIMEOUT"
  | "SCOPE_UNAVAILABLE"
  | "LIMIT"
  | "CURSOR_LOOP"
  | "INCONSISTENT"
  | "UNSUPPORTED_HOST"
export type ModelRef = { providerID: string; modelID: string }
export type LocationRelation = "same-directory" | "different-directory" | "unknown"
export type Scope = {
  generation: number
  rootID: SessionId
  projectID: string
  rootLocationKey?: string
}
export type SessionRecord = {
  id: SessionId
  parentID?: SessionId
  projectID: string
  locationKey?: string
  agent?: string
  selectedModel?: ModelRef
  createdAt?: number
  busyAt?: number
  idleAt?: number
  lastOutcome?: Outcome
  revertMessageID?: string
}
export type Membership = {
  scope?: Scope
  records: readonly SessionRecord[]
  completeness: Completeness
  reason?: Reason
}
export type ToolObservation = {
  id: string
  name: string
  state: "streaming" | "running" | "completed" | "error"
  createdAt?: number
  completedAt?: number
}
export type AssistantObservation = {
  messageID: string
  model: ModelRef
  agent?: string
  createdAt?: number
  completedAt?: number
  tools: readonly ToolObservation[]
}
export type SessionMessages = {
  assistants: readonly AssistantObservation[]
  boundaryKnown: boolean
}
export type GraphNode = {
  id: SessionId
  parentID?: SessionId
  agent?: string
  selectedModel?: ModelRef
  observedModel?: ModelRef
  modelProvenance: "current-observed" | "last-observed" | "selected" | "unknown"
  currentStatus: Status
  lastOutcome?: Outcome
  createdAt?: number
  busyAt?: number
  idleAt?: number
  elapsedMs?: number
  tools: readonly ToolObservation[]
  locationRelation: LocationRelation
  runningToolCount?: number
}
export type GraphEdge = { kind: "session-parent"; from: SessionId; to: SessionId }
export type GraphSnapshot = {
  scope?: Scope
  nodes: readonly GraphNode[]
  edges: readonly GraphEdge[]
  completeness: Completeness
  activityFreshness: Freshness
  observedAt?: number
  reason?: Reason
}
export type TreeRow = {
  id: SessionId
  depth: number
  isLast: boolean
  ancestorContinues: readonly boolean[]
  node: GraphNode
}
export type ReadEvent =
  | { kind: "connected" }
  | { kind: "revert"; sessionID: SessionId; state: "staged" | "cleared" | "committed"; boundaryID?: string }
  | {
      kind: "structure"
      sessionID: SessionId
      parentID?: SessionId
      action: "created" | "deleted" | "changed" | "attributes"
    }
  | {
      kind: "execution"
      sessionID: SessionId
      state: "started" | "succeeded" | "failed" | "interrupted" | "shutdown"
      at?: number
    }
  | { kind: "observation"; sessionID: SessionId }
export type ReadPort = {
  get(id: SessionId, signal: AbortSignal): Promise<SessionRecord>
  children(
    parent: SessionId,
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<{ records: readonly SessionRecord[]; next?: string }>
  active(signal: AbortSignal): Promise<ReadonlySet<SessionId>>
  messages(id: SessionId): SessionMessages
  syncMessages(id: SessionId): Promise<void>
  subscribe(listener: (event: ReadEvent) => void): () => void
}
export type Clock = {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
