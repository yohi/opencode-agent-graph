import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const panelSource = readFileSync(new URL("../src/panel.tsx", import.meta.url), "utf8")

test("panel graph is centered between flexible spacers before the selected-agent footer", () => {
  assert.match(panelSource, /<scrollbox[^>]*flexGrow=\{1\}[^>]*scrollY/)

  const graphStart = panelSource.indexOf('<Show when={layout().mode !== "summary"}>')
  const flexibleRegion = panelSource.indexOf('<box flexDirection="column" flexGrow={1}>', graphStart)
  const upperSpacer = panelSource.indexOf("<box flexGrow={1} />", flexibleRegion)
  const graph = panelSource.indexOf('<Show when={plan() !== undefined}', upperSpacer)
  const lowerSpacer = panelSource.indexOf("<box flexGrow={1} />", graph)
  const details = panelSource.indexOf('<Show when={selectedRow()}>', lowerSpacer)

  assert.ok(graphStart >= 0, "graph mode should keep its existing summary-mode guard")
  assert.ok(flexibleRegion > graphStart, "graph and spacers should be in a flexible vertical region")
  assert.ok(upperSpacer > flexibleRegion, "an upper flexible spacer should precede the graph")
  assert.ok(graph > upperSpacer, "the graph should follow the upper spacer")
  assert.ok(lowerSpacer > graph, "a lower flexible spacer should follow the graph")
  assert.match(panelSource.slice(graph, lowerSpacer), /flexShrink=\{0\}/)
  assert.ok(details > lowerSpacer, "Selected Agent details should remain below the centered graph region")
})
