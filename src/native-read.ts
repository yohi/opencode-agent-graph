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
 * Opaque internal comparison key for a public LocationRef. The directory is hashed
 * (two independent 32-bit FNV-1a variants) so no path is retained in projected records.
 */
function locationKey(location: unknown): string | undefined {
  if (!isObj(location) || !isId(location.directory)) return undefined
  if (location.workspaceID !== undefined && !isId(location.workspaceID)) return undefined
  const source = `${location.directory}\u0000${location.workspaceID ?? ""}`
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
  if (key === undefined) return undefined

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

  const record: SessionRecord = { id, projectID, locationKey: key, createdAt: time.created }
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
const JOB_STATES: readonly unknown[] = ["running", "completed", "error", "cancelled"]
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
/** Record attribute changes (selected model/agent, revert boundary): re-read only, no uncertainty. */
const ATTRIBUTES_CHANGED = new Set(["session.agent.selected", "session.model.selected", ...REVERT_EVENTS])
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
 * data.session.message.list/sync, data.job.list (experimental) and data.listen.
 * No write, prompt or navigation API is touched; no raw payload is retained.
 */
export function createReadPort(context: Context): ReadPort {
  const scope = createScopePort(context)
  /** Revert boundary per session learned from projected records: null = no revert. */
  const boundaries = new Map<SessionId, string | null>()
  const remember = (record: SessionRecord) => {
    boundaries.delete(record.id)
    boundaries.set(record.id, record.revertMessageID ?? null)
    if (boundaries.size > BOUNDARY_MEMO_LIMIT) {
      const oldest = boundaries.keys().next().value
      if (oldest !== undefined) boundaries.delete(oldest)
    }
  }
  return {
    async get(id, signal) {
      const record = await scope.get(id, signal)
      remember(record)
      return record
    },
    async children(parent, cursor, signal) {
      const page = await scope.children(parent, cursor, signal)
      for (const record of page.records) remember(record)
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
      if (revert === undefined) return UNKNOWN_MESSAGES
      try {
        return projectMessages(context.data.session.message.list(id), revert)
      } catch {
        return UNKNOWN_MESSAGES
      }
    },
    async syncMessages(id) {
      await context.data.session.message.sync(id)
    },
    runningJobOwners(root) {
      try {
        const job: unknown = context.data.job
        if (!isObj(job) || typeof job.list !== "function") return undefined
        const jobs: unknown = (job.list as (id: string) => unknown)(root)
        if (!Array.isArray(jobs)) return undefined
        const owners: SessionId[] = []
        for (const item of jobs) {
          if (!isObj(item) || !isId(item.sessionID) || !JOB_STATES.includes(item.status)) return undefined
          if (item.status === "running" && !owners.includes(item.sessionID)) owners.push(item.sessionID)
        }
        return owners
      } catch {
        return undefined
      }
    },
    subscribe(listener) {
      return context.data.listen(({ details }) => {
        const event = projectEvent(details)
        if (!event) return
        // A revert change or deletion makes the remembered boundary unconfirmed until re-read.
        if (event.kind === "structure" && (event.action === "deleted" || REVERT_EVENTS.has(details.type))) {
          boundaries.delete(event.sessionID)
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
