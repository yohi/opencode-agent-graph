import test from "node:test"
import assert from "node:assert/strict"
import {
  MESSAGES,
  OPEN_COMMAND_ID,
  PANEL_NAME,
  PLUGIN_ID,
  SLASH_NAME,
  asciiOption,
  captureNavigation,
  closeOwnPanel,
  createOpenCommand,
  isOwnPanel,
  keepPanelFocus,
  navigateSelected,
  navigationMessage,
  panelKeyRun,
  panelKeysEnabled,
  panelLayout,
  registerPlugin,
  sessionRouteID,
  settleNavigation,
  summaryLines,
} from "../src/registration.ts"
import { cellWidth, formatDetails, formatGraphRow, formatRow } from "../src/presentation.ts"
import type { GraphNode, GraphSnapshot, TreeRow } from "../src/types.ts"

type AnyObj = Record<string, any>

function node(id: string, parentID?: string): GraphNode {
  return { id, parentID, modelProvenance: "unknown", currentStatus: "unknown", tools: [], locationRelation: "unknown" }
}

function row(id: string): TreeRow {
  return { id, depth: 0, isLast: true, ancestorContinues: [], node: node(id) }
}

function snapshot(generation?: number): GraphSnapshot {
  return {
    scope: generation === undefined ? undefined : { generation, rootID: "root", projectID: "p", rootLocationKey: "k" },
    nodes: [],
    edges: [],
    completeness: "complete",
    activityFreshness: "fresh",
  }
}

/** Fake host context that records every top-level access and every registration. */
function fakeHost(version: string, route: AnyObj = { type: "session", sessionID: "s1" }) {
  const log: string[] = []
  const slots: AnyObj[] = []
  const layers: Array<() => AnyObj> = []
  const toasts: AnyObj[] = []
  const opened: Array<[string, AnyObj | undefined]> = []
  let disposedSlots = 0
  let closed = 0
  const state = {
    route,
    openResult: true,
    current: undefined as { name: string; sessionID: string } | undefined,
  }
  const ui = {
    slot(claim: AnyObj) {
      slots.push(claim)
      return () => {
        disposedSlots++
      }
    },
    toast: {
      show(options: AnyObj) {
        toasts.push(options)
      },
    },
    router: {
      current: () => state.route,
      navigate() {
        log.push("navigate")
      },
      register() {
        log.push("register-route")
        return () => {}
      },
    },
    panel: {
      open(name: string, options?: AnyObj) {
        opened.push([name, options])
        return state.openResult
      },
      close() {
        closed++
      },
      current: () => state.current,
    },
  }
  const keymap = {
    layer(factory: () => AnyObj) {
      layers.push(factory)
    },
  }
  const raw: AnyObj = {
    app: { version, channel: "latest" },
    ui,
    keymap,
    client: { session: { get() {}, list() {}, active() {} } },
    data: {
      listen() {
        return () => {}
      },
      session: { message: { list() {}, sync() {} } },
    },
    options: {},
    // A renderer with nothing focused yet, as the real one starts.
    renderer: { currentFocusedRenderable: null as unknown, on() {}, off() {} },
  }
  const context = new Proxy(raw, {
    get(target, key) {
      if (typeof key === "string") log.push(key)
      if (typeof key === "string" && !(key in target)) throw new Error(`unexpected access: ${key}`)
      return target[key as string]
    },
  })
  return {
    context,
    raw,
    log,
    slots,
    layers,
    toasts,
    opened,
    state,
    get disposedSlots() {
      return disposedSlots
    },
    get closed() {
      return closed
    },
  }
}

function fakeController() {
  const calls: string[] = []
  return {
    calls,
    controller: {
      acquire: () => () => {},
      snapshot: () => snapshot(1),
      subscribe: () => () => {},
      observe() {},
      canNavigate: async () => ({ id: "child", generation: 3, revision: 0 }),
      navigationValid: () => true,
      refresh() {},
      dispose() {
        calls.push("dispose")
      },
    },
  }
}

const views = {
  sidebar: () => "sidebar" as never,
  panel: () => "panel" as never,
  show: (when: () => boolean, render: () => never) => (when() ? render() : (undefined as never)),
}

test("identifiers are the exact contract values", () => {
  assert.equal(PLUGIN_ID, "opencode-agent-graph")
  assert.equal(OPEN_COMMAND_ID, "opencode-agent-graph.open")
  assert.equal(SLASH_NAME, "agent-graph")
  assert.equal(PANEL_NAME, "opencode-agent-graph.session-tree")
})

test("non-target host: no registration, no read, no controller, at most one toast", () => {
  for (const version of ["2.5.0", "2.5.2", "2.5.1-preview", ""]) {
    const host = fakeHost(version)
    let created = 0
    const cleanup = registerPlugin(host.context as never, {
      createController: () => {
        created++
        return fakeController().controller
      },
      ...views,
    })
    assert.equal(cleanup, undefined, version)
    assert.equal(created, 0, version)
    assert.equal(host.slots.length, 0, version)
    assert.equal(host.layers.length, 0, version)
    assert.equal(host.opened.length, 0, version)
    assert.equal(host.toasts.length, 1, `${version}: exactly one toast when the API exists`)
    assert.equal(host.toasts[0].message, MESSAGES.unsupportedHost)
    for (const key of host.log) assert.ok(key === "app" || key === "ui", `${version}: accessed ${key}`)
  }
})

test("non-target host without toast API still returns quietly", () => {
  const cleanup = registerPlugin({ app: { version: "9.9.9" } } as never, {
    createController: () => {
      throw new Error("must not create")
    },
    ...views,
  })
  assert.equal(cleanup, undefined)
})

test("target host: one controller, additive slots only, one command layer", () => {
  const host = fakeHost("2.5.1")
  let created = 0
  const cleanup = registerPlugin(host.context as never, {
    createController: () => {
      created++
      return fakeController().controller
    },
    ...views,
  })
  assert.equal(typeof cleanup, "function")
  assert.equal(created, 1)
  assert.deepEqual(
    host.slots.map((s) => Object.keys(s).filter((k) => k !== "render").sort()),
    [["append"], ["append"]],
  )
  assert.deepEqual(host.slots.map((s) => s.append).sort(), ["session.panel", "sidebar.content"])
  for (const s of host.slots) assert.equal(s.replace, undefined)
  assert.equal(host.layers.length, 1)
  assert.equal(host.opened.length, 0, "no automatic open")
  assert.equal(host.log.includes("navigate"), false)
})

test("missing mandatory read or UI capability is a zero-registration no-op", () => {
  const remove: Array<(raw: AnyObj) => void> = [
    (raw) => delete raw.client.session.get,
    (raw) => delete raw.client.session.list,
    (raw) => delete raw.client.session.active,
    (raw) => delete raw.data.listen,
    (raw) => delete raw.data.session.message.list,
    (raw) => delete raw.data.session.message.sync,
    (raw) => delete raw.ui.slot,
    (raw) => delete raw.ui.panel.open,
    (raw) => delete raw.ui.panel.close,
    (raw) => delete raw.ui.panel.current,
    (raw) => delete raw.ui.router.current,
    (raw) => delete raw.ui.router.navigate,
    (raw) => delete raw.keymap.layer,
  ]
  for (const omit of remove) {
    const host = fakeHost("2.5.1")
    omit(host.raw)
    let created = 0
    assert.equal(
      registerPlugin(host.context as never, {
        createController: () => {
          created++
          return fakeController().controller
        },
        ...views,
      }),
      undefined,
    )
    assert.equal(created, 0)
    assert.equal(host.slots.length, 0)
    assert.equal(host.layers.length, 0)
  }
})

test("the renderer focus surface is mandatory: absent or unreadable means nothing is registered", () => {
  const breakages: Array<[string, (raw: AnyObj) => void]> = [
    ["renderer missing", (raw) => delete raw.renderer],
    ["renderer undefined", (raw) => (raw.renderer = undefined)],
    ["on missing", (raw) => delete raw.renderer.on],
    ["off missing", (raw) => delete raw.renderer.off],
    ["focus target missing", (raw) => delete raw.renderer.currentFocusedRenderable],
    [
      "focus target throws",
      (raw) =>
        Object.defineProperty(raw.renderer, "currentFocusedRenderable", {
          get() {
            throw new Error("unreadable")
          },
        }),
    ],
  ]
  for (const [name, breakIt] of breakages) {
    const host = fakeHost("2.5.1")
    breakIt(host.raw)
    let created = 0
    const cleanup = registerPlugin(host.context as never, {
      createController: () => {
        created++
        return fakeController().controller
      },
      ...views,
    })
    assert.equal(cleanup, undefined, name)
    assert.equal(created, 0, name)
    assert.equal(host.slots.length, 0, name)
    assert.equal(host.layers.length, 0, name)
  }
})

test("a focused renderable or none are both normal renderer states", () => {
  for (const current of [null, { parent: null }]) {
    const host = fakeHost("2.5.1")
    host.raw.renderer.currentFocusedRenderable = current
    const cleanup = registerPlugin(host.context as never, { createController: () => fakeController().controller, ...views })
    assert.equal(typeof cleanup, "function")
    assert.equal(host.slots.length, 2)
  }
})

test("optional job API absence does not prevent normal registration", () => {
  const host = fakeHost("2.5.1")
  assert.equal(typeof registerPlugin(host.context as never, { createController: () => fakeController().controller, ...views }), "function")
  assert.equal(host.slots.length, 2)
  assert.equal(host.layers.length, 1)
})

test("registration failure mid-setup rolls back and leaves nothing registered", () => {
  const host = fakeHost("2.5.1")
  const fc = fakeController()
  ;(host.context as AnyObj).keymap.layer = () => {
    throw new Error("layer failed")
  }
  const cleanup = registerPlugin(host.context as never, { createController: () => fc.controller, ...views })
  assert.equal(cleanup, undefined)
  assert.equal(host.slots.length, 2)
  assert.equal(host.disposedSlots, 2, "both slots unregistered")
  assert.deepEqual(fc.calls, ["dispose"], "controller disposed")
  assert.equal(host.log.includes("navigate"), false)
  const panel = host.slots.find((s) => s.append === "session.panel")!
  assert.equal(panel.render({ name: PANEL_NAME, sessionID: "s1" }), undefined, "inactive after rollback")

  const host2 = fakeHost("2.5.1")
  const fc2 = fakeController()
  let calls = 0
  ;(host2.context as AnyObj).ui.slot = (claim: AnyObj) => {
    if (++calls === 2) throw new Error("slot failed")
    host2.slots.push(claim)
    return () => void host2.slots.splice(0)
  }
  assert.equal(registerPlugin(host2.context as never, { createController: () => fc2.controller, ...views }), undefined)
  assert.equal(host2.slots.length, 0, "first slot disposed")
  assert.deepEqual(fc2.calls, ["dispose"])

  const host3 = fakeHost("2.5.1")
  assert.equal(
    registerPlugin(host3.context as never, {
      createController: () => {
        throw new Error("ctrl failed")
      },
      ...views,
    }),
    undefined,
  )
  assert.equal(host3.slots.length, 0)
})

test("panel slot renders only own panel name", () => {
  const host = fakeHost("2.5.1")
  registerPlugin(host.context as never, { createController: () => fakeController().controller, ...views })
  const panel = host.slots.find((s) => s.append === "session.panel")!
  assert.equal(panel.render({ name: "other-plugin.panel", sessionID: "s1", width: 40 }), undefined)
  assert.equal(panel.render({ name: "", sessionID: "s1", width: 40 }), undefined)
  assert.equal(panel.render({ name: PANEL_NAME, sessionID: "s1", width: 40 }), "panel")
  const sidebar = host.slots.find((s) => s.append === "sidebar.content")!
  assert.equal(sidebar.render({ sessionID: "s1" }), "sidebar")
})

test("open command descriptor: id/slash/palette, disabled on home, enabled on session", () => {
  const host = fakeHost("2.5.1", { type: "home" })
  registerPlugin(host.context as never, { createController: () => fakeController().controller, ...views })
  const layer = host.layers[0]!()
  assert.equal(layer.commands.length, 1)
  const command = layer.commands[0]
  assert.equal(command.id, OPEN_COMMAND_ID)
  assert.deepEqual(command.slash, { name: SLASH_NAME })
  assert.equal(command.palette, true)
  assert.equal(command.enabled(), false)
  host.state.route = { type: "plugin", id: "x", name: "y" }
  assert.equal(command.enabled(), false)
  host.state.route = { type: "session", sessionID: "s1" }
  assert.equal(command.enabled(), true)
})

test("open command stays reachable under palette and slash modes, only on a session route", () => {
  // Mirrors the OpenCode 2.5.1 rule: KeymapLayer.mode limits a layer to one input mode, "global"
  // opts out, and omitting it means "base". The palette pushes "modal", completion "autocomplete".
  const host = fakeHost("2.5.1", { type: "session", sessionID: "s1" })
  registerPlugin(host.context as never, { createController: () => fakeController().controller, ...views })
  const layer = host.layers[0]!()
  const reachable = (hostMode: string): string[] => {
    if (layer.mode !== "global" && (layer.mode ?? "base") !== hostMode) return []
    if (!layer.enabled()) return []
    return layer.commands.filter((c: AnyObj) => c.enabled()).map((c: AnyObj) => c.id)
  }
  for (const mode of ["base", "modal", "autocomplete"]) {
    host.state.route = { type: "session", sessionID: "s1" }
    assert.deepEqual(reachable(mode), [OPEN_COMMAND_ID], mode)
    for (const route of [{ type: "home" }, { type: "plugin", id: "x", name: "y" }, { type: "session", sessionID: "" }]) {
      host.state.route = route
      assert.deepEqual(reachable(mode), [], `${mode} ${JSON.stringify(route)}`)
    }
  }
})

test("open command run re-checks the route and opens own panel as panel presentation", async () => {
  const route = { current: { type: "home" } as AnyObj }
  const opened: AnyObj[] = []
  const toasts: AnyObj[] = []
  const command = createOpenCommand({
    active: () => true,
    currentRoute: () => route.current as never,
    openPanel: (name, options) => {
      opened.push({ name, options })
      return true
    },
    toast: (o) => toasts.push(o),
  })
  await command.run()
  assert.equal(opened.length, 0, "home route: run is a no-op")
  route.current = { type: "session", sessionID: "s1" }
  await command.run()
  assert.deepEqual(opened, [{ name: PANEL_NAME, options: { presentation: "panel" } }])
  assert.equal(toasts.length, 0)
})

test("open command: panel.open false shows a fixed failure toast", async () => {
  const toasts: AnyObj[] = []
  const command = createOpenCommand({
    active: () => true,
    currentRoute: () => ({ type: "session", sessionID: "s1" }),
    openPanel: () => false,
    toast: (o) => toasts.push(o),
  })
  await command.run()
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].message, MESSAGES.openFailed)
  assert.equal(toasts[0].variant, "warning")
})

test("open command: thrown open is reported with the fixed message only", async () => {
  const toasts: AnyObj[] = []
  const command = createOpenCommand({
    active: () => true,
    currentRoute: () => ({ type: "session", sessionID: "s1" }),
    openPanel: () => {
      throw new Error("secret raw detail")
    },
    toast: (o) => toasts.push(o),
  })
  await command.run()
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].message, MESSAGES.openFailed)
  assert.ok(!JSON.stringify(toasts).includes("secret"))
})

test("open command is inert after deactivation", async () => {
  let opened = 0
  const command = createOpenCommand({
    active: () => false,
    currentRoute: () => ({ type: "session", sessionID: "s1" }),
    openPanel: () => {
      opened++
      return true
    },
    toast: () => {},
  })
  assert.equal((command.enabled as () => boolean)(), false)
  await command.run()
  assert.equal(opened, 0)
})

test("cleanup: closes only own panel, disposes slots and controller once", async () => {
  const host = fakeHost("2.5.1")
  const fc = fakeController()
  const cleanup = registerPlugin(host.context as never, { createController: () => fc.controller, ...views })!
  host.state.current = { name: "other-plugin.panel", sessionID: "s1" }
  await cleanup()
  assert.equal(host.closed, 0, "must not close another panel")
  assert.equal(host.disposedSlots, 2)
  assert.deepEqual(fc.calls, ["dispose"])
  await cleanup()
  assert.equal(host.disposedSlots, 2, "idempotent")
  assert.deepEqual(fc.calls, ["dispose"])
  assert.equal(host.log.includes("navigate"), false, "no route mutation on unload")

  const host2 = fakeHost("2.5.1")
  const cleanup2 = registerPlugin(host2.context as never, {
    createController: () => fakeController().controller,
    ...views,
  })!
  host2.state.current = { name: PANEL_NAME, sessionID: "s1" }
  await cleanup2()
  assert.equal(host2.closed, 1)
  const command = host2.layers[0]!().commands[0]
  assert.equal(command.enabled(), false, "command disabled after cleanup")
})

test("closeOwnPanel guards on ui.panel.current", () => {
  let closed = 0
  const panel = (current: AnyObj | undefined) => ({ current: () => current as never, close: () => void closed++ })
  assert.equal(closeOwnPanel(panel(undefined)), false)
  assert.equal(closeOwnPanel(panel({ name: "x", sessionID: "s" })), false)
  assert.equal(closed, 0)
  assert.equal(closeOwnPanel(panel({ name: PANEL_NAME, sessionID: "s" })), true)
  assert.equal(closed, 1)
  const throwing = { current: () => { throw new Error("x") }, close: () => void closed++ }
  assert.equal(closeOwnPanel(throwing as never), false)
})

test("sessionRouteID and isOwnPanel", () => {
  assert.equal(sessionRouteID({ type: "session", sessionID: "s1" }), "s1")
  assert.equal(sessionRouteID({ type: "session", sessionID: "" }), undefined)
  assert.equal(sessionRouteID({ type: "home" }), undefined)
  assert.equal(sessionRouteID(undefined), undefined)
  assert.equal(isOwnPanel(PANEL_NAME), true)
  assert.equal(isOwnPanel("opencode-agent-graph.other"), false)
  assert.equal(isOwnPanel(undefined), false)
})

test("panel keys require own panel + host focus + target focus", () => {
  assert.equal(panelKeysEnabled({ name: PANEL_NAME, focused: true }, true), true)
  assert.equal(panelKeysEnabled({ name: PANEL_NAME, focused: false }, true), false)
  assert.equal(panelKeysEnabled({ name: PANEL_NAME, focused: true }, false), false)
  assert.equal(panelKeysEnabled({ name: "other", focused: true }, true), false)
})

/** Host-like focus tree: screen > (composer, dialog, hostBox > slot > scrollbox). */
function focusTree() {
  const listeners = new Set<() => void>()
  const renderer = {
    currentFocusedRenderable: null as unknown,
    on: (_event: string, listener: () => void) => void listeners.add(listener),
    off: (_event: string, listener: () => void) => void listeners.delete(listener),
    focus(node: unknown) {
      this.currentFocusedRenderable = node
      for (const listener of [...listeners]) listener()
    },
  }
  const screen = { parent: null }
  const composer = { parent: screen }
  const dialog = { parent: screen }
  const hostBox = { parent: screen }
  const slot = { parent: hostBox }
  let focusCalls = 0
  const scrollbox = {
    parent: slot,
    isDestroyed: false,
    focus() {
      focusCalls++
      renderer.focus(scrollbox)
    },
  }
  return {
    renderer,
    listeners,
    composer,
    dialog,
    hostBox,
    slot,
    scrollbox,
    get focusCalls() {
      return focusCalls
    },
  }
}

const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

test("panel focus: the Host focusing a box around our scrollbox is handed down to it, once per event", async () => {
  const tree = focusTree()
  const input = { name: PANEL_NAME, focused: true }
  keepPanelFocus(tree.renderer, "focused_renderable", () => input, () => tree.scrollbox)
  // Pane key / click, fullscreen and narrow resize all end with the Host focusing its own container.
  for (const [index, container] of [tree.hostBox, tree.slot, tree.hostBox].entries()) {
    tree.renderer.focus(container)
    await settled()
    assert.equal(tree.renderer.currentFocusedRenderable, tree.scrollbox)
    assert.equal(tree.focusCalls, index + 1)
  }
})

test("panel focus: composer, dialogs, other panels and an unfocused panel are never taken over", async () => {
  const tree = focusTree()
  const input = { name: PANEL_NAME, focused: true }
  const keeper = keepPanelFocus(tree.renderer, "focused_renderable", () => input, () => tree.scrollbox)
  for (const elsewhere of [tree.composer, tree.dialog, null]) {
    tree.renderer.focus(elsewhere)
    await settled()
    assert.equal(tree.renderer.currentFocusedRenderable, elsewhere)
  }
  for (const state of [{ name: PANEL_NAME, focused: false }, { name: "other.panel", focused: true }]) {
    Object.assign(input, state)
    tree.renderer.focus(tree.hostBox)
    keeper.check()
    await settled()
    assert.equal(tree.renderer.currentFocusedRenderable, tree.hostBox)
  }
  assert.equal(tree.focusCalls, 0)
})

test("panel focus: a later check covers focus that landed before the Host reported it", async () => {
  const tree = focusTree()
  const input = { name: PANEL_NAME, focused: false }
  const keeper = keepPanelFocus(tree.renderer, "focused_renderable", () => input, () => tree.scrollbox)
  tree.renderer.focus(tree.hostBox)
  await settled()
  input.focused = true
  keeper.check()
  await settled()
  assert.equal(tree.focusCalls, 1)
})

test("panel focus: dispose removes the listener and cancels pending work; keys stay disabled", async () => {
  const tree = focusTree()
  const input = { name: PANEL_NAME, focused: true }
  const keeper = keepPanelFocus(tree.renderer, "focused_renderable", () => input, () => tree.scrollbox)
  tree.renderer.focus(tree.hostBox)
  keeper.dispose()
  await settled()
  tree.renderer.focus(tree.hostBox)
  keeper.check()
  await settled()
  assert.equal(tree.focusCalls, 0)
  assert.equal(tree.listeners.size, 0)
  assert.equal(panelKeysEnabled(input, tree.renderer.currentFocusedRenderable === tree.scrollbox), false)
})

test("panel focus: a destroyed or missing target is left alone", async () => {
  const tree = focusTree()
  const input = { name: PANEL_NAME, focused: true }
  let target: typeof tree.scrollbox | undefined
  keepPanelFocus(tree.renderer, "focused_renderable", () => input, () => target)
  tree.renderer.focus(tree.hostBox)
  await settled()
  target = tree.scrollbox
  tree.scrollbox.isDestroyed = true
  tree.renderer.focus(tree.hostBox)
  await settled()
  assert.equal(tree.focusCalls, 0)
})

test("panelLayout: one owner for host-width tiers, rowWidth matches formatRow tiers", () => {
  assert.equal(panelLayout(10).mode, "summary")
  assert.equal(panelLayout(23).mode, "summary")
  assert.equal(panelLayout(24).mode, "compact")
  assert.equal(panelLayout(39).mode, "compact")
  assert.equal(panelLayout(40).mode, "full")
  assert.equal(panelLayout(79).mode, "full")
  assert.equal(panelLayout(80).mode, "graph")
  assert.equal(panelLayout(Number.NaN).mode, "summary")
  assert.equal(panelLayout(-5).rowWidth, 0)
  const r: TreeRow = { ...row("a"), node: { ...node("a"), agent: "build", currentStatus: "running" } }
  // Host width -> tier actually rendered by formatRow (no second subtraction).
  for (const w of [24, 25, 26, 39]) {
    const out = formatRow(r, panelLayout(w).rowWidth, false)
    assert.match(out.primary, /running/, `host ${w}: agent+status tier`)
    assert.equal(out.detail, undefined, `host ${w}: no detail below 40`)
  }
  for (const w of [40, 41, 42, 80]) {
    const out = formatRow(r, panelLayout(w).rowWidth, false)
    assert.equal(typeof out.detail, "string", `host ${w}: detail tier`)
    assert.ok(cellWidth(out.primary) <= w && cellWidth(out.detail!) <= w, `host ${w}: fits`)
  }
  for (const w of [24, 39]) assert.ok(cellWidth(formatRow(r, panelLayout(w).rowWidth, false).primary) <= w)
})

test("79-to-80 width transition keeps location evidence and selected detail", () => {
  const different: TreeRow = {
    ...row("child"),
    depth: 2,
    node: { ...node("child", "parent"), agent: "worker", locationRelation: "different-directory" },
  }
  const parent: TreeRow = {
    ...row("parent"),
    node: { ...node("parent"), agent: "Coordinator", locationRelation: "same-directory" },
  }
  const narrow = formatRow(different, panelLayout(79).rowWidth, false)
  const wide = formatGraphRow(different, panelLayout(80).rowWidth, 2, false, parent)
  assert.ok(wide)
  assert.equal(panelLayout(79).mode, "full")
  assert.equal(panelLayout(80).mode, "graph")
  assert.equal(wide.status, narrow.status)
  assert.match(narrow.primary, /cross-location/)
  assert.match(`${wide.primary}\n${wide.detail ?? ""}`, /cross-location/)
  assert.match(formatDetails(different.node, 80, false).join("\n"), /Location: different directory/)
  assert.ok(cellWidth(wide.primary) <= 80)
  assert.ok(wide.detail === undefined || cellWidth(wide.detail) <= 80)
})

test("asciiOption only accepts explicit true", () => {
  assert.equal(asciiOption({ ascii: true }), true)
  assert.equal(asciiOption({ ascii: "true" }), false)
  assert.equal(asciiOption({}), false)
  assert.equal(asciiOption(undefined), false)
})

test("summaryLines: loading / unavailable / counts / degraded state, no labels leaked", () => {
  const base = snapshot(1)
  assert.deepEqual(summaryLines({ ...base, completeness: "loading", activityFreshness: "unknown" }, false), [
    "Loading\u2026",
  ])
  assert.deepEqual(summaryLines({ ...base, completeness: "loading", activityFreshness: "unknown" }, true), ["Loading..."])
  assert.deepEqual(
    summaryLines({ ...base, scope: undefined, completeness: "unavailable", activityFreshness: "unknown", reason: "SCOPE_UNAVAILABLE" }, false),
    ["Unknown \u00b7 SCOPE_UNAVAILABLE"],
  )
  const nodes: GraphNode[] = [
    { ...node("a"), currentStatus: "running" },
    { ...node("b", "a"), currentStatus: "idle", agent: "secret-agent" },
    { ...node("c", "a"), currentStatus: "unknown" },
  ]
  assert.deepEqual(summaryLines({ ...base, nodes }, false), ["1 running \u00b7 1 idle \u00b7 1 unknown"])
  assert.deepEqual(
    summaryLines({ ...base, nodes, completeness: "partial", activityFreshness: "stale", reason: "LIMIT" }, true),
    ["1 running | 1 idle | 1 unknown", "Snapshot: partial | Activity: stale | LIMIT"],
  )
  assert.deepEqual(summaryLines({ ...base, nodes }, false), ["1 running \u00b7 1 idle \u00b7 1 unknown"])
  for (const line of summaryLines({ ...base, nodes }, false)) assert.ok(!line.includes("secret"))
})

test("captureNavigation requires a visible selection, a scope and a session route", () => {
  const rows = [row("root"), row("child")]
  assert.deepEqual(captureNavigation(rows, "child", snapshot(3), { type: "session", sessionID: "root" }), {
    id: "child",
    generation: 3,
    routeSessionID: "root",
  })
  assert.equal(captureNavigation(rows, "gone", snapshot(3), { type: "session", sessionID: "root" }), undefined)
  assert.equal(captureNavigation(rows, undefined, snapshot(3), { type: "session", sessionID: "root" }), undefined)
  assert.equal(captureNavigation(rows, "child", snapshot(), { type: "session", sessionID: "root" }), undefined)
  assert.equal(captureNavigation(rows, "child", snapshot(3), { type: "home" }), undefined)
})

test("navigateSelected: awaits canNavigate, re-checks, then navigates to session route", async () => {
  const order: string[] = []
  const capture = { id: "child", generation: 3, routeSessionID: "root" }
  const result = await navigateSelected(capture, {
    canNavigate: async (id) => {
      order.push(`can:${id}`)
      return { id, generation: capture.generation, revision: 0 }
    },
    proofValid: () => true,
    stillCurrent: (c) => {
      order.push(`check:${c.id}`)
      return true
    },
    navigate: (d) => order.push(`nav:${JSON.stringify(d)}`),
  })
  assert.equal(result, "navigated")
  assert.deepEqual(order, ["can:child", "check:child", `nav:${JSON.stringify({ type: "session", sessionID: "child" })}`])
  assert.equal(navigationMessage(result), undefined)
})

test("navigateSelected: rejected / stale / failed never navigate and map to fixed messages", async () => {
  const capture = { id: "child", generation: 3, routeSessionID: "root" }
  let navigated = 0
  const navigate = () => void navigated++
  assert.equal(
    await navigateSelected(capture, { canNavigate: async () => undefined, proofValid: () => true, stillCurrent: () => true, navigate }),
    "rejected",
  )
  assert.equal(
    await navigateSelected(capture, {
      canNavigate: async () => ({ id: "child", generation: capture.generation, revision: 0 }),
      proofValid: () => true,
      stillCurrent: () => false,
      navigate,
    }),
    "stale",
  )
  assert.equal(
    await navigateSelected(capture, {
      canNavigate: async () => {
        throw new Error("raw secret")
      },
      proofValid: () => true,
      stillCurrent: () => true,
      navigate,
    }),
    "failed",
  )
  assert.equal(navigated, 0)
  const thrown = await navigateSelected(capture, {
    canNavigate: async () => ({ id: "child", generation: capture.generation, revision: 0 }),
    proofValid: () => true,
    stillCurrent: () => true,
    navigate: () => {
      throw new Error("raw secret")
    },
  })
  assert.equal(thrown, "failed")
  for (const r of ["rejected", "stale", "failed"] as const) {
    const m = navigationMessage(r)
    assert.equal(typeof m, "string")
    assert.ok(!m!.includes("secret"))
  }
  assert.equal(navigationMessage("rejected"), MESSAGES.navigateRejected)
  assert.equal(navigationMessage("stale"), MESSAGES.navigateStale)
  assert.equal(navigationMessage("failed"), MESSAGES.navigateFailed)
})

test("navigateSelected: invalidated proof after await never navigates", async () => {
  const capture = { id: "child", generation: 3, routeSessionID: "root" }
  let navigated = 0
  const result = await navigateSelected(capture, {
    canNavigate: async () => ({ id: "child", generation: capture.generation, revision: 1 }),
    proofValid: () => false,
    stillCurrent: () => true,
    navigate: () => navigated++,
  })
  assert.equal(result, "rejected")
  assert.equal(navigated, 0)
})

test("navigateSelected: focus loss after verification never navigates", async () => {
  const capture = { id: "child", generation: 3, routeSessionID: "root" }
  let focused = true
  let navigated = 0
  const result = await navigateSelected(capture, {
    canNavigate: async () => {
      focused = false
      return { id: "child", generation: capture.generation, revision: 0 }
    },
    proofValid: () => true,
    stillCurrent: () => focused,
    navigate: () => navigated++,
  })
  assert.equal(result, "stale")
  assert.equal(navigated, 0)
})

test("settleNavigation consumes callback rejections and always runs final cleanup", async () => {
  let finalized = false
  await settleNavigation(
    Promise.resolve("navigated"),
    () => {
      throw new Error("view callback failed")
    },
    () => {
      finalized = true
    },
  )
  assert.equal(finalized, true)
})

test("panelKeyRun: non-interactive (summary width / unfocused) returns false so the Host keeps the key", () => {
  let ran = 0
  const run = panelKeyRun(() => false, () => void ran++)
  assert.equal(run(), false)
  assert.equal(ran, 0)
  const live = panelKeyRun(() => true, () => void ran++)
  assert.equal(live(), undefined)
  assert.equal(ran, 1)
})
