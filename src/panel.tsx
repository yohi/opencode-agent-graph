import { For, Index, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { Plugin } from "@opencode/plugin/tui"
import { CliRenderEvents, type ScrollBoxRenderable } from "@opentui/core"
import type { Controller } from "./controller.ts"
import { planGraph, planTreeList } from "./graph-layout.ts"
import { cellWidth, formatDetails, formatParentLabel } from "./presentation.ts"
import {
  PANEL_NAME,
  captureNavigation,
  isOwnPanel,
  keepPanelFocus,
  navigateSelected,
  navigationMessage,
  panelKeyRun,
  panelKeysEnabled,
  panelLayout,
  sessionRouteID,
  settleNavigation,
  summaryLines,
} from "./registration.ts"
import { flattenTree, moveSelection, moveSelectionHorizontal, resolveSelection } from "./tree.ts"
import type { GraphNode, GraphSnapshot, SessionId, TreeRow } from "./types.ts"

type Context = Plugin.Context
type PanelInput = {
  readonly name: string
  readonly sessionID: string
  readonly width: number
  readonly presentation: "panel" | "fullscreen"
  readonly focused: boolean
  readonly focus: () => void
  readonly close: () => void
  readonly toggleFullscreen: () => void
}

const rowID = (index: number) => `${PANEL_NAME}.row.${index}`

const ASCII_BORDER = {
  topLeft: "+",
  topRight: "+",
  bottomLeft: "+",
  bottomRight: "+",
  horizontal: "-",
  vertical: "|",
  topT: "+",
  bottomT: "+",
  leftT: "+",
  rightT: "+",
  cross: "+",
}

/**
 * Native `session.panel` content. Rendered only for our own panel name (guarded by the slot
 * registration). Layout, focus, close, Escape and fullscreen belong to the host; this view only
 * binds Up/Down/Enter/f in a keymap layer limited to its own focused scrollbox while the host
 * reports the panel as focused. Navigation is human-triggered and read-verified.
 */
export function AgentGraphPanel(props: {
  readonly input: PanelInput
  readonly controller: Controller
  readonly context: Context
  readonly ascii: boolean
}) {
  let alive = true
  onCleanup(() => {
    alive = false
  })

  const [snapshot, setSnapshot] = createSignal<GraphSnapshot>(props.controller.snapshot())
  onCleanup(props.controller.subscribe((next) => setSnapshot(() => next)))

  // Lease follows the panel's session; released on change and unmount.
  let leaseSession: SessionId | undefined
  createEffect(
    on(
      () => props.input.sessionID,
      (sessionID) => {
        if (typeof sessionID !== "string" || sessionID.length === 0) return
        const release = props.controller.acquire(sessionID)
        leaseSession = sessionID
        onCleanup(() => {
          leaseSession = undefined
          release()
        })
      },
    ),
  )

  const rows = createMemo(() => flattenTree(snapshot()))
  const layout = createMemo(() => panelLayout(props.input.width))
  const plan = createMemo(() => planGraph(rows(), props.input.width, props.ascii))
  const treeList = createMemo(() => (plan() === undefined ? planTreeList(rows(), props.input.width, props.ascii) : []))
  // Keyed by ID so renderables survive snapshot updates and resizes.
  const nodeIDs = createMemo(() => plan()?.nodes.map((node) => node.id) ?? [])
  const placedByID = createMemo(() => new Map(plan()?.nodes.map((node) => [node.id, node])))
  const [selected, setSelected] = createSignal<SessionId | undefined>()
  const [notice, setNotice] = createSignal<string | undefined>()
  const [target, setTarget] = createSignal<ScrollBoxRenderable | undefined>()
  let navigating = false

  // Keep the selection by ID; fall back to the first row if it vanished (never navigates by itself).
  createEffect(() => {
    const next = resolveSelection(rows(), selected())
    if (next !== selected()) setSelected(next)
  })
  createEffect(
    on(selected, (id) => {
      if (id !== undefined) props.controller.observe(id)
    }),
  )
  createEffect(
    // Only when the selected ID (or the scroll target) changes: snapshot updates must not
    // pull a user's wheel scroll back. `rows` is read untracked inside `on`.
    on([selected, target], ([id, box]) => {
      if (id === undefined || box === undefined) return
      const index = rows().findIndex((r) => r.id === id)
      if (index < 0) return
      try {
        box.scrollChildIntoView(rowID(index))
      } catch {
        // Scrolling is cosmetic.
      }
    }),
  )

  const panelFocus = keepPanelFocus(
    props.context.renderer,
    CliRenderEvents.FOCUSED_RENDERABLE,
    () => props.input,
    target,
  )
  onCleanup(panelFocus.dispose)
  // The host may focus its box before it reports the panel focused, or before the target exists.
  createEffect(on([() => props.input.focused, target], () => panelFocus.check()))

  const keysEnabled = () => {
    const box = target()
    return alive && box !== undefined && panelKeysEnabled(props.input, box.focused)
  }
  const interactive = () => keysEnabled() && layout().mode !== "summary"

  const move = (delta: -1 | 1) => {
    const next = moveSelection(rows(), selected(), delta)
    if (next !== undefined) setSelected(next)
  }

  const enter = () => {
    if (navigating) return
    const router = props.context.ui.router
    const capture = captureNavigation(rows(), selected(), props.controller.snapshot(), router.current())
    if (capture === undefined) return
    navigating = true
    setNotice(undefined)
    void settleNavigation(
      navigateSelected(capture, {
        canNavigate: (id) => props.controller.canNavigate(id),
        proofValid: (proof) => props.controller.navigationValid(proof),
        stillCurrent: (c) =>
          interactive() &&
          alive &&
          leaseSession === c.routeSessionID &&
          isOwnPanel(props.input.name) &&
          selected() === c.id &&
          rows().some((r) => r.id === c.id) &&
          props.controller.snapshot().scope?.generation === c.generation &&
          sessionRouteID(router.current()) === c.routeSessionID,
        navigate: (destination) => router.navigate(destination),
      }),
      (result) => {
        if (alive) setNotice(navigationMessage(result))
      },
      () => {
        navigating = false
      },
    )
  }

  const fullscreen = () => props.input.toggleFullscreen()

  // Removed by the host when this component is disposed (layer returns void, not a disposer).
  props.context.keymap.layer(() => ({
    enabled: keysEnabled,
    target: () => target(),
    commands: [
      // Not interactive (summary width / unfocused) => run returns false and the Host keeps the key.
      { title: "Agent Graph: previous", group: "Agent Graph", bind: "up", run: panelKeyRun(interactive, () => move(-1)) },
      { title: "Agent Graph: next", group: "Agent Graph", bind: "down", run: panelKeyRun(interactive, () => move(1)) },
      {
        title: "Agent Graph: parent",
        group: "Agent Graph",
        bind: "left",
        run: panelKeyRun(interactive, () => {
          const next = moveSelectionHorizontal(rows(), selected(), -1)
          if (next !== undefined) setSelected(next)
        }),
      },
      {
        title: "Agent Graph: child",
        group: "Agent Graph",
        bind: "right",
        run: panelKeyRun(interactive, () => {
          const next = moveSelectionHorizontal(rows(), selected(), 1)
          if (next !== undefined) setSelected(next)
        }),
      },
      { title: "Agent Graph: open session", group: "Agent Graph", bind: "return", run: panelKeyRun(interactive, enter) },
      { title: "Agent Graph: toggle fullscreen", group: "Agent Graph", bind: "f", run: panelKeyRun(keysEnabled, fullscreen) },
    ],
  }))

  const theme = () => props.context.theme
  const sep = props.ascii ? " | " : " \u00b7 "
  const hint = props.ascii
    ? "Arrows select | Enter session | f full"
    : `\u2191\u2193/\u2190\u2192 select${sep}Enter session${sep}f full`

  const borderChars = props.ascii ? { customBorderChars: ASCII_BORDER } : {}
  const parentName = (row: TreeRow) => {
    const parent = rows().find((candidate) => candidate.id === row.node.parentID)
    return parent === undefined ? undefined : formatParentLabel(parent, rows(), props.ascii)
  }
  const selectedRow = createMemo(() => rows().find((row) => row.id === selected()))
  // Same one-cell scrollbar allowance as the graph plan, for the details.
  const usableWidth = () => layout().rowWidth - 1
  const title = () => {
    const orientation = plan()?.orientation
    if (layout().mode === "summary" || rows().length === 0) return "Agent Graph"
    if (orientation === "wide") return "Agent Graph / Wide"
    if (orientation === "vertical")
      return layout().mode === "compact" ? "Agent Graph / Compact" : "Agent Graph / Vertical"
    return "Agent Graph / Session Tree"
  }
  const statusColor = (status: GraphNode["currentStatus"]) => {
    // The theme's added-text green: `feedback.success` is nearly invisible on light panels.
    if (status === "running") return theme().diff.text.added
    if (status === "unknown") return theme().text.feedback.warning.base
    return theme().text.muted
  }

  const graphNode = (id: SessionId, index: () => number) => {
    const placed = () => placedByID().get(id)
    const status = () => rows()[index()]?.node.currentStatus ?? "unknown"
    const isSelected = () => id === selected()
    const color = (kind: string) => {
      // Running keeps its colour on the selection too; it stays legible there in light and dark.
      if (kind === "status" && status() === "running") return statusColor("running")
      if (isSelected()) return theme().text.selection
      if (kind === "status") return statusColor(status())
      return kind === "extra" ? theme().text.muted : theme().text.base
    }
    return (
      <box
        id={rowID(index())}
        position="absolute"
        left={placed()?.x ?? 0}
        top={placed()?.y ?? 0}
        width={placed()?.width ?? 0}
        height={placed()?.height ?? 0}
        border
        {...borderChars}
        borderColor={isSelected() ? theme().text.selection : theme().text.muted}
        backgroundColor={isSelected() ? theme().background.selection : "transparent"}
        flexDirection="column"
        paddingLeft={1}
        paddingRight={1}
      >
        <Index each={placed()?.lines ?? []}>
          {(line) => (
            <text fg={color(line().kind)} wrapMode="none" truncate>
              {line().text}
            </text>
          )}
        </Index>
      </box>
    )
  }

  /** Compact tree used when boxed nodes cannot fit; the highlight covers only the row's text. */
  const treeRow = (row: TreeRow, index: () => number) => {
    const isSelected = () => row.id === selected()
    const lines = () => treeList()[index()]?.lines ?? []
    return (
      <box
        id={rowID(index())}
        flexDirection="column"
        alignSelf="flex-start"
        width={Math.max(0, ...lines().map(cellWidth))}
        flexShrink={0}
        backgroundColor={isSelected() ? theme().background.selection : "transparent"}
      >
        <Index each={lines()}>
          {(line, i) => {
            // The first line names the agent; the rest are its evidence.
            const plain = () => (i === 0 ? theme().text.base : theme().text.muted)
            return (
              <text fg={isSelected() ? theme().text.selection : plain()} wrapMode="none" truncate>
                {line()}
              </text>
            )
          }}
        </Index>
      </box>
    )
  }

  return (
    <scrollbox ref={setTarget} focused={props.input.focused} flexGrow={1} scrollY stickyScroll={false}>
      <text fg={theme().text.base} wrapMode="none" truncate>
        {title()}
      </text>
      <For each={summaryLines(snapshot(), props.ascii)}>
        {(line) => (
          <text fg={theme().text.muted} wrapMode="none" truncate>
            {line}
          </text>
        )}
      </For>
      <Show when={layout().mode !== "summary"}>
        <box flexDirection="column" flexGrow={1}>
          <box flexGrow={1} />
          <Show when={plan() !== undefined} fallback={<For each={rows()}>{treeRow}</For>}>
            <box position="relative" width={plan()?.width ?? 0} height={plan()?.height ?? 0} flexShrink={0}>
              {/* Painted first, so nodes always cover their own cells. */}
              <text
                position="absolute"
                left={0}
                top={0}
                width={plan()?.width ?? 0}
                height={plan()?.height ?? 0}
                fg={theme().text.muted}
                wrapMode="none"
              >
                {plan()?.connectors.join("\n") ?? ""}
              </text>
              <For each={nodeIDs()}>{graphNode}</For>
            </box>
          </Show>
          <box flexGrow={1} />
        </box>
        <Show when={selectedRow()}>
          {(row: () => TreeRow) => (
            <box
              border
              {...borderChars}
              borderColor={theme().text.muted}
              title="Selected Agent"
              titleColor={theme().text.base}
              flexDirection="column"
              width={usableWidth()}
              flexShrink={0}
              paddingLeft={1}
              paddingRight={1}
            >
              <Index each={formatDetails(row().node, usableWidth() - 4, props.ascii, parentName(row()))}>
                {(line) => (
                  <text fg={theme().text.base} wrapMode="none" truncate>
                    {line()}
                  </text>
                )}
              </Index>
            </box>
          )}
        </Show>
        <Show when={notice()}>
          <text fg={theme().text.feedback.warning.base} wrapMode="none" truncate>
            {notice() ?? ""}
          </text>
        </Show>
        <text fg={theme().text.faint} wrapMode="none" truncate>
          {hint}
        </text>
      </Show>
    </scrollbox>
  )
}
