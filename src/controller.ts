import { projectGraph } from "./activity.ts"
import { ReadError, resolveMembership } from "./scope.ts"
import { LIMITS } from "./types.ts"
import type {
  Clock,
  GraphSnapshot,
  Membership,
  ReadEvent,
  ReadPort,
  SessionId,
  SessionMessages,
  SessionRecord,
  Status,
} from "./types.ts"

export type Controller = {
  acquire(sessionID: SessionId): () => void
  snapshot(): GraphSnapshot
  subscribe(listener: (snapshot: GraphSnapshot) => void): () => void
  observe(sessionID: SessionId): void
  canNavigate(id: SessionId): Promise<NavigationProof | undefined>
  navigationValid(proof: NavigationProof): boolean
  refresh(): void
  dispose(): void
}

export type NavigationProof = { readonly id: SessionId; readonly generation: number; readonly revision: number }
type ExecutionState = Extract<ReadEvent, { kind: "execution" }>["state"]
type Lifecycle = { state: ExecutionState; at?: number; seq: number }

const EMPTY: GraphSnapshot = { nodes: [], edges: [], completeness: "loading", activityFreshness: "unknown" }
const UNKNOWN_MESSAGES: SessionMessages = { assistants: [], boundaryKnown: false }

/**
 * Runs `fn` with a per-call deadline, linked to the caller's abort signal.
 * Rejects with a classified ReadError on timeout/abort; clears its timer.
 */
async function bounded<T>(
  clock: Clock,
  ms: number,
  parent: AbortSignal,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  let handle: unknown
  let onAbort: (() => void) | undefined
  try {
    const guard = new Promise<never>((_, reject) => {
      handle = clock.setTimeout(() => {
        controller.abort()
        reject(new ReadError("TIMEOUT"))
      }, Math.max(0, ms))
      onAbort = () => {
        controller.abort()
        reject(new ReadError("READ_FAILED"))
      }
      if (parent.aborted) onAbort()
      else parent.addEventListener("abort", onAbort, { once: true })
    })
    return await Promise.race([(async () => fn(controller.signal))(), guard])
  } finally {
    clock.clearTimeout(handle)
    if (onAbort) parent.removeEventListener("abort", onAbort)
  }
}

/**
 * Shared, lease-counted controller for one TUI host. All views (Sidebar, Panel) share a
 * single generation per target route: one event subscription, one membership read, one
 * active poll and at most one message cache sync at a time. Every async result is checked
 * against the generation (which encodes route, lease and connection changes) before use.
 */
export function createController(port: ReadPort, clock: Clock): Controller {
  let disposed = false
  const leases = new Map<number, SessionId>()
  let nextLease = 0
  const listeners = new Set<(snapshot: GraphSnapshot) => void>()
  let current: GraphSnapshot = EMPTY

  // Generation state. `generation` changes on route change, reconnect, and stop.
  let target: SessionId | undefined
  let generation = 0
  let membershipRevision = 0
  let abort = new AbortController()
  let unsubscribe: (() => void) | undefined
  let seq = 0

  let membership: Membership | undefined
  let memberIds = new Set<SessionId>()
  let records = new Map<SessionId, SessionRecord>()
  let membershipBusy = false
  let membershipAgain = false
  /** Structure events seen while a membership read is in flight. */
  let membershipEvents: Array<{ sessionID: SessionId; parentID?: SessionId }> = []
  /** Reverts received before the generation's first membership snapshot is known. */
  const pendingReverts = new Set<SessionId>()
  /** Known nodes whose structure changed since the last clean read. */
  const structureUncertain = new Set<SessionId>()

  let activeIds: Set<SessionId> | undefined
  /** Undefined means an unscoped active snapshot; otherwise IDs in its verified scope. */
  let activeScope: Set<SessionId> | undefined
  /** Newly created IDs not yet covered by a successful active snapshot. */
  const activeUncovered = new Map<SessionId, number>()
  let activeOk = false
  let lastSuccess: number | undefined
  let activeBusy = false
  let activeAgain = false
  let activeStartSeq = 0
  /** Lifecycle-derived status per session, kept only while newer than the active snapshot. */
  const statusEvents = new Map<SessionId, { status: Status; seq: number }>()
  /** Latest lifecycle event per session, overlaid on records until a newer membership read. */
  const lifecycle = new Map<SessionId, Lifecycle>()
  /** Current-run start anchors; active() can never create one. */
  const currentStarts = new Map<SessionId, { at: number; seq: number }>()

  // Message cache sync is not abortable, so its slot is shared across generations.
  let syncBusy = false
  let syncQueued: SessionId | undefined
  const syncRequired = new Set<SessionId>()
  let observedSessionID: SessionId | undefined
  /** Deadline timer of the in-flight sync; cleared on stop so no timer outlives the leases. */
  let syncDeadline: unknown
  const degraded = new Set<SessionId>()
  const messageRevision = new Map<SessionId, number>()
  const messageBlocked = new Set<SessionId>()

  const timers = { membership: undefined as unknown, active: undefined as unknown, ttl: undefined as unknown, debounce: undefined as unknown, publish: undefined as unknown }
  function clearTimer(name: keyof typeof timers) {
    if (timers[name] !== undefined) clock.clearTimeout(timers[name])
    timers[name] = undefined
  }
  function setTimer(name: keyof typeof timers, ms: number, fn: () => void) {
    clearTimer(name)
    timers[name] = clock.setTimeout(() => {
      timers[name] = undefined
      fn()
    }, ms)
  }
  function clearAllTimers() {
    for (const name of Object.keys(timers) as Array<keyof typeof timers>) clearTimer(name)
  }

  function freshness() {
    if (lastSuccess === undefined) return "unknown" as const
    if (!activeOk || clock.now() - lastSuccess >= LIMITS.activeTtlMs) return "stale" as const
    return "fresh" as const
  }

  function overlay(record: SessionRecord): SessionRecord {
    const event = lifecycle.get(record.id)
    if (!event) return record
    const next = { ...record }
    if (event.state === "started") {
      if (event.at === undefined) delete next.busyAt
      else if (next.busyAt === undefined || event.at >= next.busyAt) next.busyAt = event.at
    } else if (event.state !== "shutdown") {
      next.lastOutcome = event.state
      if (event.at !== undefined && (next.idleAt === undefined || event.at >= next.idleAt)) next.idleAt = event.at
    }
    return next
  }

  function publish() {
    if (disposed || target === undefined) return
    const base: Membership = membership ?? { records: [], completeness: "loading" }
    const scoped: Membership = { ...base, records: base.records.map(overlay) }
    const activity = new Map<SessionId, Status>()
    const observations = new Map<SessionId, SessionMessages>()
    for (const id of memberIds) {
      const event = statusEvents.get(id)
      let status: Status = "unknown"
      if (structureUncertain.has(id)) status = "unknown"
      else if (event) status = event.status
      else if (activeUncovered.has(id)) status = "unknown"
      else if (activeIds && (activeScope === undefined || activeScope.has(id))) {
        status = activeIds.has(id) ? "running" : "idle"
      }
      activity.set(id, status)
      let messages = UNKNOWN_MESSAGES
      if (!degraded.has(id) && !messageBlocked.has(id)) {
        try {
          messages = port.messages(id)
        } catch {
          messages = UNKNOWN_MESSAGES
        }
      }
      observations.set(id, messages)
    }
    const starts = new Map([...currentStarts].map(([id, evidence]) => [id, evidence.at]))
    const snapshot = projectGraph(scoped, activity, freshness(), observations, clock.now(), lastSuccess, starts)
    emit(snapshot)
  }

  function emit(snapshot: GraphSnapshot) {
    current = snapshot
    for (const listener of [...listeners]) {
      try {
        listener(snapshot)
      } catch {
        // A view failure must not stop other views or the controller.
      }
    }
  }

  function schedulePublish() {
    if (timers.publish === undefined) setTimer("publish", 0, publish)
  }

  function markUncertain() {
    if (membership && membership.completeness === "complete") {
      membership = { ...membership, completeness: "partial", reason: "INCONSISTENT" }
    }
  }

  function fetchMembership() {
    if (disposed || target === undefined) return
    if (membershipBusy) {
      membershipAgain = true
      return
    }
    clearTimer("membership")
    membershipBusy = true
    membershipEvents = []
    const gen = generation
    const startSeq = seq
    const previous = new Set(memberIds)
    resolveMembership(port, target, gen, abort.signal, clock)
      .catch((): Membership => ({ records: [], completeness: "unavailable", reason: "READ_FAILED" }))
      .then((result) => {
        if (gen !== generation) return
        membershipBusy = false
        const ids = new Set(result.records.map((r) => r.id))
        const changed =
          ids.size !== memberIds.size ||
          [...ids].some((id) => {
            const before = records.get(id)
            const after = result.records.find((record) => record.id === id)
            return !before || !after || before.parentID !== after.parentID || before.projectID !== after.projectID
          })
        const addedUncoveredMembers = [...ids].some((id) => !memberIds.has(id) && activeUncovered.has(id))
        if (membership && changed) membershipRevision++
        const touched = (id: SessionId | undefined) => id !== undefined && (ids.has(id) || previous.has(id))
        const dirty = membershipEvents.some((e) => touched(e.sessionID) || touched(e.parentID))
        membershipEvents = []
        membership = result
        memberIds = ids
        records = new Map(result.records.map((r) => [r.id, r]))
        let pendingMemberRevert = false
        for (const id of pendingReverts) {
          if (ids.has(id)) {
            pendingReverts.delete(id)
            pendingMemberRevert = true
            if (observedSessionID === id) reserveSync(id)
          } else if (result.completeness === "complete") {
            pendingReverts.delete(id)
            messageBlocked.delete(id)
            messageRevision.delete(id)
          }
        }
        if (activeIds && activeScope === undefined) activeScope = new Set(ids)
        for (const id of currentStarts.keys()) if (!ids.has(id)) currentStarts.delete(id)
        if (dirty) markUncertain()
        else structureUncertain.clear()
        for (const id of [...structureUncertain]) if (!ids.has(id)) structureUncertain.delete(id)
        for (const [id, event] of lifecycle) if (!ids.has(id) || event.seq <= startSeq) lifecycle.delete(id)
        for (const id of statusEvents.keys()) if (!ids.has(id)) statusEvents.delete(id)
        for (const id of degraded) if (!ids.has(id)) degraded.delete(id)
        if (activeIds) activeIds = new Set([...activeIds].filter((id) => ids.has(id)))
        if (activeScope) activeScope = new Set([...activeScope].filter((id) => ids.has(id)))
        for (const [id, eventSeq] of activeUncovered) {
          if (!ids.has(id) && eventSeq <= startSeq && result.completeness === "complete") activeUncovered.delete(id)
        }
        if (dirty || pendingMemberRevert) setTimer("debounce", LIMITS.debounceMs, fetchMembership)
        if (membershipAgain) {
          membershipAgain = false
          fetchMembership()
        } else setTimer("membership", LIMITS.membershipIntervalMs, fetchMembership)
        publish()
        if (addedUncoveredMembers) pollActive()
      })
  }

  function pollActive() {
    if (disposed || target === undefined) return
    if (activeBusy) {
      activeAgain = true
      return
    }
    clearTimer("active")
    activeBusy = true
    activeStartSeq = seq
    const gen = generation
    const startSeq = activeStartSeq
    const scopeAtStart = membership ? new Set(memberIds) : undefined
    bounded(clock, LIMITS.requestDeadlineMs, abort.signal, (signal) => port.active(signal)).then(
      (set) => {
        if (gen !== generation) return
        // Do not let an older active read certify IDs added to membership while it was in flight.
        activeScope = scopeAtStart ?? (membership ? new Set(memberIds) : undefined)
        activeIds = new Set(
          activeScope === undefined ? set : [...set].filter((id) => activeScope!.has(id)),
        )
        activeOk = true
        lastSuccess = clock.now()
        for (const [id, evidence] of currentStarts) {
          if (!activeIds.has(id) && evidence.seq <= startSeq) currentStarts.delete(id)
        }
        for (const [id, event] of statusEvents) if (event.seq <= startSeq) statusEvents.delete(id)
        for (const [id, eventSeq] of activeUncovered) {
          if (eventSeq <= startSeq && (activeScope === undefined || activeScope.has(id))) activeUncovered.delete(id)
        }
        setTimer("ttl", LIMITS.activeTtlMs, publish)
        settleActive()
      },
      () => {
        if (gen !== generation) return
        activeOk = false
        activeIds = undefined
        activeScope = undefined
        currentStarts.clear()
        settleActive()
      },
    )
  }

  function settleActive() {
    activeBusy = false
    if (activeAgain) {
      activeAgain = false
      pollActive()
    } else setTimer("active", LIMITS.activeIntervalMs, pollActive)
    publish()
  }

  function reload() {
    fetchMembership()
    pollActive()
  }

  function onExecution(event: Extract<ReadEvent, { kind: "execution" }>) {
    const { sessionID, state, at } = event
    if (membership && !memberIds.has(sessionID)) return
    const id = ++seq
    const previous = lifecycle.get(sessionID)
    const record = records.get(sessionID)
    const contradicts =
      at !== undefined &&
      ((previous?.at !== undefined && at < previous.at) ||
        (state === "started" && record?.idleAt !== undefined && at < record.idleAt) ||
        (state !== "started" && record?.busyAt !== undefined && at < record.busyAt))
    if (state === "shutdown" || contradicts) {
      currentStarts.delete(sessionID)
      statusEvents.set(sessionID, { status: "unknown", seq: id })
      if (contradicts) lifecycle.delete(sessionID)
      // Before the scope is known the event may belong to another root: keep it, no re-read.
      if (!membership) return
      publish()
      reload()
      return
    }
    lifecycle.set(sessionID, at === undefined ? { state, seq: id } : { state, at, seq: id })
    if (state === "started" && at !== undefined) currentStarts.set(sessionID, { at, seq: id })
    else currentStarts.delete(sessionID)
    statusEvents.set(sessionID, { status: state === "started" ? "running" : "idle", seq: id })
    if (membership) publish()
  }

  function onStructure(event: Extract<ReadEvent, { kind: "structure" }>) {
    const { sessionID, parentID, action } = event
    seq++
    const affectsScope =
      action === "created"
        ? parentID !== undefined && memberIds.has(parentID)
        : action !== "attributes" && (memberIds.has(sessionID) || (parentID !== undefined && memberIds.has(parentID)))
    if (affectsScope) membershipRevision++
    if (action === "created") activeUncovered.set(sessionID, seq)
    if (action === "attributes") {
      // Selected model/agent changed: refresh the record (debounced)
      // without treating membership or status as uncertain. Before the scope is known an
      // in-flight read already covers it; other roots are ignored.
      if (membership && memberIds.has(sessionID)) setTimer("debounce", LIMITS.debounceMs, fetchMembership)
      return
    }
    if (membershipBusy) {
      membershipEvents.push(parentID === undefined ? { sessionID } : { sessionID, parentID })
    }
    if (!membership) return
    if (action === "created") {
      if (parentID !== undefined && memberIds.has(parentID)) setTimer("debounce", LIMITS.debounceMs, fetchMembership)
      return
    }
    if (!affectsScope) return
    if (memberIds.has(sessionID)) structureUncertain.add(sessionID)
    markUncertain()
    publish()
    setTimer("debounce", LIMITS.debounceMs, fetchMembership)
  }

  function onRevert(event: Extract<ReadEvent, { kind: "revert" }>) {
    const memberKnownAbsent = membership?.completeness === "complete" && !memberIds.has(event.sessionID)
    if (memberKnownAbsent) return
    messageRevision.set(event.sessionID, (messageRevision.get(event.sessionID) ?? 0) + 1)
    messageBlocked.add(event.sessionID)
    if (!membership || (membership.completeness !== "complete" && !memberIds.has(event.sessionID))) {
      pendingReverts.add(event.sessionID)
      publish()
      if (membership) setTimer("debounce", LIMITS.debounceMs, fetchMembership)
      return
    }
    publish()
    if (observedSessionID === event.sessionID) reserveSync(event.sessionID)
    setTimer("debounce", LIMITS.debounceMs, fetchMembership)
  }

  function onEvent(event: ReadEvent) {
    if (disposed || target === undefined) return
    switch (event.kind) {
      case "connected":
        start(target)
        return
      case "structure":
        onStructure(event)
        return
      case "revert":
        onRevert(event)
        return
      case "execution":
        onExecution(event)
        return
      case "observation":
        if (membership && memberIds.has(event.sessionID)) schedulePublish()
        return
    }
  }

  function resetGeneration() {
    generation++
    abort.abort()
    abort = new AbortController()
    clearAllTimers()
    membership = undefined
    membershipRevision = 0
    memberIds = new Set()
    records = new Map()
    membershipBusy = false
    membershipAgain = false
    membershipEvents = []
    pendingReverts.clear()
    structureUncertain.clear()
    activeIds = undefined
    activeScope = undefined
    activeUncovered.clear()
    activeOk = false
    lastSuccess = undefined
    activeBusy = false
    activeAgain = false
    statusEvents.clear()
    lifecycle.clear()
    currentStarts.clear()
    observedSessionID = undefined
    messageRevision.clear()
    messageBlocked.clear()
    syncQueued = undefined
    syncRequired.clear()
    degraded.clear()
  }

  function start(sessionID: SessionId) {
    resetGeneration()
    target = sessionID
    // Subscribe before the first read so lifecycle events during the snapshot are kept.
    if (!unsubscribe) unsubscribe = port.subscribe(onEvent)
    emit(EMPTY)
    fetchMembership()
    pollActive()
  }

  function stop() {
    resetGeneration()
    if (syncDeadline !== undefined) clock.clearTimeout(syncDeadline)
    syncDeadline = undefined
    target = undefined
    const off = unsubscribe
    unsubscribe = undefined
    off?.()
    current = EMPTY
  }

  function runSync(sessionID: SessionId) {
    syncBusy = true
    const gen = generation
    const revision = messageRevision.get(sessionID) ?? 0
    let expired = false
    if (syncDeadline !== undefined) clock.clearTimeout(syncDeadline)
    const handle = clock.setTimeout(() => {
      syncDeadline = undefined
      expired = true
      if (gen !== generation || disposed) return
      degraded.add(sessionID)
      publish()
    }, LIMITS.requestDeadlineMs)
    syncDeadline = handle
    let ok = false
    let pending: Promise<void>
    try {
      pending = Promise.resolve(port.syncMessages(sessionID))
    } catch (error) {
      pending = Promise.reject(error)
    }
    pending
      .then(
        () => {
          ok = true
        },
        () => {
          ok = false
        },
      )
      .then(() => {
        clock.clearTimeout(handle)
        if (syncDeadline === handle) syncDeadline = undefined
        syncBusy = false
        if (!disposed && gen === generation && target !== undefined) {
          if (!expired && ok) {
            degraded.delete(sessionID)
            if ((messageRevision.get(sessionID) ?? 0) === revision) messageBlocked.delete(sessionID)
          }
          else if (!ok) degraded.add(sessionID)
          publish()
        }
        let next: SessionId | undefined
        for (const required of syncRequired) {
          syncRequired.delete(required)
          if (memberIds.has(required)) {
            next = required
            break
          }
        }
        if (next === undefined) {
          next = syncQueued
          syncQueued = undefined
        }
        if (next !== undefined && !disposed && target !== undefined && memberIds.has(next)) runSync(next)
      })
  }

  function reserveSync(sessionID: SessionId) {
    if (!memberIds.has(sessionID)) return
    if (syncBusy) syncRequired.add(sessionID)
    else runSync(sessionID)
  }

  return {
    acquire(sessionID) {
      if (disposed) return () => {}
      const lease = ++nextLease
      leases.set(lease, sessionID)
      if (sessionID !== target) start(sessionID)
      let released = false
      return () => {
        if (released || disposed) return
        released = true
        leases.delete(lease)
        if (leases.size === 0) {
          stop()
          return
        }
        const remaining = [...leases.values()]
        if (target === undefined || !remaining.includes(target)) start(remaining[remaining.length - 1]!)
      }
    },
    snapshot() {
      return current
    },
    subscribe(listener) {
      listeners.add(listener)
      try {
        listener(current)
      } catch {
        // ignore view failure
      }
      return () => {
        listeners.delete(listener)
      }
    },
    observe(sessionID) {
      if (disposed || target === undefined || !memberIds.has(sessionID)) return
      observedSessionID = sessionID
      if (syncBusy) {
        syncQueued = sessionID
        return
      }
      runSync(sessionID)
    },
    async canNavigate(id) {
      if (disposed || target === undefined) return undefined
      const scope = membership?.scope
      if (!scope || !memberIds.has(id)) return undefined
      const gen = generation
      const revision = membershipRevision
      const signal = abort.signal
      const deadline = clock.now() + LIMITS.membershipDeadlineMs
      const expected = records
      const visited = new Set<SessionId>()
      let cursor: SessionId = id
      try {
        for (;;) {
          if (gen !== generation || revision !== membershipRevision || visited.has(cursor) || visited.size > LIMITS.depth) return undefined
          visited.add(cursor)
          const remaining = Math.min(LIMITS.requestDeadlineMs, deadline - clock.now())
          if (remaining <= 0) return undefined
          const want: SessionId = cursor
          const record = await bounded(clock, remaining, signal, (s) => port.get(want, s))
          if (gen !== generation || revision !== membershipRevision || disposed) return undefined
          const known = expected.get(want)
          if (!known || record.id !== want || record.projectID !== scope.projectID) return undefined
          if (record.parentID !== known.parentID) return undefined
          if (want === scope.rootID)
            return record.parentID === undefined ? { id, generation: gen, revision } : undefined
          if (record.parentID === undefined) return undefined
          cursor = record.parentID
        }
      } catch {
        return undefined
      }
    },
    navigationValid(proof) {
      return (
        !disposed &&
        target !== undefined &&
        proof.generation === generation &&
        proof.revision === membershipRevision &&
        memberIds.has(proof.id)
      )
    },
    refresh() {
      if (disposed || target === undefined) return
      reload()
    },
    dispose() {
      if (disposed) return
      leases.clear()
      stop()
      disposed = true
      listeners.clear()
    },
  }
}
