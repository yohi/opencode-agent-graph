import test from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin/tui"
import { createReadPort, createScopePort, projectSession } from "../src/native-read.ts"
import { ReadError, isPartialPage, resolveMembership } from "../src/scope.ts"
import type { Clock } from "../src/types.ts"

type Context = Plugin.Context

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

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
  assert.ok(a.locationKey!.length > 0)
  assert.ok(!a.locationKey!.includes("synthetic"))
})

test("missing location is retained as unknown and workspace identity is not used", () => {
  const missing = projectSession(rawSession({ location: undefined }))
  const a = projectSession(rawSession({ location: { directory: "/same", workspaceID: "work-a" } }))
  const b = projectSession(rawSession({ location: { directory: "/same", workspaceID: "work-b" } }))
  assert.ok(missing && a && b)
  assert.ok(a.locationKey && b.locationKey)
  assert.equal(missing.locationKey, undefined)
  assert.equal(a.locationKey, b.locationKey)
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

// ---------------------------------------------------------------------------
// createReadPort: full read adapter over the public TUI context
// ---------------------------------------------------------------------------

const SECRET = "SECRET-RAW"

type ReadHandlers = {
  get?: (input: unknown, options: unknown) => Promise<unknown>
  list?: (input: unknown, options: unknown) => Promise<unknown>
  active?: (options: unknown) => Promise<unknown>
  messages?: (sessionID: string) => unknown
  sync?: (sessionID: string) => Promise<void>
  job?: { list?: (sessionID: string) => unknown } | undefined
}

/**
 * Deep spy context. Every property access is recorded; write/prompt style functions exist
 * so that a stray call would be observable, and calling any of them fails the test.
 */
function readContext(handlers: ReadHandlers = {}) {
  const accessed = new Set<string>()
  const calls: Recorded[] = []
  const forbidden: string[] = []
  let listener: ((event: { details: unknown }) => void) | undefined
  let unsubscribed = 0
  const deny = (path: string) => (..._args: unknown[]) => {
    forbidden.push(path)
    throw new Error(`forbidden ${path}`)
  }
  const call =
    <A extends unknown[], R>(path: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      calls.push({ path, args })
      return fn(...args)
    }
  const raw = {
    client: {
      session: {
        get: call("client.session.get", (i: unknown, o: unknown) => handlers.get?.(i, o) ?? Promise.reject(new Error("no get"))),
        list: call("client.session.list", (i: unknown, o: unknown) => handlers.list?.(i, o) ?? Promise.reject(new Error("no list"))),
        active: call("client.session.active", (o: unknown) => handlers.active?.(o) ?? Promise.resolve({})),
        prompt: deny("client.session.prompt"),
        create: deny("client.session.create"),
        remove: deny("client.session.remove"),
        update: deny("client.session.update"),
        command: deny("client.session.command"),
        shell: deny("client.session.shell"),
        fork: deny("client.session.fork"),
      },
    },
    data: {
      listen: call("data.listen", (fn: (event: { details: unknown }) => void) => {
        listener = fn
        return () => {
          unsubscribed++
          listener = undefined
        }
      }),
      on: deny("data.on"),
      session: {
        get: deny("data.session.get"),
        status: deny("data.session.status"),
        sync: deny("data.session.sync"),
        message: {
          list: call("data.session.message.list", (id: string) => (handlers.messages ? handlers.messages(id) : [])),
          sync: call("data.session.message.sync", (id: string) => handlers.sync?.(id) ?? Promise.resolve()),
          invalidate: deny("data.session.message.invalidate"),
        },
      },
      ...("job" in handlers
        ? handlers.job === undefined
          ? {}
          : { job: { list: call("data.job.list", (id: string) => handlers.job?.list?.(id)) } }
        : { job: { list: call("data.job.list", () => []) } }),
    },
    ui: { router: { navigate: deny("ui.router.navigate") } },
  }
  const track = (prefix: string, target: object): object =>
    new Proxy(target, {
      get(t, key, receiver) {
        const path = `${prefix}${String(key)}`
        accessed.add(path)
        const value = Reflect.get(t, key, receiver)
        return typeof value === "object" && value !== null ? track(`${path}.`, value) : value
      },
    })
  const context = track("", raw) as unknown as Context
  return {
    context,
    accessed,
    calls,
    forbidden,
    emit(details: unknown) {
      listener?.({ details })
    },
    get unsubscribed() {
      return unsubscribed
    },
  }
}

const ALLOWED_PATHS = new Set([
  "client",
  "client.session",
  "client.session.get",
  "client.session.list",
  "client.session.active",
  "data",
  "data.listen",
  "data.session",
  "data.session.message",
  "data.session.message.list",
  "data.session.message.sync",
])

function assertOnlyAllowed(spy: ReturnType<typeof readContext>) {
  const extra = [...spy.accessed].filter((p) => !ALLOWED_PATHS.has(p))
  assert.deepEqual(extra, [])
  assert.deepEqual(spy.forbidden, [])
}

const rawRoot = () => {
  const r = rawSession({ id: "R" })
  delete r.parentID
  delete r.revert
  return r
}

function rawAssistant(id: string, created: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { id: "model-a", providerID: "prov", variant: "high" },
    time: { created, completed: created + 5, firstToken: created + 1 },
    cost: 1,
    metadata: { secret: SECRET },
    content: [
      { type: "text", text: `${SECRET} text` },
      { type: "reasoning", text: `${SECRET} Reasoning` },
      {
        type: "tool",
        id: `tool-${id}`,
        name: "edit",
        state: { status: "running", input: { path: SECRET }, metadata: { description: SECRET } },
        time: { created: created + 2, ran: created + 3 },
      },
      {
        type: "tool",
        id: `done-${id}`,
        name: "read",
        state: {
          status: "completed",
          input: { args: SECRET },
          content: [{ type: "text", text: `${SECRET} result` }],
        },
        time: { created: created + 2, completed: created + 4 },
      },
    ],
    ...extra,
  }
}

const rawUser = (id: string) => ({ id, type: "user", text: `${SECRET} prompt`, time: { created: 1 } })

test("read port active: Object.keys of the public active map as a Set, with signal", async () => {
  const spy = readContext({ active: async () => ({ A: { type: "running" }, B: { type: "running" } }) })
  const port = createReadPort(spy.context)
  const signal = new AbortController().signal
  const set = await port.active(signal)
  assert.deepEqual([...set].sort(), ["A", "B"])
  assert.deepEqual(spy.calls, [{ path: "client.session.active", args: [{ signal }] }])
  assertOnlyAllowed(spy)
})

test("read port active: malformed response is a classified INCONSISTENT error", async () => {
  const bad: unknown[] = [undefined, null, [], "x", { A: "running" }, { A: { type: "idle" } }, { "": { type: "running" } }]
  for (const value of bad) {
    const spy = readContext({ active: async () => value })
    await assert.rejects(
      createReadPort(spy.context).active(new AbortController().signal),
      (e: unknown) => e instanceof ReadError && e.reason === "INCONSISTENT",
      JSON.stringify(value),
    )
  }
})

test("read port messages: only assistant model/time and tool name/id/state/time", async () => {
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => [rawUser("u1"), rawAssistant("a1", 100), { id: "i1", type: "idle", outcome: "succeeded", time: { created: 200 } }],
  })
  const port = createReadPort(spy.context)
  await port.get("R", new AbortController().signal)
  const m = port.messages("R")
  assert.deepEqual(m, {
    boundaryKnown: true,
    assistants: [
      {
        messageID: "a1",
        model: { providerID: "prov", modelID: "model-a" },
        agent: "build",
        createdAt: 100,
        completedAt: 105,
        tools: [
          { id: "tool-a1", name: "edit", state: "running", createdAt: 102 },
          { id: "done-a1", name: "read", state: "completed", createdAt: 102, completedAt: 104 },
        ],
      },
    ],
  })
  const json = JSON.stringify(m)
  for (const secret of [SECRET, "prompt", "Reasoning", "description", "args", "result", "variant"]) {
    assert.ok(!json.includes(secret), secret)
  }
  assertOnlyAllowed(spy)
})

test("read port messages: revert boundary from the projected record limits observations", async () => {
  const withRevert = rawSession({ id: "C", revert: { messageID: "a2", files: [{ path: SECRET }] } })
  const spy = readContext({
    get: async () => withRevert,
    messages: () => [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)],
  })
  const port = createReadPort(spy.context)
  await port.get("C", new AbortController().signal)
  const m = port.messages("C")
  assert.equal(m.boundaryKnown, true)
  assert.deepEqual(m.assistants.map((a) => a.messageID), ["a1"])
})

test("read port messages: boundary unknown when revert target is missing, session unseen, or revert changed", async () => {
  const withRevert = rawSession({ id: "C", revert: { messageID: "gone" } })
  const spy = readContext({
    get: async (input) => ((input as { sessionID: string }).sessionID === "C" ? withRevert : rawRoot()),
    messages: () => [rawAssistant("a1", 100)],
  })
  const port = createReadPort(spy.context)
  const unsubscribe = port.subscribe(() => {})
  assert.deepEqual(port.messages("C"), { assistants: [], boundaryKnown: false })
  await port.get("C", new AbortController().signal)
  assert.deepEqual(port.messages("C"), { assistants: [], boundaryKnown: false })
  await port.get("R", new AbortController().signal)
  assert.equal(port.messages("R").boundaryKnown, true)
  spy.emit({ id: "e", created: 5, type: "session.revert.staged", data: { sessionID: "R", revert: { messageID: "a1" } } })
  assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false })
  unsubscribe()
})

test("revert stages invalidate late reads and require a post-boundary sync before projection", async () => {
  const late = deferred<unknown>()
  const current = rawSession({ id: "R", revert: { messageID: "a2" } })
  const spy = readContext({
    get: async () => late.promise,
    messages: () => [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)],
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  const oldRead = port.get("R", new AbortController().signal)
  spy.emit({ id: "e1", type: "session.revert.staged", data: { sessionID: "R", revert: { messageID: "a2" } } })
  late.resolve(current)
  await oldRead
  assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false })

  const latePage = deferred<unknown>()
  const listSpy = readContext({ list: async () => latePage.promise })
  const listPort = createReadPort(listSpy.context)
  listPort.subscribe(() => {})
  const oldList = listPort.children("R", undefined, new AbortController().signal)
  listSpy.emit({ id: "e-list", type: "session.revert.staged", data: { sessionID: "C", revert: { messageID: "a2" } } })
  latePage.resolve({ data: [rawSession({ id: "C", parentID: "R", revert: { messageID: "a2" } })], cursor: {} })
  await oldList
  assert.deepEqual(listPort.messages("C"), { assistants: [], boundaryKnown: false })

  const syncGate = deferred<void>()
  let postCommit: unknown = current
  spy.calls.length = 0
  const syncContext = readContext({
    get: async () => postCommit,
    messages: () => [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)],
    sync: () => syncGate.promise,
  })
  const syncedPort = createReadPort(syncContext.context)
  syncedPort.subscribe(() => {})
  await syncedPort.get("R", new AbortController().signal)
  syncedPort.messages("R")
  const sync = syncedPort.syncMessages("R")
  syncContext.emit({ id: "e2", type: "session.revert.committed", data: { sessionID: "R", to: "a2" } })
  postCommit = rawSession({ id: "R" })
  delete (postCommit as Record<string, unknown>).revert
  syncGate.resolve()
  await sync
  assert.deepEqual(syncedPort.messages("R"), { assistants: [], boundaryKnown: false })

  await syncedPort.get("R", new AbortController().signal)
  await syncedPort.syncMessages("R")
  assert.deepEqual(syncedPort.messages("R"), { assistants: [], boundaryKnown: false })
})

test("committed revert requires transcript truncation evidence, not a resolved cache sync", async () => {
  const staleTranscript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)]
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => staleTranscript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})

  // The public session read is an already-resolved Host fixture, not proof that
  // the message cache has advanced past the committed boundary.
  await port.get("R", new AbortController().signal)
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1", "a2", "a3"])
  spy.emit({
    id: "commit",
    type: "session.revert.committed",
    data: { sessionID: "R", to: "a2" },
  })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")

  assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false })
  assert.deepEqual(
    spy.calls.map((call) => call.path).filter((path) => path !== "data.listen" && path !== "data.session.message.list"),
    ["client.session.get", "client.session.get", "data.session.message.sync"],
  )

  // Once the public cache shows the transcript ending immediately before the
  // committed target, the same existing sync path can safely expose it.
  let committedTranscript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)]
  const coherent = readContext({
    get: async () => rawRoot(),
    messages: () => committedTranscript,
    sync: async () => {},
  })
  const coherentPort = createReadPort(coherent.context)
  coherentPort.subscribe(() => {})
  await coherentPort.get("R", new AbortController().signal)
  assert.deepEqual(coherentPort.messages("R").assistants.map((item) => item.messageID), ["a1", "a2", "a3"])
  // The public Host cache applies the committed truncation before notifying listeners.
  committedTranscript = [rawAssistant("a1", 100)]
  coherent.emit({
    id: "commit",
    type: "session.revert.committed",
    data: { sessionID: "R", to: "a2" },
  })
  await coherentPort.get("R", new AbortController().signal)
  await coherentPort.syncMessages("R")
  assert.deepEqual(coherentPort.messages("R").assistants.map((item) => item.messageID), ["a1"])
})

test("committed revert exposes verified normal appends but rejects a returning old cache", async () => {
  let transcript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)]
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)
  port.messages("R")

  transcript = [rawAssistant("a1", 100)]
  spy.emit({ id: "commit", type: "session.revert.committed", data: { sessionID: "R", to: "a2" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1"])

  transcript = [rawAssistant("a1", 100), rawAssistant("a4", 400)]
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1", "a4"])

  transcript = [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)]
  assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false })

  transcript = [rawAssistant("a1", 100), rawAssistant("a4", 400)]
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1", "a4"])
})

test("committed revert accepts an append before the first post-commit observation", async () => {
  let transcript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)]
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)
  port.messages("R")

  transcript = [rawAssistant("a1", 100), rawAssistant("a4", 400)]
  spy.emit({ id: "commit", type: "session.revert.committed", data: { sessionID: "R", to: "a2" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1", "a4"])

  transcript = [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)]
  assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false })

  transcript = [rawAssistant("a1", 100), rawAssistant("a4", 400), rawAssistant("a5", 500)]
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1", "a4", "a5"])
})

test("committed revert records verified transcripts for a later commit", async () => {
  let transcript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200)]
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)
  port.messages("R")

  transcript = [rawAssistant("a1", 100)]
  spy.emit({ id: "commit-1", type: "session.revert.committed", data: { sessionID: "R", to: "a2" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1"])

  transcript = [rawAssistant("a1", 100), rawAssistant("a3", 300)]
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1", "a3"])
  transcript = [rawAssistant("a1", 100)]
  spy.emit({ id: "commit-2", type: "session.revert.committed", data: { sessionID: "R", to: "a3" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a1"])
})

test("committed revert accepts appends after the ordered transcript window slides", async () => {
  const transcriptIDs = Array.from({ length: 252 }, (_, index) => `a${index}`)
  let transcript: unknown = transcriptIDs.map((id, index) => rawAssistant(id, index))
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)
  port.messages("R")

  transcript = transcriptIDs.slice(0, 251).map((id, index) => rawAssistant(id, index))
  spy.emit({ id: "commit", type: "session.revert.committed", data: { sessionID: "R", to: "a251" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")
  assert.equal(port.messages("R").boundaryKnown, true)

  transcript = [...transcriptIDs.slice(0, 251), "a252"].map((id, index) => rawAssistant(id, index))
  assert.equal(port.messages("R").boundaryKnown, true)
})

test("committed revert accepts append across the known transcript window boundary", async () => {
  const transcriptIDs = Array.from({ length: 251 }, (_, index) => `a${index}`)
  let transcript: unknown = transcriptIDs.map((id, index) => rawAssistant(id, index))
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)
  port.messages("R")

  transcript = transcriptIDs.slice(0, 250).map((id, index) => rawAssistant(id, index))
  spy.emit({ id: "commit", type: "session.revert.committed", data: { sessionID: "R", to: "a250" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")
  assert.equal(port.messages("R").boundaryKnown, true)

  transcript = [...transcriptIDs.slice(0, 250), "a251"].map((id, index) => rawAssistant(id, index))
  assert.equal(port.messages("R").boundaryKnown, true)
})

test("committed revert accepts a normal append after truncating the transcript to empty", async () => {
  let transcript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200)]
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)
  port.messages("R")

  transcript = []
  spy.emit({ id: "commit", type: "session.revert.committed", data: { sessionID: "R", to: "a1" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")
  assert.deepEqual(port.messages("R").assistants, [])

  transcript = [rawAssistant("a3", 300)]
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a3"])
})

test("committed revert to the first message accepts an append before the first post-commit observation", async () => {
  let transcript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)]
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)
  port.messages("R")

  transcript = [rawAssistant("a4", 400)]
  spy.emit({ id: "commit", type: "session.revert.committed", data: { sessionID: "R", to: "a1" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")
  assert.deepEqual(port.messages("R").assistants.map((item) => item.messageID), ["a4"])

  transcript = [rawAssistant("a1", 100), rawAssistant("a2", 200), rawAssistant("a3", 300)]
  assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false })
})

test("committed revert stays unknown when bounded commit evidence is evicted", async () => {
  const evictedID = "R0"
  let transcript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200)]
  const spy = readContext({
    get: async (input) => {
      const record = rawSession({ id: (input as { sessionID: string }).sessionID })
      delete record.revert
      return record
    },
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})

  for (let i = 0; i <= 1000; i++) {
    const id = `R${i}`
    transcript = [rawAssistant("a1", 100), rawAssistant("a2", 200)]
    await port.get(id, new AbortController().signal)
    port.messages(id)
    spy.emit({ id: `commit-${i}`, type: "session.revert.committed", data: { sessionID: id, to: "a2" } })
  }

  transcript = [rawAssistant("a1", 100)]
  await port.get(evictedID, new AbortController().signal)
  await port.syncMessages(evictedID)
  assert.deepEqual(port.messages(evictedID), { assistants: [], boundaryKnown: false })

  const retainedID = "R1000"
  await port.get(retainedID, new AbortController().signal)
  await port.syncMessages(retainedID)
  assert.deepEqual(port.messages(retainedID).assistants.map((item) => item.messageID), ["a1"])
})

test("clearing a revert does not discard unverified committed-boundary evidence", async () => {
  const transcript: unknown = [rawAssistant("a1", 100), rawAssistant("a2", 200)]
  const spy = readContext({
    get: async () => rawRoot(),
    messages: () => transcript,
    sync: async () => {},
  })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)

  // No transcript was observed before commit, so its boundary cannot be verified.
  spy.emit({ id: "commit", type: "session.revert.committed", data: { sessionID: "R", to: "a2" } })
  spy.emit({ id: "clear", type: "session.revert.cleared", data: { sessionID: "R" } })
  await port.get("R", new AbortController().signal)
  await port.syncMessages("R")

  assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false })
})

test("read port messages: children pages also record revert boundaries", async () => {
  const spy = readContext({
    list: async () => ({ data: [rawSession({ id: "C", parentID: "R", revert: undefined })], cursor: {} }),
    messages: () => [rawAssistant("a1", 100)],
  })
  const port = createReadPort(spy.context)
  await port.children("R", undefined, new AbortController().signal)
  assert.equal(port.messages("C").boundaryKnown, true)
  assert.equal(port.messages("C").assistants.length, 1)
})

test("read port messages: malformed assistant or throwing cache yields boundary unknown", async () => {
  const malformed: unknown[] = [
    rawAssistant("a", 1, { model: { id: "m" } }),
    rawAssistant("a", 1, { time: { created: "1" } }),
    rawAssistant("a", 1, { content: [{ type: "tool", id: "t", name: "x", state: { status: "weird" }, time: { created: 1 } }] }),
    rawAssistant("a", 1, { content: [{ type: "tool", id: "", name: "x", state: { status: "running" }, time: { created: 1 } }] }),
    rawAssistant("a", 1, { id: "" }),
    "not-a-message",
  ]
  for (const item of malformed) {
    const spy = readContext({ get: async () => rawRoot(), messages: () => [item] })
    const port = createReadPort(spy.context)
    await port.get("R", new AbortController().signal)
    assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false }, JSON.stringify(item))
  }
  const throwing = readContext({
    get: async () => rawRoot(),
    messages: () => {
      throw new Error(SECRET)
    },
  })
  const port = createReadPort(throwing.context)
  await port.get("R", new AbortController().signal)
  assert.deepEqual(port.messages("R"), { assistants: [], boundaryKnown: false })
})

test("read port syncMessages delegates to the public message cache sync only", async () => {
  const spy = readContext()
  await createReadPort(spy.context).syncMessages("C")
  assert.deepEqual(spy.calls, [{ path: "data.session.message.sync", args: ["C"] }])
  assertOnlyAllowed(spy)
})

test("optional Job cache is not queried", async () => {
  const spy = readContext({ job: { list: () => { throw new Error(SECRET) } }, get: async () => rawRoot() })
  const port = createReadPort(spy.context)
  await port.get("R", new AbortController().signal)
  port.messages("R")
  assert.ok(!spy.accessed.has("data.job"))
  assert.ok(!spy.accessed.has("data.job.list"))
  assertOnlyAllowed(spy)
})

test("read port subscribe: strict mapping of public events to ReadEvents", () => {
  const spy = readContext()
  const port = createReadPort(spy.context)
  const events: unknown[] = []
  const unsubscribe = port.subscribe((e) => events.push(e))
  const base = { id: "evt", created: 700, durable: { aggregateID: "x", seq: 1, version: 1 } }
  const emit = (type: string, data: Record<string, unknown>) => spy.emit({ ...base, type, data })
  spy.emit({ id: "c", type: "server.connected", data: {} })
  emit("session.created", { sessionID: "C", parentID: "R", projectID: "P", title: SECRET, slug: "s", location: { directory: SECRET } })
  emit("session.created", { sessionID: "X", projectID: "P", slug: "s", location: { directory: "/d" } })
  emit("session.deleted", { sessionID: "C" })
  emit("session.moved", { sessionID: "C", projectID: "P", location: { directory: SECRET } })
  emit("session.agent.selected", { sessionID: "C", agent: "plan" })
  emit("session.model.selected", { sessionID: "C", model: { id: "m", providerID: "p" } })
  emit("session.revert.cleared", { sessionID: "C" })
  emit("session.revert.committed", { sessionID: "C", to: "a1" })
  emit("session.execution.started", { sessionID: "C" })
  emit("session.execution.succeeded", { sessionID: "C" })
  emit("session.execution.failed", { sessionID: "C", error: { message: SECRET } })
  emit("session.execution.interrupted", { sessionID: "C", reason: "user" })
  emit("session.execution.interrupted", { sessionID: "C", reason: "shutdown" })
  emit("session.step.started", { sessionID: "C", assistantMessageID: "a", agent: "b", model: { id: "m", providerID: "p" }, started: 1 })
  emit("session.tool.called", { sessionID: "C", assistantMessageID: "a", id: "t", input: { args: SECRET }, executed: true })
  emit("session.tool.success", { sessionID: "C", assistantMessageID: "a", id: "t", content: [{ type: "text", text: SECRET }], executed: true })
  assert.deepEqual(events, [
    { kind: "connected" },
    { kind: "structure", sessionID: "C", parentID: "R", action: "created" },
    { kind: "structure", sessionID: "X", action: "created" },
    { kind: "structure", sessionID: "C", action: "deleted" },
    { kind: "structure", sessionID: "C", action: "changed" },
    { kind: "structure", sessionID: "C", action: "attributes" },
    { kind: "structure", sessionID: "C", action: "attributes" },
    { kind: "revert", sessionID: "C", state: "cleared" },
    { kind: "revert", sessionID: "C", state: "committed", boundaryID: "a1" },
    { kind: "execution", sessionID: "C", state: "started", at: 700 },
    { kind: "execution", sessionID: "C", state: "succeeded", at: 700 },
    { kind: "execution", sessionID: "C", state: "failed", at: 700 },
    { kind: "execution", sessionID: "C", state: "interrupted", at: 700 },
    { kind: "execution", sessionID: "C", state: "shutdown", at: 700 },
    { kind: "observation", sessionID: "C" },
    { kind: "observation", sessionID: "C" },
    { kind: "observation", sessionID: "C" },
  ])
  assert.ok(!JSON.stringify(events).includes(SECRET))
  unsubscribe()
  assert.equal(spy.unsubscribed, 1)
  emit("session.deleted", { sessionID: "C" })
  assert.equal(events.length, 17)
  assertOnlyAllowed(spy)
})

test("read port subscribe: unknown or malformed envelopes are ignored", () => {
  const spy = readContext()
  const events: unknown[] = []
  createReadPort(spy.context).subscribe((e) => events.push(e))
  const ignored: unknown[] = [
    undefined,
    null,
    "session.deleted",
    { type: "session.deleted" },
    { type: "session.deleted", data: null },
    { type: "session.deleted", data: { sessionID: "" } },
    { type: "session.deleted", data: { sessionID: 5 } },
    { type: "session.created", data: { sessionID: "C", parentID: "" } },
    { type: "session.created", data: { sessionID: "C", parentID: 3 } },
    { type: "session.execution.interrupted", data: { sessionID: "C", reason: "weird" } },
    { type: "session.execution.started", created: "700", data: { sessionID: "C" } },
    { type: "session.text.delta", data: { sessionID: "C", delta: SECRET } },
    { type: "session.reasoning.delta", data: { sessionID: "C", delta: SECRET } },
    { type: "rpc.anything", data: { sessionID: "C" } },
    { type: "server.connected", data: null },
    { type: 42, data: {} },
  ]
  for (const details of ignored) spy.emit(details)
  assert.deepEqual(events, [])
})

test("read port subscribe: execution without a valid time carries no at", () => {
  const spy = readContext()
  const events: unknown[] = []
  createReadPort(spy.context).subscribe((e) => events.push(e))
  spy.emit({ id: "e", type: "session.execution.started", data: { sessionID: "C" } })
  assert.deepEqual(events, [{ kind: "execution", sessionID: "C", state: "started" }])
})

test("read port: listener failures never escape into the host event loop", () => {
  const spy = readContext()
  createReadPort(spy.context).subscribe(() => {
    throw new Error("boom")
  })
  assert.doesNotThrow(() => spy.emit({ id: "c", type: "server.connected", data: {} }))
})

test("read port messages: non-revert changes keep the boundary; deletion drops it", async () => {
  const spy = readContext({ get: async () => rawRoot(), messages: () => [rawAssistant("a1", 100)] })
  const port = createReadPort(spy.context)
  port.subscribe(() => {})
  await port.get("R", new AbortController().signal)
  spy.emit({ id: "e", created: 5, type: "session.model.selected", data: { sessionID: "R", model: { id: "m", providerID: "p" } } })
  assert.equal(port.messages("R").boundaryKnown, true)
  spy.emit({ id: "e", created: 6, type: "session.deleted", data: { sessionID: "R" } })
  assert.equal(port.messages("R").boundaryKnown, false)
})
