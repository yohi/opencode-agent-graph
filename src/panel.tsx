import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { Plugin } from "@opencode/plugin/tui"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { Controller } from "./controller.ts"
import { formatAgentLabel, formatDetails, formatGraphRow, formatParentLabel, formatRow } from "./presentation.ts"
import {
  PANEL_NAME,
  captureNavigation,
  isOwnPanel,
  navigateSelected,
  navigationMessage,
  panelKeyRun,
  panelKeysEnabled,
  panelLayout,
  sessionRouteID,
  settleNavigation,
  summaryLines,
} from "./registration.ts"
import { flattenTree, graphIndent, moveSelection, moveSelectionHorizontal, resolveSelection } from "./tree.ts"
import type { GraphSnapshot, SessionId } from "./types.ts"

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
  const [selected, setSelected] = createSignal<SessionId | undefined>()
  const maxDepth = createMemo(() => rows().reduce((depth, row) => Math.max(depth, row.depth), 0))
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

  return (
    <scrollbox ref={setTarget} focused={props.input.focused} flexGrow={1} scrollY stickyScroll={false}>
      <text fg={theme().text.base} wrapMode="none" truncate>
        {layout().mode === "summary"
          ? "Agent Graph"
          : layout().mode === "graph"
            ? "Agent Graph / Wide"
            : "Agent Graph / Session Tree"}
      </text>
      <For each={summaryLines(snapshot(), props.ascii)}>
        {(line) => (
          <text fg={theme().text.muted} wrapMode="none" truncate>
            {line}
          </text>
        )}
      </For>
      <Show when={layout().mode !== "summary"}>
        <For each={rows()}>
          {(row, index) => {
            const isSelected = () => row.id === selected()
            const parent = () =>
              row.node.parentID === undefined ? undefined : rows().find((candidate) => candidate.id === row.node.parentID)
            const parentName = () => {
              const p = parent()
              return p === undefined ? undefined : formatParentLabel(p, rows(), props.ascii)
            }
            const agentName = () => formatAgentLabel(row, rows(), props.ascii)
            // panelLayout owns the width tiers; graph fallback subtracts its own indent.
            const text = () => {
              if (layout().mode !== "graph")
                return formatRow(row, layout().rowWidth, props.ascii, agentName())
              const rowWidth = layout().rowWidth
              const offset = graphIndent(row.depth, rowWidth, maxDepth())
              const graph = formatGraphRow(
                row,
                rowWidth,
                maxDepth(),
                props.ascii,
                parent(),
                parentName(),
                agentName(),
              )
              if (graph !== undefined) return graph
              const fallback = formatRow(row, Math.max(0, rowWidth - offset), props.ascii, agentName())
              return { ...fallback, primary: `${" ".repeat(offset)}${fallback.primary}` }
            }
            return (
              <box
                id={rowID(index())}
                flexDirection="column"
                backgroundColor={isSelected() ? theme().background.selection : undefined}
              >
                <text fg={isSelected() ? theme().text.selection : theme().text.base} wrapMode="none" truncate>
                  {text().primary}
                </text>
                <Show when={layout().mode === "graph"}>
                  <text fg={theme().text.muted} wrapMode="none" truncate>
                    {`Status: ${text().status}`}
                  </text>
                </Show>
                <Show when={text().detail}>
                  <text fg={theme().text.muted} wrapMode="none" truncate>
                    {text().detail ?? ""}
                  </text>
                </Show>
                <Show when={isSelected()}>
                  <text fg={theme().text.muted} wrapMode="none" truncate>
                    Selected Agent
                  </text>
                  <For each={formatDetails(row.node, layout().rowWidth, props.ascii, parentName())}>
                    {(line) => (
                      <text fg={theme().text.base} wrapMode="none" truncate>
                        {line}
                      </text>
                    )}
                  </For>
                </Show>
              </box>
            )
          }}
        </For>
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
