import type { Plugin } from "@opencode/plugin/tui"
import type { JSX } from "@opentui/solid"
import type { Controller, NavigationProof } from "./controller.ts"
import { canHandlePanelKey } from "./presentation.ts"
import { summarize } from "./tree.ts"
import { supportsHost } from "./types.ts"
import type { GraphSnapshot, SessionId, TreeRow } from "./types.ts"

/*
 * Pure registration / guard logic for the TUI entry. Kept free of TSX and of any
 * runtime import from the host packages so it runs under plain Node strip-types tests.
 */

type Context = Plugin.Context
type UI = Context["ui"]
type Route = ReturnType<UI["router"]["current"]>
type KeymapCommand = NonNullable<ReturnType<Parameters<Context["keymap"]["layer"]>[0]>["commands"]>[number]
type ToastOptions = Parameters<UI["toast"]["show"]>[0]
type SidebarInput = { readonly sessionID: string }
type PanelInput = Parameters<Extract<Parameters<UI["slot"]>[0], { append: "session.panel" }>["render"]>[0]

export const PLUGIN_ID = "opencode-agent-graph"
export const OPEN_COMMAND_ID = "opencode-agent-graph.open"
export const SLASH_NAME = "agent-graph"
export const PANEL_NAME = "opencode-agent-graph.session-tree"

/** Fixed user-facing messages. Raw errors / responses are never shown. */
export const MESSAGES = {
  unsupportedHost: "Agent Graph: this OpenCode version is not supported (requires 2.5.1). Disabled.",
  openFailed: "Agent Graph: the panel could not be opened.",
  navigateRejected: "Agent Graph: the session could not be verified. Navigation cancelled.",
  navigateStale: "Agent Graph: the graph changed before navigation. Navigation cancelled.",
  navigateFailed: "Agent Graph: navigation failed.",
} as const

export function sessionRouteID(route: unknown): SessionId | undefined {
  if (typeof route !== "object" || route === null) return undefined
  const r = route as { type?: unknown; sessionID?: unknown }
  if (r.type !== "session" || typeof r.sessionID !== "string" || r.sessionID.length === 0) return undefined
  return r.sessionID
}

export function isOwnPanel(name: unknown): boolean {
  return name === PANEL_NAME
}

export function asciiOption(options: unknown): boolean {
  return typeof options === "object" && options !== null && (options as { ascii?: unknown }).ascii === true
}

/**
 * Single owner of host-width tiers: under 24 summary only, under 40 compact,
 * 40–79 detailed tree, and 80+ generation-oriented graph. `rowWidth` is the
 * available host width; graph rows reserve their own connector/indent space.
 * Selection is shown by highlight rather than a separate marker column.
 */
export function panelLayout(width: number): { mode: "summary" | "compact" | "full" | "graph"; rowWidth: number } {
  const rowWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0
  if (rowWidth < 24) return { mode: "summary", rowWidth }
  if (rowWidth < 40) return { mode: "compact", rowWidth }
  if (rowWidth >= 80) return { mode: "graph", rowWidth }
  return { mode: "full", rowWidth }
}

/** Panel keys only when the host says the panel is focused, our target renderable is focused, and the panel is ours. */
export function panelKeysEnabled(input: { readonly name: string; readonly focused: boolean }, targetFocused: boolean): boolean {
  return canHandlePanelKey(input.focused, targetFocused, isOwnPanel(input.name), true)
}

/** Structural view of a renderable: enough to walk parents without a runtime host import. */
export type FocusNode = { readonly parent?: unknown }
export type FocusTarget = FocusNode & { readonly isDestroyed?: boolean; focus(): void }
export type FocusRenderer = {
  readonly currentFocusedRenderable: unknown
  on(event: string, listener: () => void): unknown
  off(event: string, listener: () => void): unknown
}

/** True only when focus sits on a box wrapping our target while the host reports our panel as focused. */
export function shouldReclaimPanelFocus(
  input: { readonly name: string; readonly focused: boolean },
  target: FocusNode,
  current: unknown,
): boolean {
  if (!input.focused || !isOwnPanel(input.name) || !current) return false
  for (let node = target.parent; node; node = (node as FocusNode).parent) if (node === current) return true
  return false
}

/**
 * The host focuses the box that contains the panel slot (click, pane keys, fullscreen, narrow resize),
 * not the scrollbox our keys require. Hand that focus down, once per focus change or `check`.
 * Focus anywhere else (composer, dialog, another panel) is never touched.
 */
export function keepPanelFocus(
  renderer: FocusRenderer,
  event: string,
  input: () => { readonly name: string; readonly focused: boolean },
  target: () => FocusTarget | undefined,
): { check(): void; dispose(): void } {
  let live = true
  // Deferred so the host finishes its own focus handling first.
  const check = () =>
    queueMicrotask(() => {
      const box = target()
      if (!live || box === undefined || box.isDestroyed) return
      if (shouldReclaimPanelFocus(input(), box, renderer.currentFocusedRenderable)) box.focus()
    })
  renderer.on(event, check)
  return {
    check,
    dispose() {
      live = false
      renderer.off(event, check)
    },
  }
}

/**
 * Wraps a panel key action for KeymapCommand.run. When the panel is not interactive
 * (summary width or not focused) it returns false, which the public keymap contract
 * defines as "continue", so the Host receives the key instead of a silent no-op.
 */
export function panelKeyRun(interactive: () => boolean, action: () => void): () => false | void {
  return () => {
    if (!interactive()) return false
    action()
  }
}

/**
 * Summary text shared by Sidebar and Panel. Uses only counts and fixed enums
 * (completeness / freshness / reason); never agent names, titles or IDs.
 */
export function summaryLines(snapshot: GraphSnapshot, ascii: boolean): string[] {
  const sep = ascii ? " | " : " \u00b7 "
  if (snapshot.completeness === "loading") return [ascii ? "Loading..." : "Loading\u2026"]
  if (snapshot.completeness === "unavailable") return [`Unknown${sep}${snapshot.reason ?? "SCOPE_UNAVAILABLE"}`]
  const counts = summarize(snapshot)
  const lines = [`${counts.running} running${sep}${counts.idle} idle${sep}${counts.unknown} unknown`]
  if (snapshot.completeness !== "complete" || snapshot.activityFreshness !== "fresh") {
    const parts = [`Snapshot: ${snapshot.completeness}`, `Activity: ${snapshot.activityFreshness}`]
    if (snapshot.reason !== undefined) parts.push(snapshot.reason)
    lines.push(parts.join(sep))
  }
  return lines
}

export function closeOwnPanel(panel: Pick<UI["panel"], "current" | "close">): boolean {
  try {
    if (!isOwnPanel(panel.current()?.name)) return false
    panel.close()
    return true
  } catch {
    return false
  }
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined
  return value as Record<string, unknown>
}

/** Required public runtime surface; experimental job APIs are intentionally optional. */
export function hasRequiredCapabilities(context: unknown): boolean {
  try {
    const c = objectRecord(context)
    const client = objectRecord(c?.client)
    const session = objectRecord(client?.session)
    const data = objectRecord(c?.data)
    const dataSession = objectRecord(data?.session)
    const message = objectRecord(dataSession?.message)
    const ui = objectRecord(c?.ui)
    const panel = objectRecord(ui?.panel)
    const router = objectRecord(ui?.router)
    const keymap = objectRecord(c?.keymap)
    const renderer = objectRecord(c?.renderer)
    return (
      typeof session?.get === "function" &&
      typeof session.list === "function" &&
      typeof session.active === "function" &&
      typeof data?.listen === "function" &&
      typeof message?.list === "function" &&
      typeof message.sync === "function" &&
      typeof ui?.slot === "function" &&
      typeof panel?.open === "function" &&
      typeof panel.close === "function" &&
      typeof panel.current === "function" &&
      typeof router?.current === "function" &&
      typeof router.navigate === "function" &&
      typeof keymap?.layer === "function" &&
      typeof renderer?.on === "function" &&
      typeof renderer.off === "function" &&
      // null means nothing is focused; a missing or unreadable property fails the gate.
      renderer.currentFocusedRenderable !== undefined
    )
  } catch {
    return false
  }
}

function safeToast(toast: (options: ToastOptions) => void, options: ToastOptions): void {
  try {
    toast(options)
  } catch {
    // Notification is best-effort.
  }
}

export type OpenDeps = {
  active(): boolean
  currentRoute(): Route
  openPanel(name: string, options: { readonly presentation: "panel" }): boolean
  toast(options: ToastOptions): void
}

/** The single human-triggered entry: palette + `/agent-graph`. Enabled only on a session route. */
export function createOpenCommand(deps: OpenDeps): KeymapCommand & { readonly enabled: () => boolean } {
  const enabled = () => {
    try {
      return deps.active() && sessionRouteID(deps.currentRoute()) !== undefined
    } catch {
      return false
    }
  }
  return {
    id: OPEN_COMMAND_ID,
    title: "Agent Graph: open session tree",
    description: "Show the read-only session graph panel",
    group: "Agent Graph",
    palette: true,
    slash: { name: SLASH_NAME },
    enabled,
    run() {
      // Re-check at run time: the route may have changed since the command was listed.
      if (!enabled()) return
      let opened = false
      try {
        opened = deps.openPanel(PANEL_NAME, { presentation: "panel" }) === true
      } catch {
        opened = false
      }
      if (!opened) safeToast(deps.toast, { message: MESSAGES.openFailed, variant: "warning" })
    },
  }
}

export type NavigationCapture = { id: SessionId; generation: number; routeSessionID: SessionId }
export type NavigationResult = "navigated" | "rejected" | "stale" | "failed"

/** Captures the selection at key time. A selection that is no longer visible never navigates. */
export function captureNavigation(
  rows: readonly TreeRow[],
  selectedID: SessionId | undefined,
  snapshot: GraphSnapshot,
  route: unknown,
): NavigationCapture | undefined {
  if (selectedID === undefined || !rows.some((r) => r.id === selectedID)) return undefined
  const generation = snapshot.scope?.generation
  const routeSessionID = sessionRouteID(route)
  if (generation === undefined || routeSessionID === undefined) return undefined
  return { id: selectedID, generation, routeSessionID }
}

export type NavigateDeps = {
  canNavigate(id: SessionId): Promise<NavigationProof | undefined>
  proofValid(proof: NavigationProof): boolean
  /** Same selection, generation, lease and route as captured. */
  stillCurrent(capture: NavigationCapture): boolean
  navigate(destination: { readonly type: "session"; readonly sessionID: SessionId }): void
}

export async function navigateSelected(capture: NavigationCapture, deps: NavigateDeps): Promise<NavigationResult> {
  try {
    const proof = await deps.canNavigate(capture.id)
    if (!proof || proof.id !== capture.id || !deps.proofValid(proof)) return "rejected"
    if (!deps.stillCurrent(capture)) return "stale"
    deps.navigate({ type: "session", sessionID: capture.id })
    return "navigated"
  } catch {
    return "failed"
  }
}

/** Settles panel navigation callbacks without leaking an unexpected UI rejection. */
export function settleNavigation(
  pending: Promise<NavigationResult>,
  onResult: (result: NavigationResult) => void,
  onFinally: () => void,
): Promise<void> {
  return pending.then(onResult).finally(onFinally).catch(() => {})
}

export function navigationMessage(result: NavigationResult): string | undefined {
  switch (result) {
    case "navigated":
      return undefined
    case "rejected":
      return MESSAGES.navigateRejected
    case "stale":
      return MESSAGES.navigateStale
    case "failed":
      return MESSAGES.navigateFailed
  }
}

export type RegisterDeps = {
  createController(context: Context): Controller
  sidebar(input: SidebarInput, controller: Controller): JSX.Element
  panel(input: PanelInput, controller: Controller): JSX.Element
  /** Reactive conditional (Solid `Show` at runtime). */
  show(when: () => boolean, render: () => JSX.Element): JSX.Element
}

/**
 * Registers the plugin on an exact 2.5.1 host. On any other host it reads nothing beyond
 * `app.version`, registers nothing, shows at most one short toast and returns undefined.
 * Returns an idempotent cleanup: close own panel (if current), unregister slots, dispose controller.
 * Keymap layers are removed by the host on deactivation (`keymap.layer` returns void).
 */
export function registerPlugin(context: Context, deps: RegisterDeps): (() => void) | undefined {
  let version: unknown
  try {
    version = context.app?.version
  } catch {
    version = undefined
  }
  if (!supportsHost(version)) {
    try {
      const show = context.ui?.toast?.show
      if (typeof show === "function") {
        safeToast((o) => show.call(context.ui.toast, o), { message: MESSAGES.unsupportedHost, variant: "warning" })
      }
    } catch {
      // ignore
    }
    return undefined
  }
  if (!hasRequiredCapabilities(context)) return undefined

  const ui = context.ui
  let active = true
  let controller: Controller | undefined
  const disposers: Array<() => void> = []

  const cleanup = () => {
    if (!active && controller === undefined && disposers.length === 0) return
    active = false
    closeOwnPanel(ui.panel)
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // continue cleanup
      }
    }
    const owned = controller
    controller = undefined
    try {
      owned?.dispose()
    } catch {
      // ignore
    }
  }

  try {
    const shared = deps.createController(context)
    controller = shared
    disposers.push(
      ui.slot({
        append: "sidebar.content",
        render: (input) => deps.sidebar(input, shared),
      }),
    )
    disposers.push(
      ui.slot({
        append: "session.panel",
        render: (input) =>
          deps.show(
            () => active && isOwnPanel(input.name),
            () => deps.panel(input, shared),
          ),
      }),
    )
    const command = createOpenCommand({
      active: () => active,
      currentRoute: () => ui.router.current(),
      openPanel: (name, options) => ui.panel.open(name, options),
      toast: (options) => ui.toast.show(options),
    })
    // Without "global" the layer is base-mode only, which hides the command from the palette and slash completion.
    context.keymap.layer(() => ({ mode: "global", enabled: () => active, commands: [command] }))
  } catch {
    // Fail closed: never leave a partial registration behind.
    cleanup()
    return undefined
  }

  return cleanup
}
