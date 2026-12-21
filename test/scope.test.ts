import test from "node:test"
import assert from "node:assert/strict"
import { markPartialPage, resolveMembership, ReadError } from "../src/scope.ts"
import { LIMITS } from "../src/types.ts"
import type { Clock, ReadPort, SessionRecord } from "../src/types.ts"

type ScopePort = Pick<ReadPort, "get" | "children">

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
  advance(ms: number): void {
    this.t += ms
    for (const [id, timer] of [...this.timers]) {
      if (timer.at <= this.t) {
        this.timers.delete(id)
        timer.fn()
      }
    }
  }
}

function rec(id: string, parentID?: string, extra: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    ...(parentID === undefined ? {} : { parentID }),
    projectID: "P1",
    locationKey: "L1",
    ...extra,
  }
}

type Calls = { get: string[]; children: Array<[string, string | undefined]>; signals: AbortSignal[] }

function worldPort(
  world: readonly SessionRecord[],
  overrides: Partial<{
    get: (id: string, signal: AbortSignal) => Promise<SessionRecord>
    children: (
      parent: string,
      cursor: string | undefined,
      signal: AbortSignal,
    ) => Promise<{ records: readonly SessionRecord[]; next?: string }>
  }> = {},
): ScopePort & { calls: Calls } {
  const calls: Calls = { get: [], children: [], signals: [] }
  return {
    calls,
    async get(id, signal) {
      calls.get.push(id)
      calls.signals.push(signal)
      if (overrides.get) return overrides.get(id, signal)
      const found = world.find((r) => r.id === id)
      if (!found) throw new Error("raw-secret not found /home/secret/path")
      return found
    },
    async children(parent, cursor, signal) {
      calls.children.push([parent, cursor])
      calls.signals.push(signal)
      if (overrides.children) return overrides.children(parent, cursor, signal)
      return { records: world.filter((r) => r.parentID === parent) }
    },
  }
}

const ids = (records: readonly SessionRecord[]) => records.map((r) => r.id)
const live = () => new AbortController().signal
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

test("resolves root via parent chain and BFS: R,C,S,G without other root X", async () => {
  const world = [rec("R"), rec("C", "R"), rec("S", "R"), rec("G", "C"), rec("X"), rec("Y", "X")]
  const port = worldPort(world)
  const m = await resolveMembership(port, "C", 7, live(), new FakeClock())
  assert.equal(m.completeness, "complete")
  assert.equal(m.reason, undefined)
  assert.deepEqual(ids(m.records), ["R", "C", "S", "G"])
  assert.deepEqual(m.scope, { generation: 7, rootID: "R", projectID: "P1", rootLocationKey: "L1" })
  assert.deepEqual(port.calls.get, ["C", "R"])
})

test("pages with cursor: exact parentID/cursor calls", async () => {
  const kids = Array.from({ length: 50 }, (_, i) => rec(`K${i}`, "R"))
  const port = worldPort([rec("R")], {
    async children(parent, cursor) {
      if (parent === "R" && cursor === undefined) return { records: kids, next: "cur-2" }
      if (parent === "R" && cursor === "cur-2") return { records: [rec("K50", "R")] }
      return { records: [] }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "complete")
  assert.equal(m.records.length, 52)
  assert.deepEqual(port.calls.children.slice(0, 2), [
    ["R", undefined],
    ["R", "cur-2"],
  ])
  assert.equal(port.calls.children.length, 2 + 51)
})

test("cursor repeat stops paging with CURSOR_LOOP partial", async () => {
  const port = worldPort([rec("R")], {
    async children(parent, cursor) {
      if (parent !== "R") return { records: [] }
      if (cursor === undefined) return { records: [rec("A", "R")], next: "c1" }
      if (cursor === "c1") return { records: [rec("B", "R")], next: "c2" }
      return { records: [], next: "c1" }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "CURSOR_LOOP")
  assert.deepEqual(ids(m.records), ["R", "A", "B"])
  assert.equal(port.calls.children.filter(([p]) => p === "R").length, 3)
})

test("node limit: never more than 250 records", async () => {
  const port = worldPort([rec("R")], {
    async children(parent, cursor) {
      if (parent !== "R") return { records: [] }
      const page = Number(cursor ?? "0")
      const records = Array.from({ length: 50 }, (_, i) => rec(`N${page * 50 + i}`, "R"))
      return { records, next: page < 5 ? String(page + 1) : undefined }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "LIMIT")
  assert.equal(m.records.length, LIMITS.nodes)
})

test("depth limit: depth 17 node excluded, partial LIMIT", async () => {
  const world = [rec("D0")]
  for (let d = 1; d <= 17; d++) world.push(rec(`D${d}`, `D${d - 1}`))
  const m = await resolveMembership(worldPort(world), "D0", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "LIMIT")
  assert.equal(m.records.length, 17)
  assert.ok(!ids(m.records).includes("D17"))
})

test("depth limit within depth 16 is complete", async () => {
  const world = [rec("D0")]
  for (let d = 1; d <= 16; d++) world.push(rec(`D${d}`, `D${d - 1}`))
  const m = await resolveMembership(worldPort(world), "D16", 1, live(), new FakeClock())
  assert.equal(m.completeness, "complete")
  assert.equal(m.records.length, 17)
})

test("requested session deeper than 16 is unavailable LIMIT", async () => {
  const world = [rec("D0")]
  for (let d = 1; d <= 17; d++) world.push(rec(`D${d}`, `D${d - 1}`))
  const m = await resolveMembership(worldPort(world), "D17", 1, live(), new FakeClock())
  assert.equal(m.completeness, "unavailable")
  assert.equal(m.reason, "LIMIT")
  assert.deepEqual(m.records, [])
  assert.equal(m.scope, undefined)
})

test("request budget: never issues the 301st request", async () => {
  let n = 0
  const port = worldPort([rec("R")], {
    async children() {
      n++
      return { records: [], next: `c${n}` }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "LIMIT")
  assert.equal(port.calls.get.length + port.calls.children.length, LIMITS.requests)
})

test("total 20s deadline: stops before next request with TIMEOUT", async () => {
  const clock = new FakeClock()
  let n = 0
  const port = worldPort([rec("R")], {
    async children() {
      clock.t += 4000
      n++
      return { records: [rec(`A${n}`, "R")], next: `c${n}` }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), clock)
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "TIMEOUT")
  assert.equal(port.calls.children.length, 5)
  // The 5th response completes exactly at the 20s deadline and is discarded.
  assert.equal(m.records.length, 5)
})

test("completion after total deadline is ignored", async () => {
  const clock = new FakeClock()
  const port = worldPort([rec("R")], {
    async children() {
      clock.t += 25000
      return { records: [rec("LATE", "R")] }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), clock)
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "TIMEOUT")
  assert.deepEqual(ids(m.records), ["R"])
})

test("per-request 5s deadline aborts the request and ignores late result", async () => {
  const clock = new FakeClock()
  let release: (v: { records: SessionRecord[] }) => void = () => {}
  let seen: AbortSignal | undefined
  const port = worldPort([rec("R"), rec("C", "R")], {
    children(parent, _cursor, signal) {
      if (parent !== "R") return Promise.resolve({ records: [] })
      seen = signal
      return new Promise((resolve) => {
        release = resolve
      })
    },
  })
  const pending = resolveMembership(port, "R", 1, live(), clock)
  for (let i = 0; i < 20 && port.calls.children.length === 0; i++) await flush()
  assert.equal(clock.timers.size, 1)
  assert.equal([...clock.timers.values()][0]!.at, LIMITS.requestDeadlineMs)
  clock.advance(LIMITS.requestDeadlineMs)
  const m = await pending
  release({ records: [rec("C", "R")] })
  assert.equal(seen?.aborted, true)
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "TIMEOUT")
  assert.deepEqual(ids(m.records), ["R"])
  assert.equal(clock.timers.size, 0)
})

test("requested ID mismatch is unavailable", async () => {
  const port = worldPort([], { async get() { return rec("Z") } })
  const m = await resolveMembership(port, "C", 1, live(), new FakeClock())
  assert.equal(m.completeness, "unavailable")
  assert.equal(m.reason, "INCONSISTENT")
  assert.deepEqual(m.records, [])
  assert.equal(m.scope, undefined)
})

test("missing parent chain is unavailable without raw error", async () => {
  const port = worldPort([rec("C", "R")])
  const m = await resolveMembership(port, "C", 1, live(), new FakeClock())
  assert.equal(m.completeness, "unavailable")
  assert.equal(m.reason, "SCOPE_UNAVAILABLE")
  assert.deepEqual(m.records, [])
  assert.equal(m.scope, undefined)
  assert.ok(!JSON.stringify(m).includes("raw-secret"))
})

test("parent chain cycle is unavailable", async () => {
  const m = await resolveMembership(
    worldPort([rec("A", "B"), rec("B", "A")]),
    "A",
    1,
    live(),
    new FakeClock(),
  )
  assert.equal(m.completeness, "unavailable")
  assert.equal(m.reason, "INCONSISTENT")
  assert.deepEqual(m.records, [])
})

test("parent with different project is unavailable", async () => {
  const m = await resolveMembership(
    worldPort([rec("C", "R"), rec("R", undefined, { projectID: "P2" })]),
    "C",
    1,
    live(),
    new FakeClock(),
  )
  assert.equal(m.completeness, "unavailable")
  assert.equal(m.reason, "INCONSISTENT")
  assert.deepEqual(m.records, [])
})

test("ancestor get returning different ID is unavailable", async () => {
  const port = worldPort([], {
    async get(id) {
      return id === "C" ? rec("C", "R") : rec("Q")
    },
  })
  const m = await resolveMembership(port, "C", 1, live(), new FakeClock())
  assert.equal(m.completeness, "unavailable")
  assert.equal(m.reason, "INCONSISTENT")
})

test("child with wrong parentID is excluded, partial", async () => {
  const port = worldPort([rec("R")], {
    async children(parent) {
      if (parent === "R") return { records: [rec("C", "R"), rec("W", "Q"), rec("X")] }
      return { records: [] }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "INCONSISTENT")
  assert.deepEqual(ids(m.records), ["R", "C"])
})

test("duplicate and cyclic children are excluded, partial", async () => {
  const port = worldPort([rec("R")], {
    async children(parent) {
      if (parent === "R") return { records: [rec("C", "R"), rec("C", "R")] }
      if (parent === "C") return { records: [rec("G", "C"), rec("R", "C")] }
      return { records: [] }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "INCONSISTENT")
  assert.deepEqual(ids(m.records), ["R", "C", "G"])
  assert.equal(port.calls.children.filter(([p]) => p === "R").length, 1)
})

test("child of another project is excluded, partial", async () => {
  const world = [rec("R"), rec("C", "R"), rec("O", "R", { projectID: "P2" }), rec("OG", "O")]
  const m = await resolveMembership(worldPort(world), "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "INCONSISTENT")
  assert.deepEqual(ids(m.records), ["R", "C"])
})

test("forked session without parentID is its own root", async () => {
  const world = [rec("ORIG"), rec("F"), rec("FC", "F")]
  const port = worldPort(world)
  const m = await resolveMembership(port, "F", 1, live(), new FakeClock())
  assert.equal(m.completeness, "complete")
  assert.equal(m.scope?.rootID, "F")
  assert.deepEqual(ids(m.records), ["F", "FC"])
  assert.deepEqual(port.calls.get, ["F"])
})

test("cross-location child via explicit parent is kept; same-directory other root excluded", async () => {
  const world = [
    rec("R"),
    rec("W", "R", { locationKey: "L2" }),
    rec("WG", "W", { locationKey: "L2" }),
    rec("X"),
    rec("XC", "X"),
  ]
  const m = await resolveMembership(worldPort(world), "WG", 1, live(), new FakeClock())
  assert.equal(m.completeness, "complete")
  assert.deepEqual(ids(m.records), ["R", "W", "WG"])
  assert.equal(m.scope?.rootLocationKey, "L1")
  assert.equal(m.records.find((r) => r.id === "W")?.locationKey, "L2")
})

test("page error is partial READ_FAILED, other branches continue, no raw error", async () => {
  const world = [rec("R"), rec("C", "R"), rec("S", "R"), rec("G", "C"), rec("SG", "S")]
  const port = worldPort(world, {
    async children(parent) {
      if (parent === "C") throw new Error("raw-secret 500 http://host/api")
      return { records: world.filter((r) => r.parentID === parent) }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "READ_FAILED")
  assert.deepEqual(ids(m.records), ["R", "C", "S", "SG"])
  assert.ok(!JSON.stringify(m).includes("raw-secret"))
})

test("classified ReadError reason is preserved", async () => {
  const port = worldPort([rec("R")], {
    async children() {
      throw new ReadError("INCONSISTENT")
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "INCONSISTENT")
})

test("abort during BFS is partial and stops further requests", async () => {
  const outer = new AbortController()
  const port = worldPort([rec("R"), rec("C", "R"), rec("S", "R")], {
    children(parent, _cursor, signal) {
      if (parent === "R") return Promise.resolve({ records: [rec("C", "R"), rec("S", "R")] })
      outer.abort()
      return new Promise((_, reject) => {
        if (signal.aborted) reject(new Error("raw-secret aborted"))
        signal.addEventListener("abort", () => reject(new Error("raw-secret aborted")))
      })
    },
  })
  const m = await resolveMembership(port, "R", 1, outer.signal, new FakeClock())
  assert.equal(m.completeness, "partial")
  assert.ok(m.reason !== undefined)
  assert.deepEqual(ids(m.records), ["R", "C", "S"])
  assert.equal(port.calls.children.length, 2)
  assert.ok(!JSON.stringify(m).includes("raw-secret"))
})

test("abort before scope is confirmed is unavailable", async () => {
  const outer = new AbortController()
  outer.abort()
  const port = worldPort([rec("R")])
  const m = await resolveMembership(port, "R", 1, outer.signal, new FakeClock())
  assert.equal(m.completeness, "unavailable")
  assert.deepEqual(m.records, [])
  assert.equal(port.calls.get.length, 0)
})

test("not found on root get is unavailable", async () => {
  const m = await resolveMembership(worldPort([]), "NOPE", 1, live(), new FakeClock())
  assert.equal(m.completeness, "unavailable")
  assert.equal(m.reason, "SCOPE_UNAVAILABLE")
})

test("passes a derived abort signal that follows the caller signal", async () => {
  const outer = new AbortController()
  let recorded: AbortSignal | undefined
  const port = worldPort([rec("R")], {
    children(_parent, _cursor, signal) {
      recorded = signal
      return new Promise(() => {})
    },
  })
  const pending = resolveMembership(port, "R", 1, outer.signal, new FakeClock())
  for (let i = 0; i < 20 && recorded === undefined; i++) await flush()
  assert.ok(recorded instanceof AbortSignal)
  assert.notEqual(recorded, outer.signal)
  assert.equal(recorded.aborted, false)
  outer.abort()
  assert.equal(recorded.aborted, true)
  const m = await pending
  assert.equal(m.completeness, "partial")
  assert.equal(port.calls.signals.at(-1), recorded)
})

test("partial page from the port keeps records, paging, and marks INCONSISTENT", async () => {
  const port = worldPort([rec("R")], {
    async children(parent, cursor) {
      if (parent !== "R") return { records: [] }
      if (cursor === undefined) return markPartialPage({ records: [rec("A", "R")], next: "c1" })
      return { records: [rec("B", "R")] }
    },
  })
  const m = await resolveMembership(port, "R", 1, live(), new FakeClock())
  assert.deepEqual(ids(m.records), ["R", "A", "B"])
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "INCONSISTENT")
})
