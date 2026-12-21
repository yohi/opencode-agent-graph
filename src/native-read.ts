import type { Plugin } from "@opencode/plugin/tui"
import { ReadError, markPartialPage } from "./scope.ts"
import { LIMITS } from "./types.ts"
import type { ModelRef, Outcome, ReadPort, SessionId, SessionRecord } from "./types.ts"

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
