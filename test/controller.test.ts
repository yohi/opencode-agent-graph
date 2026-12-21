import test from "node:test"
import assert from "node:assert/strict"
import { createController } from "../src/controller.ts"
import { LIMITS } from "../src/types.ts"
import type { Clock, GraphSnapshot, ReadEvent, ReadPort, SessionMessages, SessionRecord } from "../src/types.ts"

class FakeClock implements Clock {
  t = 0
  private seq = 0
  readonly timers = new Map<number, { at: number; fn: () => void }>()
  now(): number {
    return this.t
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq
    this.timers.set(id, { at: this.t + ms, fn })
    return id
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }
  /** Advances time, firing due timers in due-time order (ties in creation order). */
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined
      for (const entry of this.timers) {
        if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry
      }
      if (!next) break
      this.timers.delete(next[0])
      this.t = Math.max(this.t, next[1].at)
      next[1].fn()
    }
    this.t = end
  }
}

type Deferred<T> = { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r))
}

function rec(id: string, parentID?: string, extra: Partial<SessionRecord> = {}): SessionRecord {
  return { id, ...(parentID === undefined ? {} : { parentID }), projectID: "P1", locationKey: "L1", ...extra }
}

type Log = string[]

/**
 * Scriptable fake ReadPort. By default it answers from `world` immediately; each method
 * can be replaced. Every call is logged in order.
 */
class FakePort implements ReadPort {
  world: SessionRecord[]
  log: Log = []
  activeSet = new Set<string>()
  listeners = new Set<(e: ReadEvent) => void>()
  unsubscribed = 0
  signals: AbortSignal[] = []
  cache = new Map<string, SessionMessages>()
  activeImpl?: (signal: AbortSignal) => Promise<ReadonlySet<string>>
  getImpl?: (id: string, signal: AbortSignal) => Promise<SessionRecord>
  childrenImpl?: (parent: string) => Promise<{ records: readonly SessionRecord[] }>
  syncImpl?: (id: string) => Promise<void>
  constructor(world: SessionRecord[]) {
    this.world = world
  }
  async get(id: string, signal: AbortSignal): Promise<SessionRecord> {
    this.log.push(`get:${id}`)
    this.signals.push(signal)
    if (this.getImpl) return this.getImpl(id, signal)
    const found = this.world.find((r) => r.id === id)
    if (!found) throw new Error("missing")
    return found
  }
  async children(parent: string, _cursor: string | undefined, signal: AbortSignal) {
    this.log.push(`children:${parent}`)
    this.signals.push(signal)
    if (this.childrenImpl) return this.childrenImpl(parent)
    return { records: this.world.filter((r) => r.parentID === parent) }
  }
  async active(signal: AbortSignal): Promise<ReadonlySet<string>> {
    this.log.push("active")
    this.signals.push(signal)
    if (this.activeImpl) return this.activeImpl(signal)
    return new Set(this.activeSet)
  }
  messages(id: string): SessionMessages {
    return this.cache.get(id) ?? { assistants: [], boundaryKnown: true }
  }
  async syncMessages(id: string): Promise<void> {
    this.log.push(`sync:${id}`)
    if (this.syncImpl) return this.syncImpl(id)
  }
  /** Legacy hook retained only to assert that the optional Job cache is never queried. */
  runningJobOwners(root: string): undefined {
    this.log.push(`jobs:${root}`)
    return undefined
  }
  subscribe(listener: (e: ReadEvent) => void): () => void {
    this.log.push("subscribe")
    this.listeners.add(listener)
    return () => {
      this.unsubscribed++
      this.listeners.delete(listener)
    }
  }
  emit(event: ReadEvent): void {
    for (const l of [...this.listeners]) l(event)
  }
  count(entry: string): number {
    return this.log.filter((l) => l === entry).length
  }
  structureReads(): number {
    return this.log.filter((l) => l.startsWith("get:") || l.startsWith("children:")).length
  }
}

const family = () => [rec("R"), rec("C", "R"), rec("S", "R"), rec("G", "C")]
const statuses = (s: GraphSnapshot) => Object.fromEntries(s.nodes.map((n) => [n.id, n.currentStatus]))

async function started(world = family(), activeSet: string[] = []) {
  const port = new FakePort(world)
  port.activeSet = new Set(activeSet)
  const clock = new FakeClock()
  const controller = createController(port, clock)
  const published: GraphSnapshot[] = []
  controller.subscribe((s) => published.push(s))
  const release = controller.acquire("C")
  await flush()
  return { port, clock, controller, published, release }
}

test("subscribe is started before the first read; listener gets current value then updates", async () => {
  const port = new FakePort(family())
  const clock = new FakeClock()
  const controller = createController(port, clock)
  const seen: GraphSnapshot[] = []
  controller.subscribe((s) => seen.push(s))
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.completeness, "loading")
  controller.acquire("C")
  assert.equal(port.log[0], "subscribe")
  assert.ok(port.log.indexOf("get:C") > 0)
  assert.ok(port.log.indexOf("active") > 0)
  await flush()
  const last = seen.at(-1)
  assert.equal(last?.completeness, "complete")
  assert.deepEqual(last?.nodes.map((n) => n.id), ["R", "C", "S", "G"])
  assert.equal(controller.snapshot(), last)
  const late: GraphSnapshot[] = []
  const off = controller.subscribe((s) => late.push(s))
  assert.deepEqual(late, [last])
  off()
})

test("fresh active snapshot with R,C => running, others idle; activity before it is unknown", async () => {
  const port = new FakePort(family())
  port.activeSet = new Set(["R", "C", "OTHER"])
  const gate = deferred<void>()
  const realActive = port.active.bind(port)
  port.activeImpl = async (signal) => {
    await gate.promise
    port.activeImpl = undefined
    return realActive(signal)
  }
  const clock = new FakeClock()
  const controller = createController(port, clock)
  controller.acquire("C")
  await flush()
  assert.deepEqual(statuses(controller.snapshot()), { R: "unknown", C: "unknown", S: "unknown", G: "unknown" })
  assert.equal(controller.snapshot().activityFreshness, "unknown")
  gate.resolve()
  await flush()
  assert.deepEqual(statuses(controller.snapshot()), { R: "running", C: "running", S: "idle", G: "idle" })
  assert.equal(controller.snapshot().activityFreshness, "fresh")
})

test("active failure => unknown statuses (never idle)", async () => {
  const port = new FakePort(family())
  port.activeImpl = async () => {
    throw new Error("raw failure")
  }
  const controller = createController(port, new FakeClock())
  controller.acquire("C")
  await flush()
  assert.deepEqual(statuses(controller.snapshot()), { R: "unknown", C: "unknown", S: "unknown", G: "unknown" })
  assert.notEqual(controller.snapshot().activityFreshness, "fresh")
})

test("started during active request is not overwritten by an older empty set", async () => {
  const { port, clock, controller } = await started()
  const pending = deferred<ReadonlySet<string>>()
  port.activeImpl = () => pending.promise
  clock.advance(LIMITS.activeIntervalMs)
  assert.equal(port.count("active"), 2)
  port.emit({ kind: "execution", sessionID: "S", state: "started", at: 5000 })
  assert.equal(statuses(controller.snapshot()).S, "running")
  pending.resolve(new Set())
  await flush()
  assert.equal(statuses(controller.snapshot()).S, "running")
  assert.equal(statuses(controller.snapshot()).C, "idle")
})

test("terminal during active request is not overwritten by an older running set", async () => {
  const { port, clock, controller } = await started(family(), ["R"])
  assert.equal(statuses(controller.snapshot()).R, "running")
  const pending = deferred<ReadonlySet<string>>()
  port.activeImpl = () => pending.promise
  clock.advance(LIMITS.activeIntervalMs)
  port.emit({ kind: "execution", sessionID: "R", state: "succeeded", at: 5000 })
  pending.resolve(new Set(["R"]))
  await flush()
  const r = controller.snapshot().nodes.find((n) => n.id === "R")
  assert.equal(r?.currentStatus, "idle")
  assert.equal(r?.lastOutcome, "succeeded")
})

test("events after a fresh snapshot apply; started time drives elapsed", async () => {
  const { port, clock, controller } = await started()
  clock.t = 1000
  port.emit({ kind: "execution", sessionID: "C", state: "started", at: 1000 })
  clock.t = 4000
  port.emit({ kind: "observation", sessionID: "C" })
  clock.advance(0)
  const c = controller.snapshot().nodes.find((n) => n.id === "C")
  assert.equal(c?.currentStatus, "running")
  assert.equal(c?.busyAt, 1000)
  assert.equal(c?.elapsedMs, 3000)
})

test("shutdown => unknown (not success) and an immediate re-read", async () => {
  const { port, controller } = await started(family(), ["C"])
  const before = port.count("active")
  port.activeSet = new Set(["C"])
  port.emit({ kind: "execution", sessionID: "C", state: "shutdown", at: 10 })
  await flush()
  const c = controller.snapshot().nodes.find((n) => n.id === "C")
  assert.equal(c?.currentStatus, "running")
  assert.equal(c?.lastOutcome, undefined)
  assert.equal(port.count("active"), before + 1)
})

test("time contradiction => unknown and re-read", async () => {
  const { port, controller } = await started()
  port.emit({ kind: "execution", sessionID: "C", state: "started", at: 500 })
  const before = port.count("active")
  port.emit({ kind: "execution", sessionID: "C", state: "succeeded", at: 400 })
  assert.equal(statuses(controller.snapshot()).C, "unknown")
  assert.equal(port.count("active"), before + 1)
})

test("active polls preserve the current execution start evidence", async () => {
  const world = [rec("R"), rec("C", "R", { busyAt: 100, selectedModel: { providerID: "p", modelID: "selected" } })]
  const { port, clock, controller } = await started(world, ["C"])
  clock.t = 300
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [
      {
        messageID: "run-a",
        model: { providerID: "p", modelID: "old" },
        createdAt: 110,
        tools: [{ id: "tool-a", name: "old-tool", state: "running", createdAt: 120 }],
      },
    ],
  })
  port.emit({ kind: "execution", sessionID: "C", state: "started", at: 100 })
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "current-observed")

  clock.advance(LIMITS.activeIntervalMs)
  await flush()
  const afterActiveOnly = controller.snapshot().nodes.find((node) => node.id === "C")
  assert.equal(afterActiveOnly?.currentStatus, "running")
  assert.equal(afterActiveOnly?.modelProvenance, "current-observed")
  assert.deepEqual(afterActiveOnly?.tools.map((tool) => tool.id), ["tool-a"])
  assert.equal(afterActiveOnly?.elapsedMs, 5200)

  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [
      {
        messageID: "run-b",
        model: { providerID: "p", modelID: "new" },
        createdAt: 5220,
        tools: [{ id: "tool-b", name: "new-tool", state: "running", createdAt: 5230 }],
      },
    ],
  })
  port.emit({ kind: "execution", sessionID: "C", state: "started", at: 5200 })
  const afterNewStart = controller.snapshot().nodes.find((node) => node.id === "C")
  assert.equal(afterNewStart?.modelProvenance, "current-observed")
  assert.deepEqual(afterNewStart?.observedModel, { providerID: "p", modelID: "new" })
  assert.deepEqual(afterNewStart?.tools.map((tool) => tool.id), ["tool-b"])
  assert.equal(afterNewStart?.elapsedMs, 100)
})

test("refresh discards lifecycle events that predate its membership read", async () => {
  const { port, controller } = await started()
  port.world = port.world.map((record) =>
    record.id === "C" ? { ...record, lastOutcome: "failed" as const } : record,
  )
  port.emit({ kind: "execution", sessionID: "C", state: "succeeded", at: 10 })
  controller.refresh()
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.lastOutcome, "failed")
})

test("newly discovered child activity is unknown until covered by an active poll", async () => {
  const { port, clock, controller } = await started()
  const gate = deferred<void>()
  const active = deferred<ReadonlySet<string>>()
  port.activeImpl = () => active.promise
  port.childrenImpl = async (parent) => {
    if (parent === "R") await gate.promise
    return { records: port.world.filter((record) => record.parentID === parent) }
  }
  port.world = [...port.world, rec("N", "R")]
  port.emit({ kind: "structure", sessionID: "N", parentID: "R", action: "created" })
  clock.advance(LIMITS.debounceMs)
  await flush()
  port.emit({ kind: "execution", sessionID: "N", state: "started", at: 100 })
  gate.resolve()
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "N")?.currentStatus, "unknown")
  active.resolve(new Set(["N"]))
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "N")?.currentStatus, "running")
})

test("a child created during a stale membership read stays unknown until a post-creation active poll", async () => {
  const { port, clock, controller } = await started()
  const staleActive = deferred<ReadonlySet<string>>()
  const followupActive = deferred<ReadonlySet<string>>()
  let activeCalls = 0
  port.activeImpl = () => {
    activeCalls++
    return activeCalls === 1 ? staleActive.promise : followupActive.promise
  }

  const membershipGate = deferred<void>()
  let rootReads = 0
  port.childrenImpl = async (parent) => {
    if (parent === "R" && ++rootReads === 1) await membershipGate.promise
    const records = port.world.filter((record) => record.parentID === parent)
    return { records: parent === "R" && rootReads === 1 ? records.filter((record) => record.id !== "N") : records }
  }

  controller.refresh()
  await flush()
  port.world = [...port.world, rec("N", "R")]
  port.emit({ kind: "structure", sessionID: "N", parentID: "R", action: "created" })
  clock.advance(LIMITS.debounceMs)
  membershipGate.resolve()
  await flush()

  staleActive.resolve(new Set())
  await flush()

  assert.equal(activeCalls, 2)
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "N")?.currentStatus, "unknown")
  followupActive.resolve(new Set(["N"]))
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "N")?.currentStatus, "running")
})

test("an active result only covers membership present when that active read started", async () => {
  const { port, clock, controller } = await started(family(), ["C"])
  const active = deferred<ReadonlySet<string>>()
  let activeCalls = 0
  port.activeImpl = () => (++activeCalls === 1 ? active.promise : new Promise(() => {}))

  controller.refresh()
  await flush()
  port.world = [...port.world, rec("N", "R")]
  port.emit({ kind: "structure", sessionID: "N", parentID: "R", action: "created" })
  clock.advance(LIMITS.debounceMs)
  await flush()

  active.resolve(new Set(["N"]))
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "N")?.currentStatus, "unknown")
})

test("revert event immediately hides message projections until a post-event sync succeeds", async () => {
  const world = [rec("R"), rec("C", "R", { busyAt: 100, selectedModel: { providerID: "p", modelID: "selected" } })]
  const { port, clock, controller } = await started(world, ["C"])
  clock.t = 300
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [{ messageID: "a1", model: { providerID: "p", modelID: "old" }, createdAt: 110, tools: [] }],
  })
  port.emit({ kind: "execution", sessionID: "C", state: "started", at: 100 })
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "current-observed")
  const sync = deferred<void>()
  port.syncImpl = () => sync.promise
  port.emit({ kind: "revert", sessionID: "C", state: "staged", boundaryID: "a1" })
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "selected")
  assert.deepEqual(controller.snapshot().nodes.find((node) => node.id === "C")?.tools, [])

  port.cache.set("C", { boundaryKnown: true, assistants: [] })
  controller.observe("C")
  sync.resolve()
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "selected")
})

test("revert queues a post-event sync behind an in-flight sync for the observed session", async () => {
  const world = [rec("R"), rec("C", "R", { busyAt: 100, selectedModel: { providerID: "p", modelID: "selected" } })]
  const { port, clock, controller } = await started(world, ["C"])
  clock.t = 300
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [{ messageID: "a1", model: { providerID: "p", modelID: "old" }, createdAt: 110, tools: [] }],
  })
  const first = deferred<void>()
  const afterRevert = deferred<void>()
  let syncCount = 0
  port.syncImpl = () => (++syncCount === 1 ? first.promise : afterRevert.promise)
  controller.observe("C")
  port.emit({ kind: "execution", sessionID: "C", state: "started", at: 100 })
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "current-observed")

  port.emit({ kind: "revert", sessionID: "C", state: "staged", boundaryID: "a1" })
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [{ messageID: "a2", model: { providerID: "p", modelID: "new" }, createdAt: 200, tools: [] }],
  })
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "selected")

  first.resolve()
  await flush()
  assert.deepEqual(port.log.filter((entry) => entry.startsWith("sync:")), ["sync:C", "sync:C"])
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "selected")

  afterRevert.resolve()
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "current-observed")
})

test("revert during initial membership read blocks messages until a post-event sync", async () => {
  const port = new FakePort([rec("R"), rec("C", "R", { busyAt: 100, selectedModel: { providerID: "p", modelID: "selected" } })])
  const gate = deferred<void>()
  port.childrenImpl = async (parent) => {
    if (parent === "R") await gate.promise
    return { records: port.world.filter((record) => record.parentID === parent) }
  }
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [{ messageID: "a1", model: { providerID: "p", modelID: "old" }, createdAt: 110, tools: [] }],
  })
  const clock = new FakeClock()
  const controller = createController(port, clock)
  controller.acquire("C")
  await flush()
  port.emit({ kind: "revert", sessionID: "C", state: "staged", boundaryID: "a1" })
  gate.resolve()
  await flush()

  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "selected")
  assert.equal(port.count("sync:C"), 0)
  clock.advance(LIMITS.debounceMs)
  await flush()
  assert.equal(port.count("get:C"), 2)
})

test("revert remains blocked across an unavailable membership read and recovery", async () => {
  const port = new FakePort([rec("R"), rec("C", "R", { busyAt: 100, selectedModel: { providerID: "p", modelID: "selected" } })])
  const firstRead = deferred<SessionRecord>()
  port.getImpl = (id) => (id === "C" && port.count("get:C") === 1 ? firstRead.promise : Promise.resolve(port.world.find((r) => r.id === id)!))
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [{ messageID: "a1", model: { providerID: "p", modelID: "old" }, createdAt: 110, tools: [] }],
  })
  const clock = new FakeClock()
  const controller = createController(port, clock)
  controller.acquire("C")
  await flush()

  port.emit({ kind: "revert", sessionID: "C", state: "staged", boundaryID: "a1" })
  firstRead.reject(new Error("read failed"))
  await flush()
  assert.equal(controller.snapshot().completeness, "unavailable")

  controller.refresh()
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "selected")
})

test("revert remains blocked across a partial membership read and recovery", async () => {
  const port = new FakePort([rec("R"), rec("C", "R", { busyAt: 100, selectedModel: { providerID: "p", modelID: "selected" } })])
  const firstPage = deferred<void>()
  port.childrenImpl = async (parent) => {
    if (parent === "R" && port.count("children:R") === 1) {
      await firstPage.promise
      throw new Error("read failed")
    }
    return { records: port.world.filter((record) => record.parentID === parent) }
  }
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [{ messageID: "a1", model: { providerID: "p", modelID: "old" }, createdAt: 110, tools: [] }],
  })
  const controller = createController(port, new FakeClock())
  controller.acquire("C")
  await flush()
  firstPage.resolve()
  await flush()
  assert.equal(controller.snapshot().completeness, "partial")

  port.emit({ kind: "revert", sessionID: "C", state: "staged", boundaryID: "a1" })
  controller.refresh()
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "selected")
})

test("revert during unavailable membership is retained until membership recovery", async () => {
  const port = new FakePort([rec("R"), rec("C", "R", { busyAt: 100, selectedModel: { providerID: "p", modelID: "selected" } })])
  port.getImpl = async (id) => {
    if (id === "C" && port.count("get:C") === 1) throw new Error("read failed")
    const found = port.world.find((r) => r.id === id)
    if (!found) throw new Error("missing")
    return found
  }
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [{ messageID: "a1", model: { providerID: "p", modelID: "old" }, createdAt: 110, tools: [] }],
  })
  const controller = createController(port, new FakeClock())
  controller.acquire("C")
  await flush()
  assert.equal(controller.snapshot().completeness, "unavailable")

  port.emit({ kind: "revert", sessionID: "C", state: "staged", boundaryID: "a1" })
  controller.refresh()
  await flush()
  assert.equal(controller.snapshot().nodes.find((node) => node.id === "C")?.modelProvenance, "selected")
})

test("TTL 15000ms without a newer success => stale/unknown", async () => {
  const { port, clock, controller } = await started(family(), ["C"])
  port.activeImpl = () => new Promise(() => {})
  clock.advance(LIMITS.activeTtlMs - 1)
  assert.equal(controller.snapshot().activityFreshness, "fresh")
  assert.equal(statuses(controller.snapshot()).C, "running")
  clock.advance(1)
  assert.equal(controller.snapshot().activityFreshness, "stale")
  assert.equal(statuses(controller.snapshot()).C, "unknown")
})

test("R1 pending then R2 acquire: old generation result is never published", async () => {
  const world = [...family(), rec("R2"), rec("K", "R2")]
  const port = new FakePort(world)
  const gate = deferred<SessionRecord>()
  port.getImpl = async (id) => {
    if (id === "C") return gate.promise
    const found = world.find((r) => r.id === id)
    if (!found) throw new Error("missing")
    return found
  }
  const controller = createController(port, new FakeClock())
  const seen: GraphSnapshot[] = []
  controller.subscribe((s) => seen.push(s))
  controller.acquire("C")
  await flush()
  const firstSignal = port.signals[0]
  controller.acquire("K")
  assert.equal(firstSignal?.aborted, true)
  await flush()
  gate.resolve(rec("C", "R"))
  await flush()
  assert.ok(seen.every((s) => s.scope?.rootID !== "R"))
  assert.equal(controller.snapshot().scope?.rootID, "R2")
  assert.deepEqual(controller.snapshot().nodes.map((n) => n.id), ["R2", "K"])
})

test("last lease release: unsubscribe, timers cleared, abort; late sync ignored; release idempotent", async () => {
  const { port, clock, controller, published, release } = await started()
  const sync = deferred<void>()
  port.syncImpl = () => sync.promise
  port.activeImpl = () => new Promise(() => {})
  clock.advance(LIMITS.activeIntervalMs)
  const inflight = port.signals.at(-1)
  assert.equal(inflight?.aborted, false)
  // The sync (and its 5s deadline timer) is still in flight when the last lease goes away.
  controller.observe("C")
  assert.ok(clock.timers.size > 0)
  const second = controller.acquire("C")
  release()
  release()
  assert.equal(port.unsubscribed, 0)
  second()
  assert.equal(port.unsubscribed, 1)
  await flush()
  assert.equal(clock.timers.size, 0)
  assert.equal(inflight?.aborted, true)
  const count = published.length
  sync.resolve()
  await flush()
  clock.advance(60000)
  await flush()
  assert.equal(published.length, count)
  assert.equal(port.listeners.size, 0)
})

test("multiple views on the same root share one poll", async () => {
  const { port, clock, controller } = await started()
  controller.acquire("C")
  controller.acquire("C")
  await flush()
  assert.equal(port.count("active"), 1)
  assert.equal(port.count("get:C"), 1)
  assert.equal(port.count("subscribe"), 1)
  clock.advance(LIMITS.activeIntervalMs)
  await flush()
  assert.equal(port.count("active"), 2)
})

test("polling cadence: active every 5s, membership every 30s", async () => {
  const { port, clock } = await started()
  const reads = port.structureReads()
  for (let i = 0; i < 6; i++) {
    clock.advance(LIMITS.activeIntervalMs)
    await flush()
  }
  assert.equal(port.count("active"), 7)
  assert.equal(port.count("get:C"), 2)
  assert.equal(port.structureReads(), reads * 2)
})

test("known parent child create => dirty, debounced 250ms re-read", async () => {
  const { port, clock, published } = await started()
  const before = port.count("get:C")
  const count = published.length
  port.emit({ kind: "structure", sessionID: "N", parentID: "C", action: "created" })
  clock.advance(LIMITS.debounceMs - 1)
  port.emit({ kind: "structure", sessionID: "N2", parentID: "S", action: "created" })
  clock.advance(LIMITS.debounceMs - 1)
  assert.equal(port.count("get:C"), before)
  clock.advance(1)
  assert.equal(port.count("get:C"), before + 1)
  assert.equal(published.length, count)
})

test("known delete/change => immediately uncertain (unknown + partial), then re-read", async () => {
  const { port, clock, controller } = await started(family(), ["S", "G"])
  port.emit({ kind: "structure", sessionID: "S", action: "deleted" })
  let s = controller.snapshot()
  assert.equal(s.completeness, "partial")
  assert.equal(statuses(s).S, "unknown")
  port.emit({ kind: "structure", sessionID: "G", action: "changed" })
  s = controller.snapshot()
  assert.equal(statuses(s).G, "unknown")
  port.world = port.world.filter((r) => r.id !== "S")
  clock.advance(LIMITS.debounceMs)
  await flush()
  s = controller.snapshot()
  assert.equal(s.completeness, "complete")
  assert.deepEqual(s.nodes.map((n) => n.id), ["R", "C", "G"])
})

test("non-member structural event with an in-scope parent makes scope uncertain and re-reads", async () => {
  const { port, clock, controller } = await started()
  const before = port.count("get:C")
  port.emit({ kind: "structure", sessionID: "N", parentID: "C", action: "changed" })

  assert.equal(controller.snapshot().completeness, "partial")
  assert.deepEqual(statuses(controller.snapshot()), { R: "idle", C: "idle", S: "idle", G: "idle" })
  clock.advance(LIMITS.debounceMs)
  await flush()
  assert.equal(port.count("get:C"), before + 1)
  assert.equal(controller.snapshot().completeness, "complete")
})

test("events for another root never update the display", async () => {
  const { port, clock, published } = await started()
  const count = published.length
  const reads = port.structureReads()
  port.emit({ kind: "structure", sessionID: "Z", parentID: "OTHER", action: "created" })
  port.emit({ kind: "structure", sessionID: "Z", action: "created" })
  port.emit({ kind: "structure", sessionID: "Z", action: "deleted" })
  port.emit({ kind: "execution", sessionID: "Z", state: "started", at: 1 })
  port.emit({ kind: "observation", sessionID: "Z" })
  clock.advance(LIMITS.debounceMs)
  await flush()
  assert.equal(published.length, count)
  assert.equal(port.structureReads(), reads)
})

test("structure change during a fetch is not published as complete", async () => {
  const port = new FakePort(family())
  const gate = deferred<void>()
  port.childrenImpl = async (parent) => {
    if (parent === "R") await gate.promise
    return { records: port.world.filter((r) => r.parentID === parent) }
  }
  const clock = new FakeClock()
  const controller = createController(port, clock)
  const seen: GraphSnapshot[] = []
  controller.subscribe((s) => seen.push(s))
  controller.acquire("C")
  await flush()
  port.emit({ kind: "structure", sessionID: "N", parentID: "S", action: "created" })
  gate.resolve()
  await flush()
  assert.ok(seen.every((s) => s.completeness !== "complete"))
  assert.equal(controller.snapshot().completeness, "partial")
  port.childrenImpl = undefined
  clock.advance(LIMITS.debounceMs)
  await flush()
  assert.equal(controller.snapshot().completeness, "complete")
})

test("server.connected => new generation, active unknown until re-read", async () => {
  const { port, controller } = await started(family(), ["C"])
  const generation = controller.snapshot().scope?.generation ?? 0
  const pending = deferred<ReadonlySet<string>>()
  port.activeImpl = () => pending.promise
  port.emit({ kind: "connected" })
  assert.equal(controller.snapshot().activityFreshness, "unknown")
  await flush()
  assert.equal(controller.snapshot().scope?.generation, generation + 1)
  assert.equal(statuses(controller.snapshot()).C, "unknown")
  pending.resolve(new Set(["C"]))
  await flush()
  assert.equal(statuses(controller.snapshot()).C, "running")
})

test("ticks and refreshes never duplicate an in-flight request of the same kind", async () => {
  const { port, clock, controller } = await started()
  const active = deferred<ReadonlySet<string>>()
  port.activeImpl = () => active.promise
  const membership = deferred<SessionRecord>()
  port.getImpl = () => membership.promise
  controller.refresh()
  controller.refresh()
  clock.advance(LIMITS.activeIntervalMs - 1)
  controller.refresh()
  assert.equal(port.count("active"), 2)
  assert.equal(port.count("get:C"), 2)
  active.resolve(new Set())
  membership.resolve(rec("C", "R"))
  await flush()
  // exactly one coalesced follow-up of each kind
  assert.equal(port.count("active"), 3)
  assert.equal(port.count("get:C"), 3)
})

test("hung active request: deadline 5s ends it, next tick starts only after", async () => {
  const { port, clock, controller } = await started(family(), ["C"])
  port.activeImpl = () => new Promise(() => {})
  clock.advance(LIMITS.activeIntervalMs)
  assert.equal(port.count("active"), 2)
  clock.advance(LIMITS.requestDeadlineMs - 1)
  assert.equal(port.count("active"), 2)
  clock.advance(1)
  await flush()
  assert.notEqual(controller.snapshot().activityFreshness, "fresh")
  assert.equal(port.signals.at(-1)?.aborted, true)
  assert.equal(port.count("active"), 2)
  clock.advance(LIMITS.activeIntervalMs)
  assert.equal(port.count("active"), 3)
})

test("navigation guard: valid selected => proof", async () => {
  const { controller } = await started()
  assert.ok(await controller.canNavigate("G"))
  assert.ok(await controller.canNavigate("R"))
})

test("navigation guard: out of scope / deleted / read fail / parent or project mismatch => false", async () => {
  const { port, controller } = await started([...family(), rec("X")])
  assert.equal(await controller.canNavigate("X"), undefined)
  assert.equal(await controller.canNavigate("NOPE"), undefined)
  port.world = port.world.filter((r) => r.id !== "G")
  assert.equal(await controller.canNavigate("G"), undefined)
  port.world = [...family().filter((r) => r.id !== "G"), rec("G", "S")]
  assert.equal(await controller.canNavigate("G"), undefined)
  port.world = [...family().filter((r) => r.id !== "C"), rec("C", "R", { projectID: "P2" })]
  assert.equal(await controller.canNavigate("G"), undefined)
  port.world = family()
  port.getImpl = async () => {
    throw new Error("fail")
  }
  assert.equal(await controller.canNavigate("C"), undefined)
})

test("navigation guard: generation change while checking => false", async () => {
  const { port, controller } = await started()
  const gate = deferred<SessionRecord>()
  port.getImpl = () => gate.promise
  const result = controller.canNavigate("G")
  port.emit({ kind: "connected" })
  gate.resolve(rec("G", "C"))
  assert.equal(await result, undefined)
})

test("navigation proof is invalidated synchronously by a scoped deletion during ancestor reads", async () => {
  const { port, controller } = await started()
  const gate = deferred<SessionRecord>()
  port.getImpl = async (id) => {
    if (id === "G") return rec("G", "C")
    if (id === "C") return gate.promise
    return rec("R")
  }
  const proof = controller.canNavigate("G")
  await flush()
  port.emit({ kind: "structure", sessionID: "G", action: "deleted" })
  gate.resolve(rec("C", "R"))
  assert.equal(await proof, undefined)
})

test("navigation proof issued before a scoped move is immediately invalid", async () => {
  const { port, controller } = await started()
  const proof = await controller.canNavigate("G")
  assert.ok(proof)
  assert.equal(controller.navigationValid(proof), true)
  port.emit({ kind: "structure", sessionID: "C", action: "changed" })
  assert.equal(controller.navigationValid(proof), false)
})

test("unrelated structure event does not invalidate navigation proof", async () => {
  const { port, controller } = await started()
  const proof = await controller.canNavigate("G")
  assert.ok(proof)
  port.emit({ kind: "structure", sessionID: "Z", parentID: "OTHER", action: "created" })
  port.emit({ kind: "structure", sessionID: "Z", action: "deleted" })
  assert.equal(controller.navigationValid(proof), true)
})

test("a child creation under a verified member invalidates the current navigation proof", async () => {
  const { port, controller } = await started()
  const proof = await controller.canNavigate("G")
  assert.ok(proof)
  port.emit({ kind: "structure", sessionID: "NEW", parentID: "C", action: "created" })
  assert.equal(controller.navigationValid(proof), false)
})

test("a conflicting membership refresh invalidates an already issued navigation proof", async () => {
  const { port, controller } = await started()
  const proof = await controller.canNavigate("G")
  assert.ok(proof)
  port.world = family().filter((record) => record.id !== "G")
  controller.refresh()
  await flush()
  assert.equal(controller.navigationValid(proof), false)
})

test("navigation guard: 5s per read deadline => false", async () => {
  const { port, clock, controller } = await started()
  port.getImpl = () => new Promise(() => {})
  const result = controller.canNavigate("G")
  await flush()
  clock.advance(LIMITS.requestDeadlineMs)
  assert.equal(await result, undefined)
})

test("observe: selected node sync first, max 1 in flight, only the latest queued", async () => {
  const { port, controller } = await started()
  const first = deferred<void>()
  port.syncImpl = () => first.promise
  controller.observe("C")
  controller.observe("S")
  controller.observe("G")
  controller.observe("X")
  assert.deepEqual(port.log.filter((l) => l.startsWith("sync:")), ["sync:C"])
  port.syncImpl = undefined
  first.resolve()
  await flush()
  assert.deepEqual(port.log.filter((l) => l.startsWith("sync:")), ["sync:C", "sync:G"])
})

test("observe: cache sync past its deadline degrades and does not stack new syncs", async () => {
  const world = [rec("R"), rec("C", "R", { busyAt: 100, selectedModel: { providerID: "p", modelID: "sel" } })]
  const { port, clock, controller } = await started(world, ["C"])
  port.cache.set("C", {
    boundaryKnown: true,
    assistants: [{ messageID: "a", model: { providerID: "p", modelID: "obs" }, createdAt: 200, tools: [] }],
  })
  clock.t = 300
  controller.refresh()
  await flush()
  port.emit({ kind: "execution", sessionID: "C", state: "started", at: 100 })
  assert.equal(controller.snapshot().nodes[1]?.modelProvenance, "current-observed")
  const hung = deferred<void>()
  port.syncImpl = () => hung.promise
  controller.observe("C")
  clock.advance(LIMITS.requestDeadlineMs)
  assert.equal(controller.snapshot().nodes[1]?.modelProvenance, "selected")
  controller.observe("C")
  controller.observe("R")
  assert.equal(port.log.filter((l) => l.startsWith("sync:")).length, 1)
  hung.resolve()
  await flush()
  assert.deepEqual(port.log.filter((l) => l.startsWith("sync:")), ["sync:C", "sync:R"])
})

test("optional background jobs stay hidden and cause no job read", async () => {
  const { port, controller } = await started()
  controller.refresh()
  await flush()
  assert.equal("backgroundRunningOwners" in controller.snapshot(), false)
  assert.equal(port.log.some((line) => line.startsWith("jobs:")), false)
  assert.equal(statuses(controller.snapshot()).C, "idle")
})

test("dispose stops everything and later acquire is a no-op", async () => {
  const { port, clock, controller } = await started()
  port.syncImpl = () => new Promise(() => {})
  controller.observe("C")
  controller.dispose()
  assert.equal(clock.timers.size, 0)
  assert.equal(port.unsubscribed, 1)
  await flush()
  assert.equal(clock.timers.size, 0)
  const before = port.log.length
  const release = controller.acquire("C")
  release()
  controller.refresh()
  controller.observe("C")
  assert.equal(await controller.canNavigate("C"), undefined)
  assert.equal(port.log.length, before)
})

test("unavailable scope publishes unavailable, never reusing the previous root", async () => {
  const { port, controller } = await started()
  port.getImpl = async () => {
    throw new Error("gone")
  }
  port.emit({ kind: "connected" })
  await flush()
  const s = controller.snapshot()
  assert.equal(s.completeness, "unavailable")
  assert.equal(s.scope, undefined)
  assert.deepEqual(s.nodes, [])
})

test("shutdown for an unscoped session during the initial load triggers no extra reads", async () => {
  const port = new FakePort(family())
  const gate = deferred<SessionRecord>()
  port.getImpl = async (id) => (id === "C" ? gate.promise : port.world.find((r) => r.id === id)!)
  const controller = createController(port, new FakeClock())
  controller.acquire("C")
  port.emit({ kind: "execution", sessionID: "ELSEWHERE", state: "shutdown", at: 1 })
  gate.resolve(rec("C", "R"))
  await flush()
  assert.equal(port.count("get:C"), 1)
  assert.equal(port.count("active"), 1)
  assert.equal(controller.snapshot().completeness, "complete")
})

test("selected model/agent attributes keep status and completeness; refetch debounced", async () => {
  const { port, clock, controller, published } = await started(family(), ["C"])
  const before = port.count("get:C")
  const count = published.length
  port.emit({ kind: "structure", sessionID: "C", action: "attributes" })
  assert.equal(published.length, count)
  assert.equal(controller.snapshot().completeness, "complete")
  assert.equal(statuses(controller.snapshot()).C, "running")
  clock.advance(LIMITS.debounceMs - 1)
  assert.equal(port.count("get:C"), before)
  clock.advance(1)
  assert.equal(port.count("get:C"), before + 1)
  await flush()
  assert.equal(controller.snapshot().completeness, "complete")
  assert.equal(statuses(controller.snapshot()).C, "running")
})

test("attributes change during an in-flight read is not treated as a structure change", async () => {
  const { port, clock, controller, published } = await started(family(), ["C"])
  const gate = deferred<void>()
  port.childrenImpl = async (parent) => {
    if (parent === "R") await gate.promise
    return { records: port.world.filter((r) => r.parentID === parent) }
  }
  controller.refresh()
  port.emit({ kind: "structure", sessionID: "C", action: "attributes" })
  gate.resolve()
  await flush()
  port.childrenImpl = undefined
  clock.advance(LIMITS.debounceMs)
  await flush()
  assert.ok(published.every((s) => s.completeness !== "partial"))
  assert.equal(statuses(controller.snapshot()).C, "running")
})

test("attributes change for another root is ignored", async () => {
  const { port, clock, published } = await started()
  const reads = port.structureReads()
  const count = published.length
  port.emit({ kind: "structure", sessionID: "ELSEWHERE", action: "attributes" })
  clock.advance(LIMITS.debounceMs)
  await flush()
  assert.equal(port.structureReads(), reads)
  assert.equal(published.length, count)
})
