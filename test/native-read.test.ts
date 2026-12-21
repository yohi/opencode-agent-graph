import test from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin/tui"
import { createScopePort, projectSession } from "../src/native-read.ts"
import { ReadError, isPartialPage, resolveMembership } from "../src/scope.ts"
import type { Clock } from "../src/types.ts"

type Context = Plugin.Context

const SECRET_DIR = "/synthetic/secret-dir"

function rawSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "ses_child",
    parentID: "ses_root",
    projectID: "prj_1",
    agent: "build",
    model: { id: "model-x", providerID: "prov-y", variant: "high" },
    cost: 0,
    tokens: { input: 1, output: 2 },
    outcome: "succeeded",
    time: { created: 1000, updated: 2000, busy: 1500, idle: 1900 },
    title: "secret title",
    subpath: "secret/sub",
    metadata: { note: "secret meta" },
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    revert: { messageID: "msg_9", files: [{ path: "secret" }] },
    location: { directory: SECRET_DIR },
    ...overrides,
  }
}

test("projectSession keeps only contract fields", () => {
  const r = projectSession(rawSession())
  assert.ok(r)
  assert.deepEqual(Object.keys(r).sort(), [
    "agent",
    "busyAt",
    "createdAt",
    "id",
    "idleAt",
    "lastOutcome",
    "locationKey",
    "parentID",
    "projectID",
    "revertMessageID",
    "selectedModel",
  ])
  assert.equal(r.id, "ses_child")
  assert.equal(r.parentID, "ses_root")
  assert.equal(r.projectID, "prj_1")
  assert.equal(r.agent, "build")
  assert.deepEqual(r.selectedModel, { providerID: "prov-y", modelID: "model-x" })
  assert.equal(r.createdAt, 1000)
  assert.equal(r.busyAt, 1500)
  assert.equal(r.idleAt, 1900)
  assert.equal(r.lastOutcome, "succeeded")
  assert.equal(r.revertMessageID, "msg_9")
  const json = JSON.stringify(r)
  for (const secret of ["secret", SECRET_DIR, "title", "permissions"]) {
    assert.ok(!json.includes(secret), secret)
  }
})

test("locationKey is a stable opaque key distinguishing directories", () => {
  const a = projectSession(rawSession())
  const b = projectSession(rawSession({ id: "other" }))
  const c = projectSession(rawSession({ location: { directory: "/synthetic/other-dir" } }))
  assert.ok(a && b && c)
  assert.equal(a.locationKey, b.locationKey)
  assert.notEqual(a.locationKey, c.locationKey)
  assert.ok(a.locationKey.length > 0)
  assert.ok(!a.locationKey.includes("synthetic"))
})

test("fork without parentID projects as root; fork is not a parent", () => {
  const raw = rawSession({ fork: { sessionID: "ses_orig", boundary: { type: "before", messageID: "m" } } })
  delete raw.parentID
  const r = projectSession(raw)
  assert.ok(r)
  assert.equal(r.parentID, undefined)
  assert.ok(!("parentID" in r))
})

test("optional fields are omitted when absent", () => {
  const raw = rawSession({ time: { created: 5, updated: 6 } })
  for (const k of ["parentID", "agent", "model", "outcome", "revert"]) delete raw[k]
  const r = projectSession(raw)
  assert.deepEqual(r, { id: "ses_child", projectID: "prj_1", locationKey: r?.locationKey, createdAt: 5 })
})

test("projectSession rejects invalid input without coercion", () => {
  const bad: unknown[] = [
    undefined,
    null,
    "ses",
    42,
    [],
    rawSession({ id: "" }),
    rawSession({ id: 1 }),
    rawSession({ parentID: null }),
    rawSession({ parentID: "" }),
    rawSession({ parentID: 7 }),
    rawSession({ projectID: undefined }),
    rawSession({ projectID: "" }),
    rawSession({ location: undefined }),
    rawSession({ location: { directory: "" } }),
    rawSession({ location: "dir" }),
    rawSession({ time: undefined }),
    rawSession({ time: { created: "1000" } }),
    rawSession({ time: { created: Number.NaN } }),
    rawSession({ time: { created: 1, busy: "2" } }),
    rawSession({ agent: 3 }),
    rawSession({ agent: "" }),
    rawSession({ model: { id: "m" } }),
    rawSession({ model: { id: 1, providerID: "p" } }),
    rawSession({ outcome: "done" }),
    rawSession({ revert: { messageID: 5 } }),
  ]
  for (const v of bad) assert.equal(projectSession(v), undefined, JSON.stringify(v))
})

type Recorded = { path: string; args: unknown[] }

function fakeContext(handlers: {
  get?: (input: unknown, options: unknown) => Promise<unknown>
  list?: (input: unknown, options: unknown) => Promise<unknown>
}): { context: Context; accessed: string[]; calls: Recorded[] } {
  const accessed: string[] = []
  const calls: Recorded[] = []
  const session = {
    get: (input: unknown, options: unknown) => {
      calls.push({ path: "session.get", args: [input, options] })
      return handlers.get ? handlers.get(input, options) : Promise.reject(new Error("no get"))
    },
    list: (input: unknown, options: unknown) => {
      calls.push({ path: "session.list", args: [input, options] })
      return handlers.list ? handlers.list(input, options) : Promise.reject(new Error("no list"))
    },
  }
  const track = <T extends object>(prefix: string, target: T): T =>
    new Proxy(target, {
      get(t, key, receiver) {
        accessed.push(`${prefix}${String(key)}`)
        return Reflect.get(t, key, receiver)
      },
    })
  const client = track("client.", { session: track("client.session.", session) })
  const context = track("context.", { client }) as unknown as Context
  return { context, accessed, calls }
}

test("adapter get calls only client.session.get with signal and projects result", async () => {
  const { context, accessed, calls } = fakeContext({ get: async () => rawSession() })
  const port = createScopePort(context)
  const signal = new AbortController().signal
  const r = await port.get("ses_child", signal)
  assert.equal(r.id, "ses_child")
  assert.deepEqual(calls, [{ path: "session.get", args: [{ sessionID: "ses_child" }, { signal }] }])
  assert.deepEqual(
    [...new Set(accessed)].sort(),
    ["client.session.get", "client.session", "context.client"].sort(),
  )
})

test("adapter list uses parentID + limit 50, then the public cursor", async () => {
  const pages: Record<string, unknown> = {
    first: { data: [rawSession({ id: "a" })], cursor: { previous: null, next: "nxt" } },
    nxt: { data: [rawSession({ id: "b" })], cursor: { next: null } },
  }
  const { context, accessed, calls } = fakeContext({
    list: async (input) => pages[(input as { cursor?: string }).cursor ?? "first"],
  })
  const port = createScopePort(context)
  const signal = new AbortController().signal
  const p1 = await port.children("ses_root", undefined, signal)
  assert.deepEqual(p1.records.map((r) => r.id), ["a"])
  assert.equal(p1.next, "nxt")
  const p2 = await port.children("ses_root", "nxt", signal)
  assert.deepEqual(p2.records.map((r) => r.id), ["b"])
  assert.equal(p2.next, undefined)
  assert.ok(!("next" in p2))
  assert.deepEqual(calls, [
    { path: "session.list", args: [{ parentID: "ses_root", limit: 50 }, { signal }] },
    { path: "session.list", args: [{ parentID: "ses_root", limit: 50, cursor: "nxt" }, { signal }] },
  ])
  assert.deepEqual(
    [...new Set(accessed)].sort(),
    ["client.session.list", "client.session", "context.client"].sort(),
  )
  assert.ok(!JSON.stringify(p1).includes("secret"))
})

test("adapter rejects invalid session shapes with a classified error", async () => {
  const { context } = fakeContext({ get: async () => ({ id: "x" }) })
  await assert.rejects(
    createScopePort(context).get("x", new AbortController().signal),
    (e: unknown) => e instanceof ReadError && e.reason === "INCONSISTENT",
  )
})

test("adapter rejects invalid pages with a classified error", async () => {
  const invalidPages: unknown[] = [
    undefined,
    { data: "nope", cursor: {} },
    { data: [], cursor: undefined },
    { data: [], cursor: { next: 5 } },
    { data: [], cursor: { next: "" } },
  ]
  for (const page of invalidPages) {
    const { context } = fakeContext({ list: async () => page })
    await assert.rejects(
      createScopePort(context).children("p", undefined, new AbortController().signal),
      (e: unknown) => e instanceof ReadError && e.reason === "INCONSISTENT",
      JSON.stringify(page),
    )
  }
})

test("adapter propagates transport errors (classified later as READ_FAILED)", async () => {
  const { context } = fakeContext({ get: async () => Promise.reject(new Error("raw")) })
  await assert.rejects(createScopePort(context).get("x", new AbortController().signal))
})

test("adapter skips invalid items, keeps valid siblings and next, flags the page", async () => {
  const { context } = fakeContext({
    list: async () => ({
      data: [rawSession({ id: "a" }), rawSession({ id: "bad", agent: "" }), rawSession({ id: "b" })],
      cursor: { next: "nxt" },
    }),
  })
  const page = await createScopePort(context).children("ses_root", undefined, new AbortController().signal)
  assert.deepEqual(page.records.map((r) => r.id), ["a", "b"])
  assert.equal(page.next, "nxt")
  assert.equal(isPartialPage(page), true)
})

test("regression: invalid child excludes only itself; siblings and next page kept", async () => {
  const root = rawSession({ id: "R", parentID: undefined })
  delete root.parentID
  const pages: Record<string, unknown> = {
    R: {
      data: [
        rawSession({ id: "A", parentID: "R" }),
        rawSession({ id: "BAD1", parentID: null }),
        rawSession({ id: "BAD2", parentID: "R", outcome: "unknown" }),
        rawSession({ id: "B", parentID: "R" }),
      ],
      cursor: { next: "p2" },
    },
    "R|p2": { data: [rawSession({ id: "C", parentID: "R" })], cursor: { next: null } },
    A: { data: [rawSession({ id: "AG", parentID: "A" })], cursor: {} },
  }
  const { context } = fakeContext({
    get: async (input) => ((input as { sessionID: string }).sessionID === "R" ? root : undefined),
    list: async (input) => {
      const { parentID, cursor } = input as { parentID: string; cursor?: string }
      return pages[cursor ? `${parentID}|${cursor}` : parentID] ?? { data: [], cursor: {} }
    },
  })
  const clock: Clock = { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} }
  const m = await resolveMembership(createScopePort(context), "R", 1, new AbortController().signal, clock)
  assert.deepEqual(m.records.map((r) => r.id), ["R", "A", "B", "C", "AG"])
  assert.equal(m.completeness, "partial")
  assert.equal(m.reason, "INCONSISTENT")
})
