# OpenCode Native Agent Graph — MVP Design Specification

- Date: 2026-12-21 (JST)
- Repository: `yohi/opencode-agent-graph`
- Original master: `84f0887737efc8f79b32d164ca7fd121902b26d4` (initial commit, LICENSE only)
- Remediation baseline: `feature/native-panel-mvp` at `804d7e6bf24764ebcdea34dae7a98bab9ee8a1af`; original design blob `187398f2724f7035985959606d09f1090c19bd38`
- Host: OpenCode 2.5.1 TypeScript/Solid/OpenTUI TUI with a local OpenCode 2.5.1 server, upstream `d98c6c183c72d0f9aa66108721b2a27c04936df2`
- Target release: 0.1.0 (goal, not release authorization)
- Status: DOCUMENT_REMEDIATED / IMPLEMENTATION_NOT_APPROVED / RUNTIME_NOT_VERIFIED
- Canonical normative MVP specification (English only): `docs/superpowers/specs/2026-12-21-opencode-agent-graph-mvp-design.md`
- Companion execution plan: [2026-12-21-opencode-agent-graph-mvp.md](../plans/2026-12-21-opencode-agent-graph-mvp.md). The plan derives its requirements from this specification, not an independent normative source.
- Owner decisions: Native Panel approach retained; SRG-001 A (TypeScript TUI/local same-version server only); SRG-002 A (explicit user-driven Host-standard UI persistence permitted); SRG-008 English canonical documents approved. SRG-001–008 document remediation only. Implementation, runtime, publication and repository write permissions are not granted.

## 1. Goal and success criteria

Provide a read-only TUI plugin that lets users observe the parent-child relationships, activity status, observed models, elapsed time and Tool activity of agents belonging to the same Root Session without leaving the OpenCode conversation. This is a concurrent observation view, not a replacement for Herdr pane management or the native Subagents Tab.

The first deliverable is a Session Graph: a tree of explicit session-parent relationships. A future Task DAG requires an authoritative source of explicit task execution dependencies. Never call a session-parent edge a task dependency.

### Scope

- Native Panel opened through `/agent-graph` and an additive Sidebar Summary (command/Palette entry is required; mouse action optional).
- Root/Child/Grandchild hierarchy, selection, scrolling, native Session navigation, Host resize and fullscreen.
- Agent, selected/current-observed/last-observed model, Running/Idle/Unknown, last execution outcome, time, Tool names and states; optional positive background Job observations.
- Accurate degradation on initial synchronization, Root change, reconnection, deletion, missing reads and failures.
- Independent MIT OSS running against the supported vanilla Host; no required Herdr, Justice, Freedom or tui-compact dependency.

### Non-goals

Server plugin, external process/database/network service or transmission, plugin-owned persistence, extra LLM calls, agent launch/stop/retry, permission/configuration change, private renderer manipulation, Session/Task writes, task scheduler, inferred DAG, definitive stall detection, independent Route or custom Dialog. Public Route/Dialog APIs exist but are deferred because the Native Panel suffices. Host UI persistence expressly permitted in §3.2 is not plugin-owned persistence.

## 2. Pinned technical evidence and supported deployment

The evidence below is a static source inspection at the pinned SHA, not evidence of runtime acceptance. The TypeScript TUI under `packages/tui` is the only target; the separate Rust TUI compatibility carrier, even at 2.5.1, has a different Panel path and lacks `data.job`. Rust, other versions, remote/attach or mixed-version server configurations are outside the MVP.

| Evidence | Contract / observation |
|---|---|
| [Public TUI Context](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/plugin/src/tui/context.ts) | data.on/listen, session list/get/root/family/status/sync, message list/get/sync, experimental job.list, slot/panel/router/dialog, keymap.layer, app.version |
| [Plugin definition](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/plugin/src/tui/plugin.ts) | Plugin.define setup/cleanup |
| [Host API](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/plugin/api.tsx) | Panel open/close/current, slot unregister, keymap lifecycle |
| [SessionFrame](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/component/session-frame.tsx) / [PanelHost](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/component/panel-host.tsx) / [Terminal selection](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/context/session-terminals.tsx) | Shared right pane, Host focus/size/fullscreen, persisted terminal selection clearing |
| [Sidebar](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/routes/session/sidebar.tsx) | sidebar.content/footer rendering |
| [Session schema](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/session.ts) / [Location schema](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/location.ts) / [Session protocol](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/protocol/src/groups/session.ts) | id/parentID/fork/projectID/location/agent/model/outcome/time; public location omits workspaceID |
| [Message schema](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/session-message.ts) | assistant agent/model/content/time, Tool name/state/time |
| [Session events](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/session-event.ts) | execution, step/first token, reasoning/text, Tool, retry and revert events |
| [Job schema](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/job.ts) | subagent sessionID/childSessionID/status; experimental |
| [Client](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/client/src/promise/generated/client.ts) / [Active handler](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/server/src/handlers/session.ts#L191-L198) | GET session.get/list(parentID,limit,cursor)/active; active IDs do not identify executions |
| [Solid Data Store](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/client/src/solid/data.ts) | cached family, default idle, event/snapshot races, revert truncation, job list is cached and empty does not prove synchronized |
| [Native SubagentsTab](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/routes/session/composer/subagents-tab.tsx) | session family, status, descendant jobs, selection/navigation |
| [Rust compatibility carrier](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/cli-rs/crates/plugin/src/pipe/compat/v2.ts) | separate implementation, not evidence of TypeScript parity |
| [TUI plugin discovery](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/plugin/discovery.ts), [TUI loader](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/plugin/context.tsx), [Host.resolve](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/plugin/src/host.ts), [configuration](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/config/index.tsx) | explicit local package target in TUI plugins array resolves ./tui via package exports, imports default Plugin definition, then setup |
| [Official plugin docs](https://opencode.ai/docs/build/plugins/cli/) | public entry point; pinned source takes precedence over changing docs |

Reference OSS (not runtime dependencies):
- [opencode-tui-compact/tui.tsx](https://github.com/yohi/opencode-tui-compact/blob/fd7e48d0ab20dc57b2b456932dd286ac855f56bf/tui.tsx): additive slots and status precedent; 2.5.1 typecheck record, not runtime acceptance; no private renderer modifications.
- [herdr-opencode-child-panes/v2-events.ts](https://github.com/yohi/herdr-opencode-child-panes/blob/e5a1aa0a509456078ab692d55d03f0f65bedf3cc/src/v2-events.ts): V2 event identification; do not copy pane idle normalization that loses outcome.
- [Justice/dependency-analyzer.ts](https://github.com/yohi/justice/blob/ea9b66a637aba9c641333ebb982be0c7ce51544b/src/core/dependency-analyzer.ts): explicit dependency analysis example; no verified public runtime DAG contract.
- [Freedom/native.ts](https://github.com/yohi/freedom/blob/b4c7e636ab68d4365fb3e23d8eda27a4f22533f7/src/native.ts): native agents/sessions; registration and permission features unnecessary.
- [omo-herdr-dag/model.mjs](https://github.com/jc01rho/omo-herdr-dag/blob/69f90a23bd3e01c39fbf092d56fa7ce984bd478a/src/model.mjs) / [render.mjs](https://github.com/jc01rho/omo-herdr-dag/blob/69f90a23bd3e01c39fbf092d56fa7ce984bd478a/src/render.mjs): MIT layout/character-width reference. No Senpi monkey patch, Herdr CLI or JSON snapshot; implement a small original tree flattening algorithm. Retain copyright/license if later copying code.

### 2.1 Host identity and loader gate (SRG-001)

The deployment gate must independently establish the actual TypeScript executable identity and the same-version local server it starts/uses (provenance, version, launch configuration, isolation and connection evidence). A version string alone is insufficient; no reliable public runtime flavor discriminator is established. The supported configuration is a deployment prerequisite, not a claim that the plugin detects every unsupported carrier. Do not install/enable it on an unverified configuration. If identity or requisite connection evidence cannot be established, mark BLOCKED. Do not probe private process/environment/renderer state.

Use the normal TypeScript TUI local package loader for pre-publication acceptance: in an isolated TUI configuration, set `plugins` to an array containing the absolute local package directory (or its file URL). The directory has the named package manifest with only the `./tui` export to `./src/tui.tsx`. The Host resolves and imports the default V2 Plugin definition; verify loader outcome separately from setup and successful UI registration using the Host plugin status and permitted observations. No registry publish, server plugin registration, or private loader bypass. This path is statically supported; the exact packaged executable, configuration location and actual loading are not yet verified.

After setup is reached, check exact `context.app.version` and required public API shape before any graph reads, slot/keymap registrations or timers. Required: client session get/list/active, data event subscription, data session message list/sync, slot, panel open/close/current, router current/navigate and keymap layer, plus required public view/panel input contracts as applicable. Missing required capabilities: no-op, optional single toast if supported; report BLOCKED for target Host. Optional job.list does not gate the core. On incompatible version or missing mandatory capabilities, setup must not start graph work. No import-time side effects; incompatible loaders may reject the module before setup, so the no-op guarantee is conditional on setup being reached. Do not claim that all incompatible binaries can load or that capability checks prove carrier identity. Reconnect only within the verified same-version local deployment; if its prerequisite is no longer established, stop observation until verified. No automatic fallback to another Host or private API.

## 3. UI and interaction contract

### 3.1 Sidebar

Append a compact Summary to `sidebar.content` via ui.slot; never replace existing slots or Composer. Show scoped Running/Idle/Unknown counts, Loading/Partial/Stale and the graph opening hint. Observe lightly only while Sidebar or Panel is mounted, with shared state. Mouse opening optional, slash/Palette required even when Sidebar is hidden or narrow.

### 3.2 Native Panel

Use `ui.slot({append:"session.panel", render})` with `ui.panel.open("opencode-agent-graph.session-tree",{presentation:"panel"})`. Render only the plugin's panel name. Command ID `opencode-agent-graph.open`, slash `agent-graph`, palette enabled, registered through public keymap.layer. Disabled outside Session routes. Root or Child route targets its verified Root. Explicit human opening only; false return produces a notice and stops.

```text
OpenCode session                     │ Agent Graph / Session Tree
                                     │ 2 running · 1 idle · 1 unknown
  [conversation / input]             │ Snapshot: partial
                                     │ ● Root  Kimi K2.7 Code [observed]
                                     │ ├─ ● Child A  GLM 5.3 Flash
                                     │ │    Running 42s · tool: edit
                                     │ ├─ ○ Child B [selected model]
                                     │ │    Idle · last: succeeded
                                     │ └─ ? Child C  model unknown
                                     │      └─ ● Grandchild
                                     │ ↑↓ select · Enter session · f full
```
Illustration only, not live data or a screenshot.

- Vertical tree with Unicode connectors and ASCII fallback; no overflow into adjacent columns, even with deep nodes. Sort by creation ascending, missing creation last, ID ascending as tie breaker; IDs are internal keys.
- Preserve selection by session ID through refresh/reorder; if removed, fall back to Root or first available node without navigating on the same event.
- Up/down, Enter native `ui.router.navigate({type:"session",sessionID})`, and f fullscreen only with own PanelInput.focused and the proper key target/focus; respect Host Escape/close, do not steal Dialog or input focus. Recheck existence and current Scope immediately before navigation, using the invalidation contract in §4.1. No navigation on failed or obsolete reads.
- Follow Host width/presentation, scrollbar and resize. Below 40 columns prioritize Agent and Status; below 24 show summary only. Handle Japanese, combining characters, wide cells and safe truncation. Directory difference/unknown indicator is required on node rows when width permits; retain it in the full detail layout. No private Renderable tree writes.
- Sidebar, Terminal and Panel share an exclusive right region. Their simultaneous independent display and automatic restoration are not promised. Never automatically open/close other plugins' panels. No custom Dialog; panel status and explicit toast for failure.

**Owner-approved Host UI persistence (SRG-002):** explicit human graph opening may clear the current Terminal selection as part of the native Host's panel switch, and the Host persists null in its session-terminal-selection store. This is an allowed client UI preference effect, not a Session/Task write or a plugin storage operation. The plugin must not call terminal selection APIs, patch storage, stop or alter PTYs, restore a previous selection, or open/close another plugin's panel by automation. Native selection of a Terminal may close the Graph according to Host behavior. With a selected Terminal, opening Graph is expected to replace the right pane and clear/persist selection; closing Graph leaves selection cleared unless the user independently selects a Terminal; reopening Graph without a new Terminal selection leaves it cleared; after a new explicit Terminal selection, another explicit Graph open may clear it again. Existing terminal process and session data must remain intact. Fullscreen/selection/navigation are allowed only as human-driven native UI operations; ownership-checked cleanup may close only this plugin's Panel. Acceptance must check the UI and saved selection using approved isolated evidence, not merely a ReadPort spy; no private storage writes by the plugin or unapproved observation of production state.

## 4. Architecture

```mermaid
flowchart TD
  H[OpenCode 2.5.1 TypeScript TUI] --> A[Public TUI / Client Read Adapter]
  A --> G[Scoped Session Graph Controller]
  G --> P[Pure projection / tree layout]
  P --> S[Sidebar Summary]
  P --> V[Native Panel]
  V --> N[Host UI navigation]
  D[Future explicit DAG provider] -. future .-> G
```

- Adapter: published SDK types and minimal projections; no private API, SQLite, logs/environment discovery or direct HTTP.
- Controller: one in-memory state per TUI Host, owning generation, Root, read coordination, lifecycle/revert/structure invalidation and publishing. Sidebar and Panel share one controller and never collect twice for the same Root.
- Projection: pure functions for Tree, state, model and elapsed semantics.
- View: SolidJS/OpenTUI with Host theme and public slot/keymap/panel/router.
- UI-only plugin, `./tui` export, Plugin ID opencode-agent-graph, candidate npm name @yohi/opencode-agent-graph (registry choice by Owner at release).

### 4.1 Scope, completeness, and navigation invalidation

Resolve current route sessionID through client.session.get, traverse parents, verify requested ID, complete parent chain, common projectID and no cycle. Root has no parentID; fork is a distinct relation, never a substitute. If Root cannot be resolved, Unknown/Scope unavailable, no previous Root reuse.

BFS from Root via client.session.list({parentID,limit:50}) and public continuation cursor. Verify each returned child's explicit parentID and projectID; duplicate/cycle/inconsistent or failed page yields Partial. Exclude unverified edges/nodes; never attach orphans to Root by guess. Root/Project membership depends only on verified explicit parent chain, not location equality. No unrelated root/project nodes.

The public get/list response carries Location.PublicRef.directory, not workspaceID. Compare valid public directory identifiers internally (no filesystem access, realpath or new workspace lookup). `locationRelation` = different-directory / same-directory / unknown relative to Root. A different directory on a verified child is allowed and labeled cross-location; same directory does not establish same Workspace/Worktree, and unknown/missing/uncomparable directory does not imply equality. No Workspace identity claim, directory/path exposure or parent inference. Label difference or unknown on node display (full-width detail at minimum, compact marker when room allows; summary-only width is exempt). Test same-directory unrelated Root exclusion independently of location label.

Native cached session.get/family/list may supplement already validated IDs, not prove full Family. Complete only after all pages of the current generation; not an atomic global server snapshot. Structure changes during acquisition make it Partial and trigger bounded refresh. Maintain membership and activity freshness separately.

**Navigation (SRG-003):** Controller holds a monotonic membershipRevision in each generation. On any observed structure event affecting a known member, candidate parent or ancestor, or an ambiguous event affecting the current verified chain, invalidate navigation synchronously before debounce or new publishing. A conflicting membership refresh also invalidates; unrelated proven-outside-scope events do not. A request snapshots generation/root, revision and target, then reads target and every ancestor with ID/project/parent checks and deadlines (§6). Compare revision throughout and at completion; return a token only if the path still belongs to the verified Scope. Unknown or failed read, deletion/move, changed generation/revision or missing chain rejects. The UI captures selected ID, route, focus and visible lease, awaits the token, verifies all still match, then checks token validity synchronously immediately before router.navigate with no await between final check and call. A deletion or move observed after target GET but before ancestor GET, or after token issuance before navigation, must suppress the call. This is an observed-invalidation guard, not atomic existence/navigation; an unobserved server change remains a residual race.

### 4.2 Execution state, evidence and background Job

| Display | Evidence and conditions |
|---|---|
| Running | fresh active() set contains this ID or a newer coherent execution.started within the current generation |
| Idle | fresh active set excludes ID or coherent terminal event |
| Unknown | no fresh active evidence, unresolved scope, failure/TTL, ordering conflict or shutdown |
| Last succeeded/failed/interrupted | coherent SessionInfo.outcome and time.idle or matching terminal event; separate from current running |
| Elapsed | current only with valid current execution-start evidence; previous duration only if start/end are demonstrably paired; otherwise unknown |
| Background activity (optional) | positive cached running job observation for a verified in-scope owner/child; explicitly cache-observed, not proof of complete job state |

Never use the default idle of data.session.status as sole evidence. Unknown is not idle/completed; Idle is not Completed. Status is the session loop, not descendant activity. Intersect the raw active set with verified Scope and discard the raw set. Subscribe before initial/reconnect reads; newer lifecycle events must win over obsolete snapshots. Inconsistent ordering/timestamps => Unknown and bounded re-read. Shutdown alone is not success.

**Execution evidence (SRG-004):** The Controller, not the pure projector, owns per-session ActivityEvidence: status, freshness, monotonic runRevision, optional currentStart (timestamp and provenance), lastOutcome/lastEnd and optional proven paired previousStart. Increment/invalidate on coherent new start, terminal, shutdown, reconnect, changed active state, conflicting timing or lost observation continuity (failure/TTL). A new start discards previous current model/Tool/timing evidence immediately. A fresh active set identifies running IDs only; it cannot identify a run or prove uninterrupted continuity. A transition to Running without a witnessed start yields unknown currentStart, even if an older SessionRecord.busyAt remains. Do not carry an old run across an active poll merely because the ID remains running. In particular, on each new active-only observation with no contemporaneous attributable start evidence, invalidate previous currentStart/current projections rather than asserting a continuous run. A new in-generation execution.started with a valid timestamp is a positive start anchor; accept event/model/Tool observations only when attributable to that anchor by time and order. An authoritative session.get may corroborate an anchor; time.busy alone (including a newer value) is not a current-run identity. If run identity/order cannot be established, degrade current fields, keep only independently verified last observations or selected model. The last completed outcome/end is independent; do not pair previous idle with a new busy. Terminal pairing requires coherent start and end of that run. Do not imply perfect detection of an unobserved A-to-B transition.

**Background Job (SRG-007):** data.job.list is experimental and may return an empty array before synchronization; public Context exposes no job sync/freshness guarantee. No additional endpoint or private sync. Only positive, validated cache observations with running status and owner and (if provided) child in Scope may be displayed as cache-observed, never confirmed current session running. Empty/missing/throw, invalid scope, stale/uncertain cache or terminal/deletion events yield unknown/hidden, never zero confirmed. Re-read the bounded current Root cache on acquisition, existing active tick and relevant job events when publicly available; discard job projection on terminal/removal, disconnect, generation or scope change and do not revive invalidated entries from an older cache. Reaccept only fresh positive evidence (coherent new/update event or changed validated cache record); no polling or requests beyond existing budgets. No full job history. If signals are absent or freshness cannot be established, hide. AC-04 separates mandatory state/metadata from this optional capability; absence of Job evidence is NOT_RUN/BLOCKED for the optional runtime observation (as applicable), not a core failure or proof of zero jobs.

### 4.3 Models, Tools and Revert

- Selected model = SessionInfo.model. Current observed model = same-session assistant.model or step.started.model attributable to verified current execution evidence; past validated assistant model = last-observed, not actual current. Never inherit Root model or infer from titles; show provider/model IDs without recommendation.
- Tool projection uses same-session assistant.content type=tool name/id/state/time or matching event, streaming/running/completed/error. Current only if valid execution evidence and boundary permits. Never carry previous running tools; show current running count and up to three representative names only when current attribution is established, otherwise unknown. No tool body, input/output, reasoning/text. Elapsed and model/tool absence are explicit Unknown, not zero or confirmed idle.
- Use data.session.message.list/sync, prioritize selected node when missing or evicted. No full history guarantee; total historical Tool counts excluded. Step/first token/reasoning/text/Tool/retry metadata may support future richer activity classification; Thinking/Responding/Waiting are deferred. Native agent field preferred, no title regex.
- **Revert (SRG-005):** Adapter projects session.revert.staged/cleared/committed as explicit scoped invalidation events (with only necessary boundary IDs), and reads the current public Session revert boundary. Controller owns a monotonic boundaryRevision per session. On any of these events immediately increment revision, drop already published message-derived models and Tools (including last-observed) and ignore pre-event reads; do not wait for membership poll. On staged, require verified boundary position in current ordered transcript and project strictly before it; missing boundary hides all message-derived fields. On cleared, do not revive stored projections; revalidate no active boundary plus fresh ordered transcript. On committed, verify truncation at the event boundary with fresh post-event read/cache sync; if boundary or post-commit evidence is unavailable, remain unknown. Do not compare lexical message IDs to infer transcript order. A missing/stale boundary or uncertain cache invalidates; fresh reading requires current session boundary and synchronized transcript in the same boundaryRevision, with event-race checks and conservative rejection when public reads cannot establish coherence. Commit may require waiting for cache update; no stale restoration. Selected model and independent execution status may remain if separately valid. Future reads may publish only after validated boundary, generation, runRevision (for current fields) and boundaryRevision checks.

## 5. Data model and future DAG

Logical types; the plan defines derived implementation signatures. All plugin state is memory-only. Sanitize displayed labels for control/ANSI/Bidi characters; never expose title/description/location path.

| Type | Fields |
|---|---|
| Scope | generation, rootID, projectID, rootLocationKey? (internal only) |
| SessionRecord | id, parentID?, projectID, locationKey?, agent?, selectedModel?, createdAt?, busyAt?, idleAt?, lastOutcome?, revertMessageID? |
| ActivityEvidence | status, freshness, runRevision, currentStart?, lastOutcome?, lastEnd?, pairedPreviousStart? |
| SessionMessages | minimal assistant/tool projections, boundaryKnown, boundaryRevision, runRevision for current attribution |
| GraphNode | id, parentID?, agent?, selectedModel?, observedModel?, modelProvenance, currentStatus, lastOutcome?, createdAt?, busyAt?, idleAt?, elapsedMs?, tools?, locationRelation |
| GraphEdge | kind=session-parent, from, to |
| GraphSnapshot | scope?, membershipRevision, nodes, edges, completeness, activityFreshness, observedAt?, reason?, backgroundRunningOwners? (positive only) |
| NavigationToken | generation, rootID, membershipRevision, targetID |
| TreeRow | id, depth, ancestorContinues, isLast, node |

Graph completeness = loading/complete/partial/unavailable; activityFreshness = fresh/stale/unknown. Do not hide Partial or Unknown. Optional current fields must distinguish unknown from a verified empty value. Raw record busy/idle timestamps are not current evidence by themselves.

Future DAG: distinct session and task namespaces, separate kind=task-dependency, explicit origin/runID and plan/execution correlation. Without explicit dependency data there is no DAG tab. Validate cycles, unresolved references and duplicate IDs; invalid DAG is not rendered. No generic provider framework or DAG algorithm in MVP.

## 6. Retrieval budgets, lifecycle and security

These are fixed initial design budgets, not measured performance.
- Max 250 nodes including Root; depth 16 (Root=0); page 50; 300 GETs per membership acquisition including ancestors; total 20s, individual read deadline 5s. Navigation uses bounded parent chain, 20s total/5s each. Any extra boundary corroboration reads use the same bounded read coordination, selected-node only, no unbounded retries.
- Membership periodic 30s, active poll 5s, stale at >=15s since last success; structure debounce 250ms. At most one membership, one active and one message synchronization in flight. Navigation/selected boundary reads must not overlap unboundedly (one pending navigation; selected-node corroboration serialized with message work). Stop cursor loops as Partial. Failure retries only next tick or explicit human refresh, no tight loop.
- If both views unmounted: stop subscriptions/timers. Reacquire a new generation on display; server.connected starts new generation; do not assume a public connection-state API. Use failure/TTL to degrade if disconnect not immediately observable.
- Route/Root change and unload abort previous generation requests where signals supported. Cache sync not abortable: ignore late results, never start parallel cache sync while old sync pending, degrade at deadline. Before publishing check generation/root, relevant membership/run/boundary revisions and validated scope. Revert and navigation invalidation occur immediately, before debounce.
- Fixed reason categories: READ_FAILED, TIMEOUT, SCOPE_UNAVAILABLE, LIMIT, CURSOR_LOOP, INCONSISTENT, UNSUPPORTED_HOST. No raw responses, prompts, Tool arguments/results, URL/secret logging or file persistence. Test evidence synthetic fixtures or summaries only.
- Host gate §2.1; no unsupported setup side effects. Fail-closed restricts graph display/navigation, not normal OpenCode execution.
- TypeScript/SolidJS/OpenTUI/OpenCode plugin/client dependencies; Host module resolution, no extra bundled Solid/OpenTUI. Verify published 2.5.1 types before implementation; compact precedent OpenTUI 0.9.13/Solid 1.9.17 is not acceptance evidence.
- Read-only means plugin reads and explicit human UI navigation/open/close/resize only, plus ownership-checked cleanup. Host-standard terminal selection persistence as described in §3.2 is allowed; no plugin-owned FS/storage/HTTP/process calls, execution APIs, config/permission changes, or secret persistence.

## 7. Acceptance criteria (AC)

| ID | Required check | Method |
|---|---|---|
| AC-01 | Exact TypeScript TUI/local same-version 2.5.1 deployment; unpublished package loader resolves/imports, setup reached, mandatory capability gate succeeds. Unsupported version/missing required APIs no-op if setup reached; incompatible loader outcome separate. | published typecheck, unit gate, isolated Host |
| AC-02 | Herdr-free /agent-graph opens Panel; additive Sidebar | live |
| AC-03 | Root/Child/Grandchild, empty Tree, pagination, cycle/missing, budget Partial | unit + live |
| AC-04 | Core: Running/Idle/Unknown, last outcome, selected/current/last model, elapsed, Tool state with attributable execution evidence and Unknown degradation. Optional: positive scoped background Job observations only; missing cache/API never zero and may be NOT_RUN/BLOCKED independently. | fixtures + authorized live observation |
| AC-05 | Missing/disconnected/failure/TTL/snapshot-event race/shutdown; A-to-B run with witnessed/missing start, revert staged/cleared/committed and missing boundary; no false idle/completed/current or reverted projections | unit + live where authorized |
| AC-06 | Selected native navigation, reject deleted/moved/switched/stale selection; invalidate during target/ancestor GET and just before navigate | unit + live |
| AC-07 | No unrelated Root/Project/Worktree inclusion; explicit legitimate child with different public directory labeled cross-location, unknown directory not same; no Workspace claim or path disclosure | unit + live where possible |
| AC-08 | resize/fullscreen, 24/40 cols, focus, close, unload cleanup; Terminal selected -> Graph opens and clears/persists selection, close/reopen leaves null until user selects Terminal; repeat after explicit reselection | unit + live isolated Host |
| AC-09 | Vanilla/Justice/Freedom/compact/Herdr external plugin coexistence not broken; native Terminal process/input remain intact, no automated panel interference | additive contract, permitted isolated combinations; untested NOT_RUN |
| AC-10 | No extra LLM, execution APIs, external communication or secret storage, no plugin persistence; verify allowed Host-only UI selection effect separately from read spy, no PTY/session data mutation | read spy, static allowlist, approved isolated UI and persisted-selection observation |

Record PASS/FAIL/BLOCKED/NOT_RUN separately for unit/static/runtime and optional observations. Core AC-01–08,10 not runtime verified without required live evidence. AC-09 untested combinations explicitly unverified. Missing optional job evidence does not reduce core AC coverage. Failure to reach minimum acceptance returns to Owner with impact and feasible limited correction; no independent review loop solely because of an untested item.

## 8. Residual risks and decision

Static evidence supports the scoped TypeScript API and local package path; actual executable/connection identity, published-type compilation, loader/setup, rendering/focus, model attribution, event/cache synchronization, persisted UI selection observation and isolated acceptance are NOT_VERIFIED. Public observations cannot make server existence and navigation atomic, guarantee delivery of every execution/revert event, distinguish all Workspaces or prove complete job state. Conservative degradation is mandatory. Deliver Tree + Native Panel first; future DAG, rich activity and persistence require separate decisions. Additional Host versions/flavors belong to the existing compatibility backlog, not this MVP.

The only authorization for this revision is remediation of the two documents. No source implementation, install, GitHub write, issue action, Commit/Push/Release, live Host launch, additional review or automatic next Task. Implementation and runtime remain gated. Stop at HUMAN_OWNER_IMPLEMENTATION_DECISION.

| Finding | Normative resolution |
|---|---|
| SRG-001 | §§2, 2.1, 6, AC-01 |
| SRG-002 | §3.2, §6, AC-08/09/10 |
| SRG-003 | §§3.2, 4.1, AC-06 |
| SRG-004 | §§4.2–5, AC-04/05 |
| SRG-005 | §§4.3–6, AC-04/05 |
| SRG-006 | §§3.2, 4.1, 5, AC-07 |
| SRG-007 | §§4.2, 5, AC-04 |
| SRG-008 | English canonical specification; plan is derived |
