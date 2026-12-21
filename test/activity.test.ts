import test from "node:test"
import assert from "node:assert/strict"
import { projectGraph } from "../src/activity.ts"
import type {
  AssistantObservation,
  Membership,
  SessionMessages,
  SessionRecord,
  Status,
  ToolObservation,
} from "../src/types.ts"

function rec(id: string, parentID?: string, extra: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    ...(parentID === undefined ? {} : { parentID }),
    projectID: "P1",
    locationKey: "L1",
    ...extra,
  }
}

function membership(records: SessionRecord[], extra: Partial<Membership> = {}): Membership {
  return {
    scope: { generation: 1, rootID: "R", projectID: "P1", rootLocationKey: "L1" },
    records,
    completeness: "complete",
    ...extra,
  }
}

const M1 = { providerID: "p", modelID: "m-old" }
const M2 = { providerID: "p", modelID: "m-new" }
const SEL = { providerID: "p", modelID: "m-selected" }

function tool(id: string, state: ToolObservation["state"], createdAt?: number): ToolObservation {
  return { id, name: `tool-${id}`, state, ...(createdAt === undefined ? {} : { createdAt }) }
}

function assistant(
  messageID: string,
  model: AssistantObservation["model"],
  createdAt: number | undefined,
  tools: ToolObservation[] = [],
): AssistantObservation {
  return { messageID, model, ...(createdAt === undefined ? {} : { createdAt }), tools }
}

function obs(assistants: AssistantObservation[], boundaryKnown = true): SessionMessages {
  return { assistants, boundaryKnown }
}

const family = () => [rec("R"), rec("C", "R"), rec("S", "R"), rec("G", "C")]
const statusOf = (snapshot: ReturnType<typeof projectGraph>) =>
  Object.fromEntries(snapshot.nodes.map((n) => [n.id, n.currentStatus]))

test("fresh snapshot: R,C running, others idle; nodes and edges from membership only", () => {
  const activity = new Map<string, Status>([
    ["R", "running"],
    ["C", "running"],
    ["S", "idle"],
    ["G", "idle"],
    ["X", "running"],
  ])
  const s = projectGraph(membership(family()), activity, "fresh", new Map(), 5000, 4000)
  assert.deepEqual(statusOf(s), { R: "running", C: "running", S: "idle", G: "idle" })
  assert.deepEqual(s.edges, [
    { kind: "session-parent", from: "R", to: "C" },
    { kind: "session-parent", from: "R", to: "S" },
    { kind: "session-parent", from: "C", to: "G" },
  ])
  assert.equal(s.activityFreshness, "fresh")
  assert.equal(s.completeness, "complete")
  assert.equal(s.observedAt, 4000)
  assert.deepEqual(s.scope, { generation: 1, rootID: "R", projectID: "P1", rootLocationKey: "L1" })
  assert.ok(!s.nodes.some((n) => n.id === "X"))
})

test("active not fetched / stale / failed => every status unknown", () => {
  const activity = new Map<string, Status>([
    ["R", "running"],
    ["C", "idle"],
  ])
  for (const freshness of ["unknown", "stale"] as const) {
    const s = projectGraph(membership(family()), activity, freshness, new Map(), 1)
    assert.deepEqual(statusOf(s), { R: "unknown", C: "unknown", S: "unknown", G: "unknown" })
    assert.equal(s.activityFreshness, freshness)
  }
})

test("missing or unknown activity entry stays unknown, never idle", () => {
  const activity = new Map<string, Status>([
    ["R", "running"],
    ["C", "unknown"],
  ])
  const s = projectGraph(membership(family()), activity, "fresh", new Map(), 1)
  assert.deepEqual(statusOf(s), { R: "running", C: "unknown", S: "unknown", G: "unknown" })
})

test("idle and last succeeded are separate; running and past outcome are separate", () => {
  const records = [
    rec("R", undefined, { lastOutcome: "succeeded", busyAt: 100, idleAt: 300 }),
    rec("C", "R", { lastOutcome: "failed", busyAt: 1000, idleAt: 900 }),
  ]
  const activity = new Map<string, Status>([
    ["R", "idle"],
    ["C", "running"],
  ])
  const s = projectGraph(membership(records), activity, "fresh", new Map(), 4000)
  const [r, c] = s.nodes
  assert.equal(r?.currentStatus, "idle")
  assert.equal(r?.lastOutcome, "succeeded")
  assert.equal(c?.currentStatus, "running")
  assert.equal(c?.lastOutcome, "failed")
})

test("elapsed: running busyAt=1000 now=4000 => 3000", () => {
  const s = projectGraph(
    membership([rec("R", undefined, { busyAt: 1000 })]),
    new Map([["R", "running" as Status]]),
    "fresh",
    new Map(),
    4000,
    undefined,
    new Map([["R", 1000]]),
  )
  assert.equal(s.nodes[0]?.elapsedMs, 3000)
  assert.equal(s.nodes[0]?.busyAt, 1000)
})

test("elapsed: missing / future / reversed are undefined", () => {
  const cases: Array<[Partial<SessionRecord>, Status]> = [
    [{}, "running"],
    [{ busyAt: 5000 }, "running"],
    // reversed: idle after busy while running means busyAt belongs to the last run
    [{ busyAt: 1000, idleAt: 2000 }, "running"],
    [{ busyAt: 1000 }, "unknown"],
    [{ busyAt: 2000, idleAt: 1000 }, "idle"],
    [{ busyAt: 1000 }, "idle"],
    [{ busyAt: 1000, idleAt: 6000 }, "idle"],
  ]
  for (const [extra, status] of cases) {
    const s = projectGraph(
      membership([rec("R", undefined, extra)]),
      new Map([["R", status]]),
      "fresh",
      new Map(),
      4000,
    )
    assert.equal(s.nodes[0]?.elapsedMs, undefined, JSON.stringify({ extra, status }))
  }
})

test("elapsed: session timestamps alone do not establish a paired run", () => {
  const s = projectGraph(
    membership([rec("R", undefined, { busyAt: 1000, idleAt: 2500 })]),
    new Map([["R", "idle" as Status]]),
    "fresh",
    new Map(),
    9000,
  )
  assert.equal(s.nodes[0]?.elapsedMs, undefined)
})

test("model: child's assistant after busyAt => current-observed with its tools", () => {
  const records = [rec("R", undefined, { selectedModel: SEL }), rec("C", "R", { selectedModel: SEL, busyAt: 1000 })]
  const observations = new Map([
    ["C", obs([assistant("a1", M1, 500, [tool("t0", "running", 500)]), assistant("a2", M2, 1200, [tool("t1", "running", 1300)])])],
  ])
  const s = projectGraph(
    membership(records),
    new Map<string, Status>([
      ["R", "idle"],
      ["C", "running"],
    ]),
    "fresh",
    observations,
    4000,
    undefined,
    new Map([["C", 1000]]),
  )
  const c = s.nodes.find((n) => n.id === "C")
  assert.equal(c?.modelProvenance, "current-observed")
  assert.deepEqual(c?.observedModel, M2)
  assert.deepEqual(c?.selectedModel, SEL)
  // the past running tool (t0, before busyAt) is never carried into current
  assert.deepEqual(c?.tools.map((t) => t.id), ["t1"])
  const r = s.nodes.find((n) => n.id === "R")
  // the root never inherits the child's model or tools
  assert.equal(r?.observedModel, undefined)
  assert.equal(r?.modelProvenance, "selected")
  assert.deepEqual(r?.tools, [])
})

test("new execution evidence is required again after an active-only observation", () => {
  const records = [rec("C", undefined, { busyAt: 100, selectedModel: SEL })]
  const running = new Map<string, Status>([["C", "running"]])
  const messages = new Map([
    ["C", obs([assistant("a-old", M1, 110, [tool("old", "running", 120)])])],
  ])
  const afterPoll = projectGraph(membership(records), running, "fresh", messages, 500, undefined, new Map())
  assert.equal(afterPoll.nodes[0]?.currentStatus, "running")
  assert.equal(afterPoll.nodes[0]?.modelProvenance, "last-observed")
  assert.deepEqual(afterPoll.nodes[0]?.tools, [])
  assert.equal(afterPoll.nodes[0]?.elapsedMs, undefined)

  messages.set("C", obs([assistant("a-new", M2, 220, [tool("new", "running", 230)])]))
  const afterStart = projectGraph(
    membership(records),
    running,
    "fresh",
    messages,
    500,
    undefined,
    new Map([["C", 200]]),
  )
  assert.equal(afterStart.nodes[0]?.modelProvenance, "current-observed")
  assert.deepEqual(afterStart.nodes[0]?.observedModel, M2)
  assert.deepEqual(afterStart.nodes[0]?.tools.map((item) => item.id), ["new"])
  assert.equal(afterStart.nodes[0]?.elapsedMs, 300)
})

test("model: only past assistants => last-observed, no current tools", () => {
  const records = [rec("C", undefined, { selectedModel: SEL, busyAt: 1000 })]
  const observations = new Map([["C", obs([assistant("a1", M1, 500, [tool("t0", "running", 500)])])]])
  for (const status of ["running", "idle", "unknown"] as Status[]) {
    const s = projectGraph(membership(records), new Map([["C", status]]), "fresh", observations, 4000)
    assert.equal(s.nodes[0]?.modelProvenance, "last-observed", status)
    assert.deepEqual(s.nodes[0]?.observedModel, M1)
    assert.deepEqual(s.nodes[0]?.tools, [])
  }
})

test("model: idle session's latest assistant is last-observed, never current", () => {
  const records = [rec("C", undefined, { busyAt: 1000, idleAt: 3000 })]
  const observations = new Map([["C", obs([assistant("a2", M2, 1200, [tool("t1", "completed", 1300)])])]])
  const s = projectGraph(membership(records), new Map([["C", "idle" as Status]]), "fresh", observations, 4000)
  assert.equal(s.nodes[0]?.modelProvenance, "last-observed")
  assert.deepEqual(s.nodes[0]?.tools, [])
})

test("model: unknown time is never asserted as current", () => {
  const cases: Array<[Partial<SessionRecord>, number | undefined]> = [
    [{}, 1200],
    [{ busyAt: 1000 }, undefined],
    [{ busyAt: 1000, idleAt: 2000 }, 2500],
  ]
  for (const [extra, createdAt] of cases) {
    const s = projectGraph(
      membership([rec("C", undefined, extra)]),
      new Map([["C", "running" as Status]]),
      "fresh",
      new Map([["C", obs([assistant("a", M2, createdAt, [tool("t", "running", createdAt)])])]]),
      4000,
    )
    assert.equal(s.nodes[0]?.modelProvenance, "last-observed", JSON.stringify(extra))
    assert.deepEqual(s.nodes[0]?.tools, [])
  }
})

test("model: unconfirmed revert boundary => selected/unknown, selected is not observed", () => {
  const observations = new Map([
    ["C", obs([assistant("a2", M2, 1200)], false)],
    ["S", obs([assistant("a3", M2, 1200)], false)],
  ])
  const records = [rec("C", undefined, { busyAt: 1000, selectedModel: SEL }), rec("S", "C", { busyAt: 1000 })]
  const s = projectGraph(
    membership(records),
    new Map<string, Status>([
      ["C", "running"],
      ["S", "running"],
    ]),
    "fresh",
    observations,
    4000,
  )
  const [c, sn] = s.nodes
  assert.equal(c?.modelProvenance, "selected")
  assert.equal(c?.observedModel, undefined)
  assert.deepEqual(c?.selectedModel, SEL)
  assert.deepEqual(c?.tools, [])
  assert.equal(sn?.modelProvenance, "unknown")
  assert.equal(sn?.observedModel, undefined)
})

test("model: no observation => selected or unknown", () => {
  const s = projectGraph(
    membership([rec("R", undefined, { selectedModel: SEL }), rec("C", "R")]),
    new Map(),
    "fresh",
    new Map([["C", obs([])]]),
    1,
  )
  assert.equal(s.nodes[0]?.modelProvenance, "selected")
  assert.equal(s.nodes[0]?.observedModel, undefined)
  assert.equal(s.nodes[1]?.modelProvenance, "unknown")
})

test("model: other session's tools never become current", () => {
  const records = [rec("R", undefined, { busyAt: 1000 }), rec("C", "R", { busyAt: 1000 })]
  const s = projectGraph(
    membership(records),
    new Map<string, Status>([
      ["R", "running"],
      ["C", "running"],
    ]),
    "fresh",
    new Map([["R", obs([assistant("a", M2, 1500, [tool("t", "running", 1500)])])]]),
    4000,
  )
  assert.deepEqual(s.nodes[1]?.tools, [])
  assert.equal(s.nodes[1]?.modelProvenance, "unknown")
})

test("location relation distinguishes different and unknown without changing membership", () => {
  const s = projectGraph(
    membership([rec("R", undefined, { locationKey: undefined }), rec("C", "R", { locationKey: undefined })], { completeness: "partial", reason: "LIMIT" }),
    new Map(),
    "unknown",
    new Map(),
    1,
  )
  assert.deepEqual(s.nodes.map((n) => n.locationRelation), ["unknown", "unknown"])
  const known = projectGraph(
    membership([rec("R"), rec("C", "R", { locationKey: "L2" })]),
    new Map(),
    "unknown",
    new Map(),
    1,
  )
  assert.deepEqual(known.nodes.map((n) => n.locationRelation), ["same-directory", "different-directory"])
  assert.equal(s.completeness, "partial")
  assert.equal(s.reason, "LIMIT")
})

test("current tool count and representative names differ from unknown", () => {
  const messages = obs([
    assistant("a", M2, 120, [
      tool("1", "running", 121),
      tool("2", "streaming", 122),
      tool("3", "running", 123),
      tool("4", "running", 124),
      tool("5", "completed", 125),
    ]),
  ])
  const known = projectGraph(
    membership([rec("C", undefined, { busyAt: 100 })]),
    new Map([["C", "running" as Status]]),
    "fresh",
    new Map([["C", messages]]),
    200,
    undefined,
    new Map([["C", 100]]),
  ).nodes[0]
  const unknown = projectGraph(
    membership([rec("C")]),
    new Map([["C", "running" as Status]]),
    "fresh",
    new Map([["C", messages]]),
    200,
  ).nodes[0]
  assert.equal(known?.runningToolCount, 4)
  assert.deepEqual(known?.tools.map((item) => item.id), ["1", "2", "3"])
  assert.equal(unknown?.runningToolCount, undefined)
})

test("unavailable membership projects an empty graph without scope", () => {
  const s = projectGraph({ records: [], completeness: "unavailable", reason: "SCOPE_UNAVAILABLE" }, new Map(), "unknown", new Map(), 1)
  assert.deepEqual(s, {
    nodes: [],
    edges: [],
    completeness: "unavailable",
    activityFreshness: "unknown",
    reason: "SCOPE_UNAVAILABLE",
  })
})

test("projection is pure: inputs untouched, output only contains contract fields", () => {
  const records = [rec("R", undefined, { busyAt: 1000, agent: "build", createdAt: 10, revertMessageID: "m" })]
  const m = membership(records)
  const frozen = JSON.stringify(m)
  const observations = new Map([["R", obs([assistant("a", M2, 1500, [tool("t", "running", 1500)])])]])
  const a = projectGraph(m, new Map([["R", "running" as Status]]), "fresh", observations, 4000)
  const b = projectGraph(m, new Map([["R", "running" as Status]]), "fresh", observations, 4000)
  assert.deepEqual(a, b)
  assert.equal(JSON.stringify(m), frozen)
  assert.deepEqual(Object.keys(a.nodes[0] ?? {}).sort(), [
    "agent",
    "busyAt",
    "createdAt",
    "currentStatus",
    "id",
    "locationRelation",
    "modelProvenance",
    "observedModel",
    "tools",
  ])
})
