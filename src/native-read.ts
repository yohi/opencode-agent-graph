import type { Plugin } from "@opencode/plugin/tui"
import { ReadError, markPartialPage } from "./scope.ts"
import { LIMITS } from "./types.ts"
import type {
  AssistantObservation,
  ModelRef,
  Outcome,
  ReadEvent,
  ReadPort,
  SessionId,
  SessionMessages,
  SessionRecord,
  ToolObservation,
} from "./types.ts"

type Context = Plugin.Context

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const OUTCOMES: readonly unknown[] = ["succeeded", "failed", "interrupted"] satisfies Outcome[]

/** Sentinel: the field is present but malformed, so the whole record is rejected. */
const BAD = Symbol("bad")

function optional<T>(v: unknown, check: (v: unknown) => T | typeof BAD): T | undefined | typeof BAD {
  return v === undefined ? undefined : check(v)
}

/**
 * Opaque internal comparison key for a public LocationRef.directory. No path is retained.
 */
function locationKey(location: unknown): string | undefined | typeof BAD {
  if (location === undefined) return undefined
  if (!isObj(location) || !isId(location.directory)) return BAD
  const source = location.directory
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x050c5d1f) ^ (b >>> 13)
  }
  return `loc-${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`
}

/**
 * Strictly projects a public SessionInfo into the contract SessionRecord.
 * No coercion: any malformed required or present optional field rejects the value.
 * title/permissions/metadata/subpath/location path/fork are never copied.
 */
export function projectSession(value: unknown): SessionRecord | undefined {
  if (!isObj(value)) return undefined
  const { id, projectID, time } = value
  if (!isId(id) || !isId(projectID) || !isObj(time) || !isTime(time.created)) return undefined
  const key = locationKey(value.location)
  if (key === BAD) return undefined

  const parentID = optional(value.parentID, (v) => (isId(v) ? v : BAD))
  const agent = optional(value.agent, (v) => (isId(v) ? v : BAD))
  const selectedModel = optional<ModelRef>(value.model, (v) =>
    isObj(v) && isId(v.id) && isId(v.providerID) ? { providerID: v.providerID, modelID: v.id } : BAD,
  )
  const busyAt = optional(time.busy, (v) => (isTime(v) ? v : BAD))
  const idleAt = optional(time.idle, (v) => (isTime(v) ? v : BAD))
  const lastOutcome = optional(value.outcome, (v) => (OUTCOMES.includes(v) ? (v as Outcome) : BAD))
  const revertMessageID = optional(value.revert, (v) => (isObj(v) && isId(v.messageID) ? v.messageID : BAD))
  if ([parentID, agent, selectedModel, busyAt, idleAt, lastOutcome, revertMessageID].includes(BAD)) {
    return undefined
  }

  const record: SessionRecord = { id, projectID, createdAt: time.created }
  if (key !== undefined) record.locationKey = key
  if (parentID !== undefined && parentID !== BAD) record.parentID = parentID
  if (agent !== undefined && agent !== BAD) record.agent = agent
  if (selectedModel !== undefined && selectedModel !== BAD) record.selectedModel = selectedModel
  if (busyAt !== undefined && busyAt !== BAD) record.busyAt = busyAt
  if (idleAt !== undefined && idleAt !== BAD) record.idleAt = idleAt
  if (lastOutcome !== undefined && lastOutcome !== BAD) record.lastOutcome = lastOutcome
  if (revertMessageID !== undefined && revertMessageID !== BAD) record.revertMessageID = revertMessageID
  return record
}

/**
 * Projects a public SessionsResponse page. A malformed envelope/cursor rejects the page;
 * a malformed item is skipped (only that node/edge is excluded) and the page is marked
 * partial so membership reports INCONSISTENT while keeping valid siblings and paging.
 */
function projectPage(value: unknown): { records: readonly SessionRecord[]; next?: string } {
  if (!isObj(value) || !Array.isArray(value.data) || !isObj(value.cursor)) throw new ReadError("INCONSISTENT")
  const next = value.cursor.next
  if (next !== undefined && next !== null && !isId(next)) throw new ReadError("INCONSISTENT")
  const records: SessionRecord[] = []
  let skipped = false
  for (const item of value.data) {
    const record = projectSession(item)
    if (record) records.push(record)
    else skipped = true
  }
  const page = isId(next) ? { records, next } : { records }
  return skipped ? markPartialPage(page) : page
}

/**
 * Scope reader over the public client: only `client.session.get` and
 * `client.session.list` are used, each with the caller's abort signal.
 */
export function createScopePort(context: Context): Pick<ReadPort, "get" | "children"> {
  return {
    async get(id: SessionId, signal: AbortSignal): Promise<SessionRecord> {
      const raw: unknown = await context.client.session.get({ sessionID: id }, { signal })
      const record = projectSession(raw)
      if (!record) throw new ReadError("INCONSISTENT")
      return record
    },
    async children(parent: SessionId, cursor: string | undefined, signal: AbortSignal) {
      const input =
        cursor === undefined
          ? { parentID: parent, limit: LIMITS.page }
          : { parentID: parent, limit: LIMITS.page, cursor }
      const raw: unknown = await context.client.session.list(input, { signal })
      return projectPage(raw)
    },
  }
}

const TOOL_STATES: readonly unknown[] = ["streaming", "running", "completed", "error"] satisfies ToolObservation["state"][]
/** Bound for the adapter's revert-boundary memo (IDs only); oldest entries are dropped first. */
const BOUNDARY_MEMO_LIMIT = LIMITS.nodes * 4

function projectTool(part: Obj): ToolObservation | typeof BAD {
  const { id, name, state, time } = part
  if (!isId(id) || !isId(name) || !isObj(state) || !TOOL_STATES.includes(state.status)) return BAD
  if (!isObj(time) || !isTime(time.created)) return BAD
  const completedAt = optional(time.completed, (v) => (isTime(v) ? v : BAD))
  if (completedAt === BAD) return BAD
  const tool: ToolObservation = { id, name, state: state.status as ToolObservation["state"], createdAt: time.created }
  if (completedAt !== undefined) tool.completedAt = completedAt
  return tool
}

/**
 * Projects a public assistant message: only id, model, agent, times and tool
 * name/id/state/time. Text, reasoning, tool input/output/metadata are never read.
 */
function projectAssistant(item: Obj): AssistantObservation | typeof BAD {
  const { id, model, time, content } = item
  if (!isId(id) || !isObj(model) || !isId(model.id) || !isId(model.providerID)) return BAD
  if (!isObj(time) || !isTime(time.created) || !Array.isArray(content)) return BAD
  const completedAt = optional(time.completed, (v) => (isTime(v) ? v : BAD))
  const agent = optional(item.agent, (v) => (isId(v) ? v : BAD))
  if (completedAt === BAD || agent === BAD) return BAD
  const tools: ToolObservation[] = []
  for (const part of content) {
    if (!isObj(part) || typeof part.type !== "string") return BAD
    if (part.type !== "tool") continue
    const tool = projectTool(part)
    if (tool === BAD) return BAD
    tools.push(tool)
  }
  const assistant: AssistantObservation = {
    messageID: id,
    model: { providerID: model.providerID, modelID: model.id },
    createdAt: time.created,
    tools,
  }
  if (agent !== undefined) assistant.agent = agent
  if (completedAt !== undefined) assistant.completedAt = completedAt
  return assistant
}

const UNKNOWN_MESSAGES: SessionMessages = { assistants: [], boundaryKnown: false }

type CommittedBoundary = {
  messageID: string
  first: boolean
  previousID?: string
}

type OrderedTranscript = {
  ids: readonly string[]
  beginningKnown: boolean
}

const TRANSCRIPT_BOUNDARY_WINDOW = LIMITS.nodes

function transcriptIDs(items: unknown): OrderedTranscript | undefined {
  if (!Array.isArray(items)) return undefined
  const ids: string[] = []
  for (const item of items) {
    if (!isObj(item) || !isId(item.id)) return undefined
    ids.push(item.id)
  }
  return {
    ids: ids.slice(-TRANSCRIPT_BOUNDARY_WINDOW),
    beginningKnown: ids.length <= TRANSCRIPT_BOUNDARY_WINDOW,
  }
}

function committedBoundary(transcript: OrderedTranscript | undefined, messageID: string): CommittedBoundary | undefined {
  if (!transcript) return undefined
  const index = transcript.ids.indexOf(messageID)
  if (index < 0) return undefined
  if (index === 0 && !transcript.beginningKnown) return undefined
  return index === 0
    ? { messageID, first: true }
    : { messageID, first: false, previousID: transcript.ids[index - 1] }
}

function matchesCommittedBoundary(items: unknown, boundary: CommittedBoundary): boolean {
  const transcript = transcriptIDs(items)
  if (!transcript) return false
  if (transcript.ids.includes(boundary.messageID)) return false
  return boundary.first ? transcript.ids.length === 0 : transcript.ids.at(-1) === boundary.previousID
}

function matchesCommittedAppend(
  transcript: OrderedTranscript,
  baseline: OrderedTranscript | undefined,
  boundary: CommittedBoundary,
): boolean {
  if (!baseline?.beginningKnown || !transcript.beginningKnown || boundary.first) return false
  const boundaryIndex = baseline.ids.indexOf(boundary.messageID)
  if (boundaryIndex <= 0) return false
  const prefix = baseline.ids.slice(0, boundaryIndex)
  if (transcript.ids.length <= prefix.length || !prefix.every((id, index) => transcript.ids[index] === id)) return false
  return baseline.ids.slice(boundaryIndex).every((id) => !transcript.ids.includes(id))
}

function matchesTranscriptCheckpoint(previous: OrderedTranscript, next: OrderedTranscript): boolean {
  if (
    previous.beginningKnown === next.beginningKnown &&
    previous.ids.length === next.ids.length &&
    previous.ids.every((id, index) => next.ids[index] === id)
  ) {
    return true
  }
  if (previous.beginningKnown && next.beginningKnown) {
    return next.ids.length > previous.ids.length && previous.ids.every((id, index) => next.ids[index] === id)
  }
  if (next.beginningKnown) return false
  for (let overlap = Math.min(previous.ids.length, next.ids.length) - 1; overlap > 0; overlap--) {
    const previousSuffix = previous.ids.slice(-overlap)
    if (previousSuffix.every((id, index) => next.ids[index] === id)) return true
  }
  return false
}

/**
 * Projects the message cache before the revert boundary. `revert` is null when the
 * session is known to have no revert, a message ID when it has one.
 */
function projectMessages(items: unknown, revert: string | null): SessionMessages {
  if (!Array.isArray(items)) return UNKNOWN_MESSAGES
  let end = items.length
  if (revert !== null) {
    end = items.findIndex((item) => isObj(item) && item.id === revert)
    if (end < 0) return UNKNOWN_MESSAGES
  }
  const assistants: AssistantObservation[] = []
  for (const item of items.slice(0, end)) {
    if (!isObj(item) || !isId(item.id)) return UNKNOWN_MESSAGES
    if (item.type !== "assistant") continue
    const assistant = projectAssistant(item)
    if (assistant === BAD) return UNKNOWN_MESSAGES
    assistants.push(assistant)
  }
  return { assistants, boundaryKnown: true }
}

/** Membership-affecting changes (scope/location/listing): the node becomes uncertain. */
const STRUCTURE_CHANGED = new Set(["session.moved", "session.archived", "session.unarchived"])
const REVERT_EVENTS = new Set(["session.revert.staged", "session.revert.cleared", "session.revert.committed"])
/** Selected model/agent changes re-read the record without changing membership certainty. */
const ATTRIBUTES_CHANGED = new Set(["session.agent.selected", "session.model.selected"])
const OBSERVATION = new Set([
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
  "session.tool.input.started",
  "session.tool.input.ended",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
])
const TERMINAL: Record<string, "succeeded" | "failed"> = {
  "session.execution.succeeded": "succeeded",
  "session.execution.failed": "failed",
}
const INTERRUPT_REASONS: readonly unknown[] = ["user", "shutdown", "superseded", "inactivity"]

/**
 * Strictly maps a public event envelope to a ReadEvent. Only type, data.sessionID,
 * data.parentID, data.reason and the envelope time are read. Unknown types and
 * malformed envelopes yield undefined (ignored).
 */
function projectEvent(details: unknown): ReadEvent | undefined {
  if (!isObj(details) || typeof details.type !== "string" || !isObj(details.data)) return undefined
  const { type, data } = details
  if (type === "server.connected") return { kind: "connected" }
  if (!type.startsWith("session.") || !isId(data.sessionID)) return undefined
  const sessionID = data.sessionID
  if (type === "session.created") {
    const parentID = optional(data.parentID, (v) => (isId(v) ? v : BAD))
    if (parentID === BAD) return undefined
    return parentID === undefined
      ? { kind: "structure", sessionID, action: "created" }
      : { kind: "structure", sessionID, parentID, action: "created" }
  }
  if (type === "session.deleted") return { kind: "structure", sessionID, action: "deleted" }
  if (STRUCTURE_CHANGED.has(type)) return { kind: "structure", sessionID, action: "changed" }
  if (REVERT_EVENTS.has(type)) {
    const state = type.slice("session.revert.".length) as "staged" | "cleared" | "committed"
    const boundary =
      state === "committed"
        ? isId(data.to)
          ? data.to
          : undefined
        : isObj(data.revert) && isId(data.revert.messageID)
          ? data.revert.messageID
          : undefined
    return boundary === undefined ? { kind: "revert", sessionID, state } : { kind: "revert", sessionID, state, boundaryID: boundary }
  }
  if (ATTRIBUTES_CHANGED.has(type)) return { kind: "structure", sessionID, action: "attributes" }
  if (OBSERVATION.has(type)) return { kind: "observation", sessionID }
  let state: "started" | "succeeded" | "failed" | "interrupted" | "shutdown"
  if (type === "session.execution.started") state = "started"
  else if (TERMINAL[type]) state = TERMINAL[type]
  else if (type === "session.execution.interrupted") {
    if (!INTERRUPT_REASONS.includes(data.reason)) return undefined
    state = data.reason === "shutdown" ? "shutdown" : "interrupted"
  } else return undefined
  const at = optional(details.created, (v) => (isTime(v) ? v : BAD))
  if (at === BAD) return undefined
  return at === undefined ? { kind: "execution", sessionID, state } : { kind: "execution", sessionID, state, at }
}

/**
 * Full read adapter over the public TUI context. Uses only client.session.get/list/active,
 * data.session.message.list/sync and data.listen. Optional Job cache is not read.
 * No write, prompt or navigation API is touched; no raw payload is retained.
 */
export function createReadPort(context: Context): ReadPort {
  const scope = createScopePort(context)
  /** Revert boundary per session learned from projected records: null = no revert. */
  const boundaries = new Map<SessionId, string | null>()
  const boundaryRevision = new Map<SessionId, { revision: number; committedEvidenceLost: boolean }>()
  const syncRevision = new Map<SessionId, number>()
  /** Last ordered public transcript observed before a commit invalidates the cache. */
  const observedTranscripts = new Map<SessionId, OrderedTranscript>()
  const committedBoundaries = new Map<
    SessionId,
    { boundary: CommittedBoundary | undefined; baseline?: OrderedTranscript; revision: number; checkpoint?: OrderedTranscript }
  >()
  let eventRevision = 0
  const revision = (id: SessionId) => boundaryRevision.get(id)?.revision ?? 0
  const rememberTranscript = (id: SessionId, transcript: OrderedTranscript) => {
    observedTranscripts.delete(id)
    observedTranscripts.set(id, transcript)
    if (observedTranscripts.size > BOUNDARY_MEMO_LIMIT) {
      const oldest = observedTranscripts.keys().next().value
      if (oldest !== undefined) observedTranscripts.delete(oldest)
    }
  }
  const remember = (record: SessionRecord, expectedRevision: number) => {
    if (revision(record.id) !== expectedRevision) return
    boundaries.delete(record.id)
    boundaries.set(record.id, record.revertMessageID ?? null)
    if (boundaries.size > BOUNDARY_MEMO_LIMIT) {
      const oldest = boundaries.keys().next().value
      if (oldest !== undefined) boundaries.delete(oldest)
    }
  }
  return {
    async get(id, signal) {
      const expectedRevision = revision(id)
      const record = await scope.get(id, signal)
      remember(record, expectedRevision)
      return record
    },
    async children(parent, cursor, signal) {
      const expectedRevision = eventRevision
      const page = await scope.children(parent, cursor, signal)
      if (eventRevision === expectedRevision) for (const record of page.records) remember(record, revision(record.id))
      return page
    },
    async active(signal) {
      const raw: unknown = await context.client.session.active({ signal })
      if (!isObj(raw)) throw new ReadError("INCONSISTENT")
      const ids = new Set<SessionId>()
      for (const [id, value] of Object.entries(raw)) {
        if (!isId(id) || !isObj(value) || value.type !== "running") throw new ReadError("INCONSISTENT")
        ids.add(id)
      }
      return ids
    },
    messages(id) {
      const revert = boundaries.get(id)
      if (revert === undefined || boundaryRevision.get(id)?.committedEvidenceLost) return UNKNOWN_MESSAGES
      if (revision(id) > 0 && syncRevision.get(id) !== revision(id)) return UNKNOWN_MESSAGES
      try {
        const items: unknown = context.data.session.message.list(id)
        if (!committedBoundaries.has(id)) {
          const ids = transcriptIDs(items)
          if (ids) rememberTranscript(id, ids)
        }
        if (committedBoundaries.has(id)) {
          const committed = committedBoundaries.get(id)
          if (
            revert !== null ||
            committed === undefined ||
            committed.revision !== revision(id) ||
            committed.boundary === undefined
          ) {
            return UNKNOWN_MESSAGES
          }
          const transcript = transcriptIDs(items)
          if (!transcript) return UNKNOWN_MESSAGES
          if (committed.checkpoint === undefined) {
            if (
              !matchesCommittedBoundary(items, committed.boundary) &&
              !matchesCommittedAppend(transcript, committed.baseline, committed.boundary)
            ) {
              return UNKNOWN_MESSAGES
            }
            committed.checkpoint = transcript
            rememberTranscript(id, transcript)
          } else {
            if (transcript.ids.includes(committed.boundary.messageID)) return UNKNOWN_MESSAGES
            if (!matchesTranscriptCheckpoint(committed.checkpoint, transcript)) return UNKNOWN_MESSAGES
            committed.checkpoint = transcript
            rememberTranscript(id, transcript)
          }
        }
        return projectMessages(items, revert)
      } catch {
        return UNKNOWN_MESSAGES
      }
    },
    async syncMessages(id) {
      const expectedRevision = revision(id)
      await context.data.session.message.sync(id)
      if (revision(id) === expectedRevision && expectedRevision > 0) syncRevision.set(id, expectedRevision)
    },
    subscribe(listener) {
      return context.data.listen(({ details }) => {
        const event = projectEvent(details)
        if (!event) return
        // A revert change or deletion makes the remembered boundary unconfirmed until re-read.
        if (event.kind === "structure" && event.action === "deleted") {
          boundaries.delete(event.sessionID)
          boundaryRevision.delete(event.sessionID)
          syncRevision.delete(event.sessionID)
          committedBoundaries.delete(event.sessionID)
          observedTranscripts.delete(event.sessionID)
        }
        if (event.kind === "revert") {
          const baseline = event.state === "committed" ? observedTranscripts.get(event.sessionID) : undefined
          const committed =
            event.state === "committed" && event.boundaryID !== undefined
              ? committedBoundary(baseline, event.boundaryID)
              : undefined
          const discardedCommitEvidence = committedBoundaries.has(event.sessionID)
          committedBoundaries.delete(event.sessionID)
          eventRevision++
          const previous = boundaryRevision.get(event.sessionID)
          boundaryRevision.set(event.sessionID, {
            revision: revision(event.sessionID) + 1,
            committedEvidenceLost:
              event.state === "committed"
                ? false
                : (previous?.committedEvidenceLost ?? false) || discardedCommitEvidence,
          })
          if (event.state === "committed") {
            committedBoundaries.set(event.sessionID, {
              boundary: committed,
              baseline,
              revision: revision(event.sessionID),
            })
            observedTranscripts.delete(event.sessionID)
            if (committedBoundaries.size > BOUNDARY_MEMO_LIMIT) {
              const oldest = committedBoundaries.keys().next().value
              if (oldest !== undefined) {
                committedBoundaries.delete(oldest)
                const previousEvidence = boundaryRevision.get(oldest)
                boundaryRevision.set(oldest, {
                  revision: previousEvidence?.revision ?? revision(oldest),
                  committedEvidenceLost: true,
                })
              }
            }
          }
          boundaries.delete(event.sessionID)
          syncRevision.delete(event.sessionID)
        }
        try {
          listener(event)
        } catch {
          // A consumer failure must not break the host event loop.
        }
      })
    },
  }
}
