import { For, createEffect, createSignal, on, onCleanup } from "solid-js"
import type { Plugin } from "@opencode/plugin/tui"
import type { Controller } from "./controller.ts"
import { SLASH_NAME, summaryLines } from "./registration.ts"
import type { GraphSnapshot } from "./types.ts"

type Context = Plugin.Context

/**
 * Additive `sidebar.content` summary. Observes only while mounted: the controller lease is
 * acquired for the current route session and released on route change / unmount.
 * A new generation is shown as Loading/Unknown by the controller's own snapshot.
 */
export function SidebarSummary(props: {
  readonly input: { readonly sessionID: string }
  readonly controller: Controller
  readonly context: Context
  readonly ascii: boolean
}) {
  const [snapshot, setSnapshot] = createSignal<GraphSnapshot>(props.controller.snapshot())
  onCleanup(props.controller.subscribe((next) => setSnapshot(() => next)))

  createEffect(
    on(
      () => props.input.sessionID,
      (sessionID) => {
        if (typeof sessionID !== "string" || sessionID.length === 0) return
        onCleanup(props.controller.acquire(sessionID))
      },
    ),
  )

  const theme = () => props.context.theme
  return (
    <box flexDirection="column" paddingTop={1}>
      <text fg={theme().text.base} wrapMode="none" truncate>
        Agent Graph
      </text>
      <For each={summaryLines(snapshot(), props.ascii)}>
        {(line) => (
          <text fg={theme().text.muted} wrapMode="none" truncate>
            {line}
          </text>
        )}
      </For>
      <text fg={theme().text.faint} wrapMode="none" truncate>
        {`/${SLASH_NAME} to open`}
      </text>
    </box>
  )
}
