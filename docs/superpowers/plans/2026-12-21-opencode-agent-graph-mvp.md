# OpenCode Native Agent Graph MVP Implementation Plan

> **For agentic workers:** Only after explicit implementation approval, use superpowers:executing-plans to execute the tasks in order. Checkboxes track progress; no automatic subagents or independent review.

**Goal:** Display a read-only Session Graph in the OpenCode conversation, independent of Herdr, using the adopted Native Panel approach.

**Architecture:** additive Sidebar Slot and Native Panel; public Client/Data adapter, shared scoped Controller, pure projection/layout.

**Tech Stack:** TypeScript/TSX, SolidJS, OpenTUI, @opencode/plugin/tui, @opencode/client, Node.js 24 (development tests), npm, TypeScript compiler.

**Normative Spec:** [2026-12-21-opencode-agent-graph-mvp-design.md](../specs/2026-12-21-opencode-agent-graph-mvp-design.md). This English plan is an execution guide deriving all normative constraints and AC from that specification, not an independent source of truth. If a contradiction is found, stop the affected task and obtain Owner clarification; do not weaken the specification.

**Plan path:** `docs/superpowers/plans/2026-12-21-opencode-agent-graph-mvp.md`

**Repository:** yohi/opencode-agent-graph. Original master `84f0887737efc8f79b32d164ca7fd121902b26d4` (initial commit, LICENSE only). Remediation baseline `feature/native-panel-mvp`, `804d7e6bf24764ebcdea34dae7a98bab9ee8a1af`; original plan blob `6964b04406144a06160163643556dccf25e556e5`.

**Host:** TypeScript/Solid/OpenTUI TUI 2.5.1 with local same-version server, upstream `d98c6c183c72d0f9aa66108721b2a27c04936df2`; no Rust/remote/other version target.

**Status:** DOCUMENT_REMEDIATED / IMPLEMENTATION_NOT_APPROVED / ALL_TASKS_NOT_STARTED / HUMAN_OWNER_IMPLEMENTATION_DECISION.

Owner decisions: SRG-001 A, SRG-002 A, SRG-008 English canonical text; remediation SRG-001–008 is approved only for the two existing documents. No source code, install, GitHub writes, issue actions, Commit/Push, publication, runtime launch, new review or follow-on execution approved.

## Global constraints

Follow Spec §§1–7 throughout:
- Exact supported deployment of §2.1. Public APIs only. No fallback fork, private API or different version; conditional no-op after setup reaches the gate. Runtime flavor/connection is established independently at deployment, not by version or capability shape alone.
- Vanilla OpenCode; no mandatory Herdr/Justice/Freedom/compact dependency, server plugin, external DB/process/network, persistence or additional LLM call.
- Read-only observation plus explicit human-driven native UI operations and ownership-checked cleanup. Permit only the Host-standard UI selection persistence specified in §3.2; no plugin storage/FS/process/HTTP mutation, agent launch/stop/retry, permission/configuration change or Session/Task write. Do not modify native operations or Terminal processes.
- Session-parent edges only; no inferred task DAG or speculative provider framework.
- No prompt, Reasoning/Text, Tool input/output, title/description/location path in plugin display/log/persistence.
- Fixed resource limits from §6: 250 nodes, depth 16 (Root=0), page 50, 300 GETs per membership acquisition, 20s total and 5s individual deadlines; membership 30s, active poll 5s, TTL 15s, structure debounce 250ms; membership/active/message work one in-flight per category; selected corroboration serialized with message work and one pending navigation.
- Safety/authority/data issues fail-closed for affected observation or navigation, never block or alter native agent execution. Do not start independent review or correction loops. Execute only later explicitly authorized operations.

## Test focus (within the same implementation task, not an independent review)

1. Different Root/Project, orphans, cycles, forks, legitimate cross-directory child and unknown directory (T2/T4).
2. Structure changes during read, cursor loops, budget limit, navigation invalidation after successful target GET or token issuance (T2/T3/T5).
3. Snapshot/event races, shutdown, default idle, TTL; run A -> B with witnessed or lost start, no stale busyAt/Tool/model attribution (T3).
4. Staged/cleared/committed Revert, missing boundary, old in-flight results, optional Job cache without completeness, terminal updates, special characters (T3/T4).
5. Delayed reads after close/switch, other panels, narrow widths, dialog/input focus; Host UI persistence vs forbidden plugin writes (T4/T5/T6).
6. TypeScript deployment identity, public local loader, conditional setup gate, optional job capability (T0/T1/T5/T6).

## File structure

| File | Responsibility |
|---|---|
| package.json, package-lock.json, tsconfig.json, .gitignore | minimal package and pinned public types |
| src/types.ts | projected types, bounds, ReadPort |
| src/scope.ts | root resolution, BFS, pagination/boundary validation |
| src/native-read.ts | public SDK reader and event projection |
| src/activity.ts | state/model/time/Tool projection |
| src/controller.ts | generation/revisions, polls, subscription, cleanup |
| src/tree.ts | tree flattening, counts and selection |
| src/presentation.ts | safe labels, widths and interaction gating |
| src/sidebar.tsx, src/panel.tsx | UI |
| src/tui.tsx | Plugin entry/slot/keymap |
| test/*.test.ts | synthetic fixtures |
| README.md, docs/compatibility.md | usage and acceptance |
| LICENSE | existing MIT, unchanged |

The files above describe future implementation only. No such source or test files are created in the document remediation task.

## Internal contracts

Proposed derived internal signatures; implementation does not yet exist. All timestamps epoch milliseconds, IDs nonempty strings, SDK codec/type validation required. These are minimal projections, not replacement upstream schemas.

```ts
type SessionId = string
type Status = "running" | "idle" | "unknown"
type Outcome = "succeeded" | "failed" | "interrupted"
type Completeness = "loading" | "complete" | "partial" | "unavailable"
type Freshness = "fresh" | "stale" | "unknown"
type Reason = "READ_FAILED" | "TIMEOUT" | "SCOPE_UNAVAILABLE" |
  "LIMIT" | "CURSOR_LOOP" | "INCONSISTENT" | "UNSUPPORTED_HOST"
type ModelRef = { providerID: string; modelID: string }
type LocationRelation = "different-directory" | "same-directory" | "unknown"
type Scope = { generation: number; rootID: SessionId; projectID: string;
  rootLocationKey?: string }
type SessionRecord = {
  id: SessionId; parentID?: SessionId; projectID: string; locationKey?: string
  agent?: string; selectedModel?: ModelRef; createdAt?: number;
  busyAt?: number; idleAt?: number; lastOutcome?: Outcome;
  revertMessageID?: string
}
type Membership = {
  scope?: Scope; membershipRevision: number;
  records: readonly SessionRecord[]; completeness: Completeness; reason?: Reason
}
type StartEvidence = { at: number; source: "execution-started" } // GET may corroborate, not invent
type ActivityEvidence = {
  status: Status; freshness: Freshness; runRevision: number;
  currentStart?: StartEvidence;
  lastOutcome?: Outcome; lastEnd?: number; pairedPreviousStart?: number
}
type ToolObservation = { id: string; name: string;
  state: "streaming" | "running" | "completed" | "error";
  createdAt?: number; completedAt?: number }
type AssistantObservation = {
  messageID: string; model: ModelRef; agent?: string;
  createdAt?: number; completedAt?: number; tools: readonly ToolObservation[]
}
type SessionMessages = {
  assistants: readonly AssistantObservation[]; boundaryKnown: boolean;
  boundaryRevision: number; runRevision: number
}
type GraphNode = {
  id: SessionId; parentID?: SessionId; agent?: string;
  selectedModel?: ModelRef; observedModel?: ModelRef;
  modelProvenance: "current-observed" | "last-observed" | "selected" | "unknown";
  currentStatus: Status; lastOutcome?: Outcome;
  createdAt?: number; busyAt?: number; idleAt?: number; elapsedMs?: number;
  tools?: readonly ToolObservation[]; locationRelation: LocationRelation
}
type GraphEdge = { kind: "session-parent"; from: SessionId; to: SessionId }
type GraphSnapshot = {
  scope?: Scope; membershipRevision: number;
  nodes: readonly GraphNode[]; edges: readonly GraphEdge[];
  completeness: Completeness; activityFreshness: Freshness;
  observedAt?: number; reason?: Reason;
  backgroundRunningOwners?: readonly SessionId[]
}
type TreeRow = { id: SessionId; depth: number; isLast: boolean;
  ancestorContinues: readonly boolean[]; node: GraphNode }
type NavigationToken = { generation: number; rootID: SessionId;
  membershipRevision: number; targetID: SessionId }
type ReadEvent =
  | { kind: "connected" }
  | { kind: "structure"; sessionID: SessionId; parentID?: SessionId;
      action: "created" | "deleted" | "changed" }
  | { kind: "execution"; sessionID: SessionId;
      state: "started" | "succeeded" | "failed" | "interrupted" | "shutdown";
      at?: number }
  | { kind: "revert"; sessionID: SessionId;
      action: "staged" | "cleared" | "committed"; boundaryID?: string }
  | { kind: "job"; jobID: string; ownerID?: SessionId; childID?: SessionId;
      state: "positive" | "invalidated" }
  | { kind: "observation"; sessionID: SessionId }
type CachedRunningJob = { jobID: string; ownerID: SessionId;
  childID?: SessionId; recordKey: string }
type RawMessageProjection = {
  assistants: readonly AssistantObservation[]; boundaryKnown: boolean
}
type ReadPort = {
  get(id: SessionId, signal: AbortSignal): Promise<SessionRecord>
  children(parent: SessionId, cursor: string | undefined,
    signal: AbortSignal): Promise<{ records: readonly SessionRecord[]; next?: string }>
  active(signal: AbortSignal): Promise<ReadonlySet<SessionId>>
  messages(id: SessionId, record: SessionRecord,
    committedBoundaryID?: string): RawMessageProjection
  syncMessages(id: SessionId): Promise<void>
  cachedRunningJobs(root: SessionId): readonly CachedRunningJob[] | undefined
  subscribe(listener: (event: ReadEvent) => void): () => void
}
type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void }
```

Interpretation:
- locationKey is an internal identifier derived only from a validated public Location.PublicRef.directory; absent means unknown, not equality. No workspaceID assumed; no path displayed. Root and member relations are projected separately from membership.
- Controller stamps membershipRevision, runRevision and boundaryRevision, not the upstream adapter. Raw message projections are never published alone. Adapter checks the actual ordered transcript against the current record's revert boundary (and post-commit evidence where required); only project before a staged boundary. If public cache cannot establish a synced, coherent post-event transcript, boundaryKnown=false and no message-derived model/Tool is emitted. No lexical ID ordering. Controller stores the last observed committed boundary ID until revalidation, rejects stale completion and stamps a validated projection only when current. CurrentStart requires positive evidence under §4.2, not a raw busyAt.
- Tool absence in GraphNode means unknown; empty tools only if current execution and observation support confirmed empty in the observed projection, not a historical total. BackgroundRunningOwners omitted if no fresh positive cache observation; never publish an empty array as 'no background jobs'. recordKey is derived only from validated non-content job identity/status/version metadata available in public records; if not distinguishable, invalidated entries stay hidden pending coherent new event. No private Job sync, independent Job poll, or task-DAG framework.
- Navigation token remains revocable through the final synchronous UI check. Controller checks current scope, revision, membership and eligibility; UI checks current selection, focus, panel identity, lease and route as well. Neither claims atomic server existence.
- Freshness and current status are independent of last outcome. Projector receives explicit activity evidence; run boundaries and invalidation are Controller responsibilities.

---

## Task 0 — Authorization and pinned deployment gate

- [ ] Confirm Owner implementation scope. Current approval is document-only; this task has not started.
- [ ] Verify Repository, Branch, HEAD, working tree, design and plan identity. Baseline HEAD is the approved two-document commit; any future document-only correction must be explicitly applied/approved as the implementation starting point. If unexpected files, product changes or conflicting edits exist, stop and return to Owner; no unauthorized reset/clean/clone.
- [ ] Establish actual TypeScript TUI executable provenance/path/version 2.5.1, local server executable/version 2.5.1, configuration and connection identity with isolation. Confirm launch uses the TypeScript/Solid/OpenTUI entry, not the same-tag Rust compatibility carrier. Use normal release/build provenance and authorized CLI/config/connection evidence; no private data probing. If unavailable, BLOCKED, no enabling or graph reads. Do not treat app.version or API shape as a flavor proof. Identify the isolated TUI config path for the selected executable and the supported explicit local package directory entry in its `plugins` array (Spec §2.1); record the exact path/launch command for Task 6 without launching now. No remote/attach/mixed-version target.
- [ ] Confirm pinned upstream SHA and published @opencode/plugin/client/theme 2.5.1 metadata and types; confirm OpenTUI/Solid peer versions (compact record 0.9.13/1.9.17 candidates, not runtime evidence). Distinguish package metadata, compile evidence, loader outcome and runtime. No install until explicitly approved.
- [ ] Validate prerequisites for the normal local package loader (named package manifest, ./tui export, public plugin array, default V2 definition). Unpublished package must be loadable through this path, not a custom import shim or server plugin. Record unresolved details as BLOCKED when needed; no alternate private loader/Host/version.
- [ ] Required public APIs and optional job capability checked independently as in Spec §2.1; preflight cannot substitute for actual setup gate or runtime loading. Proceed to T1 only after implementation and installation permissions and relevant prerequisites are met.

## Task 1 — Package and type boundaries

**Files:** package.json, package-lock.json, tsconfig.json, .gitignore, src/types.ts, test/types.test.ts.

**Produces:** internal types above; `SUPPORTED_HOST="2.5.1"`; `supportsHost(version:unknown):boolean` (version predicate only, not flavor/server proof); `LIMITS={nodes:250,depth:16,page:50,requests:300,membershipDeadlineMs:20000,requestDeadlineMs:5000,membershipIntervalMs:30000,activeIntervalMs:5000,activeTtlMs:15000,debounceMs:250}`.

- [ ] Private development package, target 0.1.0, type=module, named candidate @yohi/opencode-agent-graph, exports './tui' -> './src/tui.tsx' (created in T5), MIT unchanged. Do not publish or finalize registry/name without permission. Distribution src/README/docs/LICENSE.
- [ ] Pin verified dependencies/peers in devDependencies and lockfile; Host resolves runtime Solid/OpenTUI rather than bundling a second copy. tsconfig strict/noEmit/allowImportingTsExtensions, JSX preserve and jsxImportSource '@opentui/solid' subject to published types confirmation. Pure layer supports Node 24 type stripping with .ts imports.
- [ ] Red: supportsHost("2.5.1") true, "2.5.0"/"2.5.2"/"2.5.1-preview"/undefined false; all LIMITS exact. Explicitly do not describe this as unsupported-loader or Rust detection.
- [ ] Scripts test='node --experimental-strip-types --test test/*.test.ts', typecheck='tsc --noEmit'. Authorized install/lockfile only. Observe expected red failure for unimplemented exports.
- [ ] Green: implement projection types/constants and version predicate; npm test and npm run typecheck. TUI entry may remain absent until T5. Commit only if separately authorized, otherwise leave worktree.

## Task 2 — Session Scope / bounded membership

**Files:** src/scope.ts, src/native-read.ts, test/scope.test.ts, test/native-read.test.ts.

**Consumes:** ReadPort, Membership, SessionRecord, LIMITS.

**Produces:** `resolveMembership(port:Pick<ReadPort,"get"|"children">,sessionID:SessionId,generation:number,signal:AbortSignal,clock:Clock):Promise<Omit<Membership,"membershipRevision">>`, `projectSession(value:unknown):SessionRecord|undefined`, `createScopePort(context:Context):Pick<ReadPort,"get"|"children">`. Controller owns revision stamping.

- [ ] Red fixtures:
  - Child C -> R, R -> C,S, C -> G: only R,C,S,G; unrelated Root X excluded.
  - 50 children + next cursor: next page, exact parentID/limit/cursor calls.
  - Repeated cursor, 251 nodes, depth 17, 301st GET, 20s deadline: stop before exceeding applicable bounds with Partial (unresolved Root => unavailable).
  - Requested ID mismatch, missing ancestors/cycle/different Project: unavailable, no previous Root records.
  - Invalid child parentID, duplicate/cycle/different Project: partial; exclude offending node/edge.
  - Fork without parentID => own root. Explicitly verified same-Project child in different directory included; same directory unrelated Root excluded. Valid public directory key compared to Root as different-directory, same-directory, or unknown for absent/uncomparable value. Missing directory must not invalidate an otherwise legitimate parent chain or claim same Workspace. Public records without workspaceID are normal; no inferred workspace/worktree identity. Assert no filesystem lookup or path leakage. T4 verifies labels.
  - Page error/not found/abort: Partial if scope verified, otherwise unavailable; fixed reason only.
  - Adapter only get/list with signal; no display retention of titles, permissions or paths (internal comparison key only).
- [ ] Red via npm test, then Green parent-chain validation -> BFS, visited/cursor sets and budgets. Initial parentID+limit=50, continuation per public cursor. Strict codec validation, no coercion of unknown input. Reject late completions after deadline. Distinguish location metadata from membership validation.
- [ ] npm test, npm run typecheck; local commit only if authorized.

## Task 3 — Activity projection / shared Controller

**Files:** src/activity.ts, src/controller.ts, src/native-read.ts, test/activity.test.ts, test/controller.test.ts, test/native-read.test.ts.

**Consumes:** T2 membership and scope port, Spec §§4.1–4.3, 5–6.

**Produces:**
- `projectGraph(membership:Membership,activity:ReadonlyMap<SessionId,ActivityEvidence>,observations:ReadonlyMap<SessionId,SessionMessages>,boundaryRevisions:ReadonlyMap<SessionId,number>,now:number,observedAt?:number):GraphSnapshot` (optional positive background owner summary attached by Controller).
- `createReadPort(context:Context):ReadPort`
- `createController(port:ReadPort,clock:Clock):Controller`
- Controller = `{acquire(sessionID:SessionId):()=>void; snapshot():GraphSnapshot; subscribe(listener:(snapshot:GraphSnapshot)=>void):()=>void; observe(sessionID:SessionId):void; canNavigate(id:SessionId):Promise<NavigationToken|undefined>; isNavigationValid(token:NavigationToken):boolean; refresh():void; dispose():void}`. acquire = visible-view lease; release idempotent; subscribe emits current value once then updates; observe prioritizes selected-node completion. Token check synchronous.

### Red fixtures (SRG-003–007 and preserved original tests)

- [ ] Fresh active set R,C => running, other verified member idle; missing/stale/failure => unknown; separate last outcome, no Idle=Completed equivalence.
- [ ] With witnessed current-start at 1000 and now 4000 elapsed=3000; missing/future/contradictory start unknown. Pair previous duration only if coherent same-run end; A idle/end plus B busy not paired.
- [ ] A has old busyAt/model/running Tool, then B start event (valid timestamp) with A cached: A not current, B observations only by credible event/time/order and runRevision; new run invalidates prior current projections immediately.
- [ ] A record remains but B is observed only via active set, including continuously running ID without witnessed new start: current start/model/Tool/elapsed unknown, no A current labels. A may be last-observed only with valid boundary; selected model separate. A newer raw busyAt alone is insufficient. Subsequent independently coherent start evidence can recover current projection. Old run messages and other Session tools never become current; ambiguous/absent times not current.
- [ ] Active request races started or terminal event: old snapshot cannot override newer evidence; conflicting time/shutdown => unknown and re-read, stale at 15000ms. Status freshness and runRevision preserved through projector.
- [ ] Boundary fixtures: stage revert after already published model/Tool (including last-observed) => immediately clear, increment boundaryRevision, invalidate pre-event reads; with known transcript position, reproject strictly before it only after current boundary/cache coherent. Unknown boundary => unknown message fields. Cleared => no stale restoration, require new coherent no-boundary read. Committed => invalidate, confirm post-event truncation in ordered transcript; unknown boundary/history or sync failure stays unknown. Non-orderable message IDs prove no lexical comparison. Delayed pre-revert message sync cannot republish even if same run or Root. No need to wait 30s poll. Independent selected model/status retained only when valid.
- [ ] R1 pending then acquire R2: no old-generation publish; final lease release/unload clears subscription, timer and abort; late nonabortable sync ignored; same Root two views one poll; no duplicate in-flight reads.
- [ ] Known-parent create => dirty/debounce250ms; member delete/change => immediate uncertainty and revision invalidation; unrelated proven outside event ignored. Structure event during acquisition => no Complete; connected creates new generation with unknown active.
- [ ] Navigation: scope outside/deleted/parent mismatch/failed read/generation change => no token. Valid verified path => token. Deliver target delete after successful target GET and before ancestor GET resolves, and ancestor move in same window: no valid token. Also deliver structural invalidation after token resolves but before UI check: isNavigationValid=false even if route/selection unchanged. T5 verifies router call count zero. Conflicting membership refresh, focus/lease switch invalidate relevant checks. No atomicity claim.
- [ ] Adapter validates exact public envelopes and IDs for structure, lifecycle, step/tool observation, server.connected and three revert events; unknown envelopes ignored. Active keys only. Minimal model/agent/time/Tool fields, no bodies; boundary validated with public Session record and ordered transcript. Missing/malformed boundary unknown.
- [ ] Background Jobs: empty unsynced cache -> omitted/unknown, no exact zero; absent API/throw -> omitted; positive running job with verified owner/child -> cache-observed marker only; outside scope or invalid/terminal record -> excluded. Terminal/removal update invalidates immediately, unchanged obsolete cached record cannot revive; genuinely new coherent positive observation can reappear. If no distinguishable record fingerprint/update or freshness evidence, remain hidden. Generation/reconnect/TTL/uncertainty clear projection. No hidden assumption that job cache has synced or fresh zero count. Optional capability outcome separate from core AC-04.
- [ ] Spy: allow only session get/list/active, message cache/sync, optional job cache read, subscribe. No extra private sync, prompt/content/args/result/reasoning/description raw values or execution/mutation API. Bound selected-node corroboration reads and ensure only current selection work.

### Green

- [ ] Run npm test to observe expected red failures, then implement pure graph projection. Intersect active IDs with current verified Scope; maintain explicit status/freshness and independent last outcome. Controller owns runRevision/currentStart; invalidate on new/coherence-lost run, new active-only observation without contemporaneous start evidence, terminal/shutdown/reconnect/failure/TTL/status transition as Spec §4.2. Current tool/model/elapsed only from verified same-run projection with matching runRevision and boundaryRevision. CurrentStart comes from witnessed timestamped execution.started; get may corroborate but never instantiate a current run from busyAt alone. Do not silently carry a prior start across unsupported active-only observation. Last outcome/lastEnd from coherent public record or terminal event; paired previous start only if evidence shows same run.
- [ ] Subscribe before initial read; reconcile newer lifecycle against older polls, unknown on conflict. Timers/bounds per Spec §6 and LIMITS. Each publish checks generation/root/relevant revisions; cache sync is nonabortable, late result ignored while pending, no replacement parallel sync. Retry only periodic tick or explicit refresh. Use fake clock.
- [ ] Message sync selected-node priority, max one pending and latest request waiting; other nodes use validated cache or unknown. Serialize current public Session record corroboration and sync within same selected work/deadlines, no unbounded history fetch. Controller increments boundaryRevision synchronously on staged/cleared/committed and discards both current and past Message projections. Keep only needed commit boundary ID and require fresh coherent public record and post-event transcript; revision guards prevent stale response publication. Do not assume a successful sync alone proves boundary or freshness; if the public read cannot prove it, remain unknown. Do not reconstruct data by ID order; clear on uncertain history. Recompute only after validation.
- [ ] Cache-only Jobs per Spec §4.2: re-read validated positive records on acquisition, existing active tick and relevant public Job events when available; no separate sync/poll. Track positive cache records and invalidation per job identity/record version in memory; drop on terminal/remove, uncertain scope/freshness or generation. Never resurrect from the same stale cache after observed terminal event; use new coherent positive event/changed record or stay unknown. Bound to current verified scope and existing processing budgets. No confirmed zero, distinguish unavailable capability from core.
- [ ] canNavigate: capture scope/generation/revision/id; target and ancestor read chain same project/IDs, current membership, total 20s/individual 5s, depth/one pending navigation. On any relevant known structure event (incl ambiguous affected chain) increment revision synchronously before debounce; on conflicting membership refresh likewise. Check before/after awaited reads, and return token only if still eligible. isNavigationValid checks same generation/root/revision and currently valid target, synchronous. On obsolete token no side effects. UI navigation in T5.
- [ ] npm test, npm run typecheck; local commit only if authorized.

## Task 4 — Tree layout / presentation

**Files:** src/tree.ts, src/presentation.ts, test/tree.test.ts, test/presentation.test.ts.

**Consumes:** GraphSnapshot, GraphNode, TreeRow.

**Produces:** `flattenTree(snapshot:GraphSnapshot):readonly TreeRow[]`, `summarize(snapshot:GraphSnapshot):{running:number;idle:number;unknown:number}`, `resolveSelection(rows:readonly TreeRow[],selectedID?:SessionId):SessionId|undefined`, `moveSelection(rows:readonly TreeRow[],selectedID:SessionId|undefined,delta:-1|1):SessionId|undefined`, `sanitizeLabel(value:string):string`, `formatRow(row:TreeRow,width:number,ascii:boolean):{primary:string;detail?:string}`, `canHandlePanelKey(focused:boolean,targetFocused:boolean,ownPanel:boolean,interactive:boolean):boolean`.

- [ ] Red R -> A -> G and R -> B depth [0,1,2,1], correct ancestorContinues/isLast; created ascending, missing last, same-time ID order; duplicate/cycle no infinite recursion, exclude orphan; empty rows/zero known session counts.
- [ ] Selection persists by ID on update/reorder; deletion -> Root/first; clamp ends, undefined empty; removed ID cannot navigate on same event.
- [ ] ANSI/ESC/Bidi/control sanitization, CJK/emoji/combining/long model ID no overflow; <24 summary only, 24–39 Agent+Status priority, >=40 detail. At full detail valid different-directory child labeled cross-location; unknown relation labeled unknown, same-directory never presented as same Workspace. Compact marker where room allows, no raw path in any width, summary-only exemption. Verify no unrelated Root in rows; scope fixtures from T2.
- [ ] Tool names max3, current/last/selected/unknown model labels, missing current elapsed/Tools rendered Unknown, no previous running Tool presented as current. Background optional positive cache-observed only; undefined never displays zero.
- [ ] Key guard all required true only, other Panel/input/Dialog false.
- [ ] npm test red, then pure DFS, connectors/ASCII fallback, conservative grapheme widths (public Host cell-width API if available), safe truncation; no DAG layout dependency. Narrow summary rendered by View without individual rows.
- [ ] npm test, npm run typecheck; local commit only if authorized.

## Task 5 — Native UI integration

**Files:** src/tui.tsx, src/sidebar.tsx, src/panel.tsx, test/plugin-contract.test.ts, README.md.

**Consumes:** createController/createReadPort/tree helpers and Spec §§2.1,3,4.1,6.

**Produces:** default `Plugin.define({id:"opencode-agent-graph",setup(context)})`, SidebarSummary, AgentGraphPanel and public ./tui export.

- [ ] Red registration descriptor/guard fixtures: unsupported version and missing required capability after setup reached => zero graph reads/slot/keymap/timer registration; optional job missing => core still eligible. Distinguish import/loader failure (not verified by setup fixture) from setup gate. Test no import-time effects. Only own Panel name renders, command disabled on Home/non-Session, panel.open false => toast if possible; slots append sidebar.content/session.panel, no replace. Use pure src/registration.ts if needed; actual loader T6.
- [ ] Green after red: @opencode/plugin/tui import, validate context.app.version and all mandatory callable public capabilities before creating Controller/graph work per Spec §2.1. Runtime view inputs validated at use; if necessary focus/presentation contracts cannot be established, omit affected controls and report BLOCKED, never use private tree. Optional Job not required. No claim that identical app.version/capability shape proves executable flavor or server version. Supported deployment is the T0/T6 verified prerequisite; no activation outside it. Register slot disposers and lifecycle; keymap.layer returns void, not a disposer.
- [ ] Command id opencode-agent-graph.open, slash agent-graph, palette true, Session only. Recheck route in run; explicit human invocation ui.panel.open("opencode-agent-graph.session-tree",{presentation:"panel"}), false => toast. No automatic open. Only native UI APIs, no direct Terminal or storage calls. Contract fixture verifies no selectTerminal/storage/mutation calls from plugin. Host-standard selection clearing/persistence per Spec §3.2 is allowed; its real effect is tested T6, not claimed from spy.
- [ ] Sidebar reactive acquire/subscription/cleanup, new generation on changed Root/route, loading/unknown; no acquisition when both views absent. Preserve host slots.
- [ ] Panel own name guard, PanelInput.sessionID/width/focused/presentation, Host theme, scrollbox. Up/down/Enter/f limited to own target focus. Respect Host close/fullscreen/focus/Escape; no private renderer. Missing public input gating => disable affected key and report BLOCKED.
- [ ] Enter captures selected ID, visible lease, active Panel/route/focus/generation; await canNavigate. Compare those still-current values and check isNavigationValid(token) synchronously immediately before ui.router.navigate({type:"session",sessionID:id}) with no intervening await. Deleted/moved, stale token/scope, changed lease/selection/route/focus or failed read => fixed failure status and no call. Spy regression: after target GET before ancestor GET completes deliver delete or ancestor move, router.navigate count=0; invalidate after token issuance before final check, likewise count=0. Valid unchanged target navigates once. No execution API or implied atomic server guarantee.
- [ ] Cleanup ownership-check panel.current, close only own Panel as needed, never close other plugin; dispose/release/slot unregister/Host keymap ownership, no route mutation on unload, no Terminal selection restoration.
- [ ] npm test, npm run typecheck, npm pack --dry-run --ignore-scripts confirm entry/source/license, not actual publication. README records supported deployment, exact local loading route when verified, state/Unknown limits, Host UI persistence and no other-version promise. English canonical README. No publish. Local commit only if authorized.
- [ ] Output static-verified MVP if evidence passes; runtime remains separate.

## Task 6 — Isolated Host acceptance (only with separate authorization)

**Files:** docs/compatibility.md, README.md if needed.

**Gate:** T0 verified actual TypeScript TUI 2.5.1 plus local 2.5.1 server identity, package identity, isolated config/data/workspace and no production impact. Explicit permission for install/launch/fixture execution and inspection of isolated UI selection state; only approved local/free model, synthetic data, approved budget. Missing prerequisite -> BLOCKED/NOT_RUN; no unauthorized billing, settings changes or retry. Record exact launch command and config path obtained in T0. No alternate Rust/remote/server version; no unapproved production observations.

- [ ] AC-01: normal unpublished local package path as Spec §2.1 and T0: set only authorized isolated TUI config `plugins` array to absolute local package directory or file URL; package manifest named, ./tui export, default Plugin definition. Confirm loader resolve/import result (Host plugin listing/status such as /plugins and approved observation), setup reached and required capability gate succeeded as separate evidence; then actual slot/command activation. Failed loader = BLOCKED/FAIL as observed, not a no-op PASS. Conditional unsupported-version/missing-API setup fixture only, no other-version install. Optional missing Job does not prevent core gate.
- [ ] AC-02: Herdr-free vanilla same-version isolated Host displays Sidebar and opens/closes /agent-graph Panel.
- [ ] AC-03 / AC-04: approved Root/Child/Grandchild, compare native Subagents/API, model/time/Tool/outcome and unknown handling. Mandatory execution evidence and metadata separate from optional cache-observed background Job; positive scope-validated job only if observable, otherwise record NOT_RUN/BLOCKED for optional subcheck with reason, no zero claim. Do not reduce core AC.
- [ ] AC-05: reopen/connect -> Loading/Unknown, failure/TTL/race/shutdown and A-to-B current fields per T3 fixture. Revert staged/cleared/committed and missing boundary fixture plus authorized live observations only; do not invoke mutation/revert/agent control from plugin. If live error/revert induction lacks permission or means, unit only, relevant live row NOT_RUN, not PASS. Synthetic fixture events are not proof of live delivery.
- [ ] AC-06 / AC-07: selected native route, deletion/ancestor movement during check via T5 fixture; live permitted route/root changes and legal different-directory Child marker, no unrelated roots/projects, unknown directory behavior; no path disclosure, no Workspace identity claim. If multi-worktree setup unapproved, unit only, associated live row NOT_RUN.
- [ ] AC-08: 24/40 cols, resize/fullscreen, focus, close/input/Dialog/Composer/unload. Explicitly select an authorized isolated existing Terminal, open Graph, confirm right pane switches and Host clears and persists null terminal selection, PTY remains intact; close Graph and reopen without user Terminal selection, confirm selection remains null, not auto-restored. Explicitly reselect Terminal (Host may close Graph), then explicitly open Graph again, confirm same effect. Check persisted selection through approved isolated Host evidence (read-only inspection of isolated Host storage by the acceptance operator if explicitly approved, never plugin writes or private API); if evidence unavailable record affected runtime subcheck NOT_RUN/BLOCKED, not PASS. No unauthorized Terminal creation/execution, production state or arbitrary restore.
- [ ] AC-09: vanilla required. Additive contract and permitted isolated coexistence with Justice/Freedom/compact/Herdr external plugin, native Composer/input and PTY intact, no automated other panel interference. Missing combinations NOT_RUN; do not install them unapproved or require Herdr.
- [ ] AC-10: read spy/static allowlist no prompt/create/update/remove/tool execution, no plugin FS/storage/external HTTP/process, no extra LLM requests in permitted observation. Host-only persisted UI selection is the narrow approved exception, not proof of plugin write; check it separately with AC-08 evidence and verify PTY and Session/Task data intact (approved synthetic test/observation). No raw real data, secret or traces in evidence, only counts/classifications. Unavailable runtime observation NOT_RUN.
- [ ] Record each AC's unit/static/runtime PASS/FAIL/BLOCKED/NOT_RUN and optional Job/combination subresults; Host/package/commit and local loader identity, permissions and residual risks. Human input breakage, serious misattribution, secret leak or execution API invocation => fail-close affected capability and return to Owner. Do not claim runtime verified when core required runtime evidence absent.
- [ ] Final npm test, npm run typecheck, npm pack --dry-run --ignore-scripts, only approved operations; record results, no publish or independent review.

## Completion matrix

| Spec/AC | Task | Evidence |
|---|---|---|
| AC-01 | 0,1,5,6 | identity/deployment, setup guard fixture, published typecheck, loader + live |
| AC-02 | 5,6 | additive slots + live |
| AC-03 / AC-07 | 2,3,4,6 | scoped and location fixtures + live |
| AC-04 / AC-05 | 3,4,6 | fake clock/events, run/revert/optional Job fixtures + permitted live |
| AC-06 | 3,4,5,6 | revision token/final router guard + live |
| AC-08 | 4,5,6 | width/key + Terminal UI/persistence evidence |
| AC-09 | 5,6 | additive + permitted coexistence |
| AC-10 | 2,3,5,6 | spy/allowlist + runtime observation with Host UI exception separately verified |
| Future DAG | 1,4 | preserve session-parent meaning, DAG not implemented |

## Remediation traceability (documentation only)

| Finding | Task/contract change |
|---|---|
| SRG-001 | Exact deployment and public local package loader (T0/T1/T5/T6), conditional setup gate, optional API |
| SRG-002 | Owner-approved Host UI persistence; contract spy and selected Terminal open/close/reopen/reselect evidence (T5/T6) |
| SRG-003 | membershipRevision/token and final synchronous guard, target/ancestor race fixtures (T3/T5) |
| SRG-004 | explicit ActivityEvidence and runRevision, A/B missed/witnessed start fixtures (T3/T4/T6) |
| SRG-005 | event/boundaryRevision invalidation, coherent post-event transcript required (T3/T6) |
| SRG-006 | public directory-only relation, explicit membership and label fixtures (T2/T4/T6) |
| SRG-007 | positive cached Job only, unknown absence, terminal invalidation and independent optional subcheck (T3/T4/T6) |
| SRG-008 | English canonical Spec; derived execution plan, no additional normative documents |

## Completion and stop

All Tasks NOT_STARTED. Here only the approved document remediation is complete. Implementation readiness still awaits Owner approval and applicable Task 0 prerequisites; no actual compile, test, package, load, runtime or acceptance executed. A plan is not a GO.

After future implementation approval, stop at T5 static results if runtime not authorized and leave T6 NOT_RUN. Do not confuse missing evidence with failure or pass. Noncritical unknowns may be backlog or limited progress with Owner decision; no automatic independent review/correction cycle. Release/publication/rollout/Issue operations separately authorized. Report achieved outputs, evidence, residual risks, unapproved items and smallest practical next choice; stop.

```yaml
overall_result: DOCUMENT_REMEDIATED
implementation_readiness: OWNER_APPROVAL_AND_TASK_0_PENDING
runtime_verification: NOT_RUN
checkpoint: HUMAN_OWNER_IMPLEMENTATION_DECISION
stop_here: true
next_task_started: false
```
