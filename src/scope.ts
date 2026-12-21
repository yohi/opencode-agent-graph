import { LIMITS } from "./types.ts"
import type {
  Clock,
  Completeness,
  Membership,
  ReadPort,
  Reason,
  SessionId,
  SessionRecord,
} from "./types.ts"

/** Classified read failure. Carries only a fixed reason, never the raw response. */
export class ReadError extends Error {
  readonly reason: Reason
  constructor(reason: Reason) {
    super(reason)
    this.name = "ReadError"
    this.reason = reason
  }
}

type ScopePort = Pick<ReadPort, "get" | "children">
type Page = { records: readonly SessionRecord[]; next?: string }

/**
 * Internal side channel (outside the ReadPort contract): an adapter marks a page whose
 * invalid items were skipped. The valid records and cursor are still used; the
 * membership becomes partial INCONSISTENT.
 */
const partialPages = new WeakSet<object>()

export function markPartialPage<T extends Page>(page: T): T {
  partialPages.add(page)
  return page
}

export function isPartialPage(page: Page): boolean {
  return partialPages.has(page)
}
type Result<T> = { ok: true; value: T } | { ok: false; reason: Reason }

function unavailable(reason: Reason): Membership {
  return { records: [], completeness: "unavailable", reason }
}

/**
 * Resolves the root of `sessionID` by walking explicit parentIDs, then collects the
 * root family breadth-first with bounded pages, nodes, depth, requests and time.
 * Never throws; failures are reported as fixed reasons only.
 */
export async function resolveMembership(
  port: ScopePort,
  sessionID: SessionId,
  generation: number,
  signal: AbortSignal,
  clock: Clock,
): Promise<Membership> {
  const deadline = clock.now() + LIMITS.membershipDeadlineMs
  let requests = 0

  /** Pre-flight budget check: returns a stop reason, or undefined when a request may be issued. */
  function budget(): Reason | undefined {
    if (signal.aborted) return "READ_FAILED"
    if (clock.now() >= deadline) return "TIMEOUT"
    if (requests >= LIMITS.requests) return "LIMIT"
    return undefined
  }

  async function call<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<Result<T>> {
    requests++
    const controller = new AbortController()
    let handle: unknown
    let onAbort: (() => void) | undefined
    try {
      const guard = new Promise<never>((_, reject) => {
        const ms = Math.min(LIMITS.requestDeadlineMs, deadline - clock.now())
        handle = clock.setTimeout(() => {
          controller.abort()
          reject(new ReadError("TIMEOUT"))
        }, ms)
        onAbort = () => {
          controller.abort()
          reject(new ReadError("READ_FAILED"))
        }
        signal.addEventListener("abort", onAbort, { once: true })
      })
      const work = (async () => fn(controller.signal))()
      const value = await Promise.race([work, guard])
      // A completion that arrives after the total deadline or caller abort is ignored.
      if (signal.aborted) return { ok: false, reason: "READ_FAILED" }
      if (clock.now() >= deadline) return { ok: false, reason: "TIMEOUT" }
      return { ok: true, value }
    } catch (error) {
      return { ok: false, reason: error instanceof ReadError ? error.reason : "READ_FAILED" }
    } finally {
      clock.clearTimeout(handle)
      if (onAbort) signal.removeEventListener("abort", onAbort)
    }
  }

  // Phase 1: parent chain. Any failure here means the scope is unconfirmed.
  const pre = budget()
  if (pre) return unavailable(pre === "READ_FAILED" ? "SCOPE_UNAVAILABLE" : pre)
  const first = await call((s) => port.get(sessionID, s))
  if (!first.ok) return unavailable(first.reason === "READ_FAILED" ? "SCOPE_UNAVAILABLE" : first.reason)
  if (first.value.id !== sessionID) return unavailable("INCONSISTENT")

  const chain = new Set<SessionId>([sessionID])
  let root: SessionRecord = first.value
  while (root.parentID !== undefined) {
    const parentID: SessionId = root.parentID
    if (chain.has(parentID)) return unavailable("INCONSISTENT")
    // chain.size - 1 is the depth of the requested session below the current ancestor.
    if (chain.size > LIMITS.depth) return unavailable("LIMIT")
    const stop = budget()
    if (stop) return unavailable(stop === "READ_FAILED" ? "SCOPE_UNAVAILABLE" : stop)
    const parent = await call((s) => port.get(parentID, s))
    if (!parent.ok) {
      return unavailable(parent.reason === "READ_FAILED" ? "SCOPE_UNAVAILABLE" : parent.reason)
    }
    if (parent.value.id !== parentID) return unavailable("INCONSISTENT")
    if (parent.value.projectID !== first.value.projectID) return unavailable("INCONSISTENT")
    chain.add(parentID)
    root = parent.value
  }

  const scope = {
    generation,
    rootID: root.id,
    projectID: root.projectID,
    ...(root.locationKey === undefined ? {} : { rootLocationKey: root.locationKey }),
  }

  // Phase 2: bounded BFS over explicit parentID children.
  const records: SessionRecord[] = [root]
  const visited = new Set<SessionId>([root.id])
  const queue: Array<{ id: SessionId; depth: number }> = [{ id: root.id, depth: 0 }]
  let reason: Reason | undefined
  const mark = (r: Reason) => {
    reason ??= r
  }
  let halted = false

  bfs: for (let q = 0; q < queue.length; q++) {
    const { id: parentID, depth } = queue[q]!
    const cursors = new Set<string>()
    let cursor: string | undefined
    for (;;) {
      const stop = budget()
      if (stop) {
        mark(stop)
        halted = true
        break bfs
      }
      const page = await call((s) => port.children(parentID, cursor, s))
      if (!page.ok) {
        mark(page.reason)
        if (signal.aborted) {
          halted = true
          break bfs
        }
        break
      }
      if (isPartialPage(page.value)) mark("INCONSISTENT")
      for (const child of page.value.records) {
        if (child.parentID !== parentID || child.projectID !== scope.projectID || visited.has(child.id)) {
          mark("INCONSISTENT")
          continue
        }
        if (depth + 1 > LIMITS.depth) {
          mark("LIMIT")
          continue
        }
        if (records.length >= LIMITS.nodes) {
          mark("LIMIT")
          halted = true
          break bfs
        }
        visited.add(child.id)
        records.push(child)
        queue.push({ id: child.id, depth: depth + 1 })
      }
      const next = page.value.next
      if (next === undefined) break
      if (cursors.has(next)) {
        mark("CURSOR_LOOP")
        break
      }
      cursors.add(next)
      cursor = next
    }
  }

  if (!halted && reason === undefined && !visited.has(sessionID)) mark("INCONSISTENT")
  const completeness: Completeness = reason === undefined ? "complete" : "partial"
  return reason === undefined ? { scope, records, completeness } : { scope, records, completeness, reason }
}
