import { Show } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"
import { createController } from "./controller.ts"
import { createReadPort } from "./native-read.ts"
import { AgentGraphPanel } from "./panel.tsx"
import { PLUGIN_ID, asciiOption, registerPlugin } from "./registration.ts"
import { SidebarSummary } from "./sidebar.tsx"
import type { Clock } from "./types.ts"

const clock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * Entry point (`./tui`). On an exact OpenCode 2.5.1 host: one shared controller per context,
 * an additive Sidebar summary, the own Native Panel content, and the `/agent-graph` command.
 * On any other host: no-op (see registerPlugin).
 */
export default Plugin.define({
  id: PLUGIN_ID,
  setup(context) {
    // Evaluated lazily so a non-target host reads nothing but app.version.
    const ascii = () => asciiOption(context.options)
    return registerPlugin(context, {
      createController: (ctx) => createController(createReadPort(ctx), clock),
      sidebar: (input, controller) => (
        <SidebarSummary input={input} controller={controller} context={context} ascii={ascii()} />
      ),
      panel: (input, controller) => (
        <AgentGraphPanel input={input} controller={controller} context={context} ascii={ascii()} />
      ),
      show: (when, render) => <Show when={when()}>{render()}</Show>,
    })
  },
})
