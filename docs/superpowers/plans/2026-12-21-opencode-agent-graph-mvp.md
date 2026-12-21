# OpenCode Native Agent Graph MVP Implementation Plan

> **For agentic workers:** 実装承認後に限り superpowers:executing-plans を用いて Task を順に実行する。チェックボックスは進捗記録用。独立レビュー・Subagent の自動起動は要求しない。

**Goal:** OpenCode 2.5.1 の会話画面に、Herdr 非依存の読み取り専用 Session Graph を表示する。

**Architecture:** additive Sidebar Slot と Native Panel。公開 Client/Data API を Adapter 経由で Scoped Controller に集約し、純粋関数で Tree と状態を射影する。

**Tech Stack:** TypeScript/TSX, SolidJS, OpenTUI, @opencode/plugin/tui, @opencode/client, Node.js 24（開発テスト）, npm, TypeScript compiler。

**Spec:** `docs/superpowers/specs/2026-12-21-opencode-agent-graph-mvp-design.md`

**Plan path:** `docs/superpowers/plans/2026-12-21-opencode-agent-graph-mvp.md`

**Repository:** yohi/opencode-agent-graph / 策定時 master `84f0887737efc8f79b32d164ca7fd121902b26d4` (Initial commit; LICENSE のみ)

**Host identity:** v2.5.1 / `d98c6c183c72d0f9aa66108721b2a27c04936df2`

**状態:** NOT_STARTED / HUMAN_OWNER_IMPLEMENTATION_DECISION

## Global Constraints

- Exact OpenCode 2.5.1。公開 API のみ。非対応版は no-op。他版や非公開 API に無断で切り替えない。
- Vanilla OpenCode、Herdr・Justice・Freedom・compact 非依存。Server Plugin、外部 DB/プロセス/送信、独自永続化、追加 LLM リクエストなし。
- 読み取りと人間の画面遷移だけ。Agent 起動・停止・再実行・権限変更、Session/Task 設定/書込禁止。既存 Native 操作を変更しない。
- Session 親子 Edge と将来の Task 依存 Edge を区別。MVP は session-parent のみ。DAG を推測しない。
- prompt、Reasoning/Text、Tool input/output、タイトル・description・location path を Plugin の表示/ログ/永続化に含めない。
- 250 nodes、depth 16（Root=0）、page 50、最大 300 GET/構造取得、総20秒、個別5秒。構造再同期30秒、active poll 5秒、TTL15秒、構造変更 debounce 250ms。各 membership/active/message 並行処理1。
- 今回は計画作成のみ。コード変更、GitHub 書込、Issue、依存 install、Commit/Push/Release、実機起動、追加レビュー、後続 Task は未承認。将来の明示承認に含まれる操作だけ実行。
- 重大な安全性・権限・データ保全問題は対象機能を fail-closed。既存作業を妨げず、独立レビュー/限定訂正の循環を自動開始しない。

## Review Focus（同一 Task のテスト対象。独立レビューではない）

1. 異なる Root/Project、孤児、循環、fork、合法 cross-location (T2)。
2. 取得中の追加/削除、cursor loop、上限途中 (T2/T3)。
3. snapshot/event 競合、shutdown、cache default idle、TTL (T3)。
4. 旧実行モデル/Tool、revert、特殊文字 (T3/T4)。
5. 閉じる/切替直後の遅延 read、他 Plugin Panel、狭幅、Dialog/input focus、削除直後 Enter (T4/T5)。

## File structure

| ファイル | 責務 |
|---|---|
| package.json, package-lock.json, tsconfig.json, .gitignore | 最小 package、公開型固定 |
| src/types.ts | 射影型、上限定数、ReadPort |
| src/scope.ts | Root 確定、BFS、ページ/境界検証 |
| src/native-read.ts | 公開 SDK Reader、イベント射影 |
| src/activity.ts | 状態/モデル/時刻/Tool 射影 |
| src/controller.ts | 世代、poll、購読、cleanup |
| src/tree.ts | Tree flatten、集計、選択 |
| src/presentation.ts | 安全なラベル、列幅、操作判定 |
| src/sidebar.tsx, src/panel.tsx | UI |
| src/tui.tsx | Plugin entry/slot/keymap |
| test/*.test.ts | 合成 fixture |
| README.md, docs/compatibility.md | 導入・受入 |
| LICENSE | 既存 MIT を変更しない |

## 内部契約

次の署名は Task 間の契約。型定義の実装は未実施。時刻は epoch ms、ID は空でない文字列。SDK の型/codec を尊重する。

```ts
type SessionId = string
type Status = "running" | "idle" | "unknown"
type Outcome = "succeeded" | "failed" | "interrupted"
type Completeness = "loading" | "complete" | "partial" | "unavailable"
type Freshness = "fresh" | "stale" | "unknown"
type Reason = "READ_FAILED" | "TIMEOUT" | "SCOPE_UNAVAILABLE" |
  "LIMIT" | "CURSOR_LOOP" | "INCONSISTENT" | "UNSUPPORTED_HOST"
type ModelRef = { providerID: string; modelID: string }
type Scope = { generation: number; rootID: SessionId; projectID: string;
  rootLocationKey: string }
type SessionRecord = {
  id: SessionId; parentID?: SessionId; projectID: string; locationKey: string;
  agent?: string; selectedModel?: ModelRef; createdAt?: number;
  busyAt?: number; idleAt?: number; lastOutcome?: Outcome;
  revertMessageID?: string
}
type Membership = {
  scope?: Scope; records: readonly SessionRecord[];
  completeness: Completeness; reason?: Reason
}
type ToolObservation = { id: string; name: string;
  state: "streaming" | "running" | "completed" | "error";
  createdAt?: number; completedAt?: number }
type AssistantObservation = {
  messageID: string; model: ModelRef; agent?: string;
  createdAt?: number; completedAt?: number; tools: readonly ToolObservation[]
}
type SessionMessages = {
  assistants: readonly AssistantObservation[]; boundaryKnown: boolean
}
type GraphNode = {
  id: SessionId; parentID?: SessionId; agent?: string;
  selectedModel?: ModelRef; observedModel?: ModelRef;
  modelProvenance: "current-observed" | "last-observed" | "selected" | "unknown";
  currentStatus: Status; lastOutcome?: Outcome;
  createdAt?: number; busyAt?: number; idleAt?: number; elapsedMs?: number;
  tools: readonly ToolObservation[]; crossLocation: boolean
}
type GraphEdge = { kind: "session-parent"; from: SessionId; to: SessionId }
type GraphSnapshot = {
  scope?: Scope; nodes: readonly GraphNode[]; edges: readonly GraphEdge[];
  completeness: Completeness; activityFreshness: Freshness;
  observedAt?: number; reason?: Reason;
  backgroundRunningOwners?: readonly SessionId[]
}
type TreeRow = { id: SessionId; depth: number; isLast: boolean;
  ancestorContinues: readonly boolean[]; node: GraphNode }
type ReadEvent =
  | { kind: "connected" }
  | { kind: "structure"; sessionID: SessionId; parentID?: SessionId;
      action: "created" | "deleted" | "changed" }
  | { kind: "execution"; sessionID: SessionId;
      state: "started" | "succeeded" | "failed" | "interrupted" | "shutdown";
      at?: number }
  | { kind: "observation"; sessionID: SessionId }
type ReadPort = {
  get(id: SessionId, signal: AbortSignal): Promise<SessionRecord>
  children(parent: SessionId, cursor: string | undefined,
    signal: AbortSignal): Promise<{ records: readonly SessionRecord[]; next?: string }>
  active(signal: AbortSignal): Promise<ReadonlySet<SessionId>>
  messages(id: SessionId): SessionMessages
  syncMessages(id: SessionId): Promise<void>
  runningJobOwners(root: SessionId): readonly SessionId[] | undefined
  subscribe(listener: (event: ReadEvent) => void): () => void
}
type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void }
```

locationKey は公開 LocationRef から生成する内部照合専用。boundaryKnown は revert 無し、または当該境界が cache 内で確認でき、その前だけを射影したとき true。境界欠損では false。背景 Job が取得不能なら backgroundRunningOwners を omit。Task DAG 用の汎用 Provider framework は実装しない。

---

## Task 0 — 承認・固定前提 Gate

- [ ] Human Owner の承認scopeを確認。現時点は未承認なので実行しない。
- [ ] Repository、Branch、HEAD、working tree、設計/計画の一致。策定時 HEAD から変化した場合、承認済み文書追加だけであることを確認。競合/製品の変更は Owner に戻す。reset/clean/clone の無断実行禁止。
- [ ] 固定 v2.5.1 と published @opencode/plugin/client/theme 2.5.1、OpenTUI/Solid peer version、公開型を確認。compact の記録では OpenTUI 0.9.13 / Solid 1.9.17 が候補。runtime と published metadata を区別。
- [ ] 必須 API/package 解決不成立なら BLOCKED、private API/Fork/別版へ変更しない。install が許可されている場合だけ Task 1 へ進む。

## Task 1 — Package と型境界

**Files:** package.json, package-lock.json, tsconfig.json, .gitignore, src/types.ts, test/types.test.ts。
**Produces:** 上記 types、`SUPPORTED_HOST="2.5.1"`、`supportsHost(version:unknown):boolean`、`LIMITS={nodes:250,depth:16,page:50,requests:300,membershipDeadlineMs:20000,requestDeadlineMs:5000,membershipIntervalMs:30000,activeIntervalMs:5000,activeTtlMs:15000,debounceMs:250}`。

- [ ] Package は private 開発中、version 0.1.0 目標、type=module、exports './tui' -> './src/tui.tsx'（T5で実体作成）、既存 MIT。候補 npm 名 @yohi/opencode-agent-graph は公開 Registry/名前の最終確認まで未公開。配布物は src/README/docs/LICENSE。
- [ ] 確認済み dependency/peer を exact で devDeps と lockfile に固定。Host の Solid/OpenTUI は runtime module resolution を用い bundle しない。tsconfig strict/noEmit/allowImportingTsExtensions、JSX preserve + jsxImportSource '@opentui/solid'（実際の刊行型との整合を確認）。純粋層は Node 24 type stripping に対応、.ts import を利用。
- [ ] Red: supportsHost("2.5.1")=true、"2.5.0","2.5.2","2.5.1-preview",undefined=false、LIMITS の全値一致を test。
- [ ] scripts: test=`node --experimental-strip-types --test test/*.test.ts`、typecheck=`tsc --noEmit`。承認された install/lock 作成を行い、`npm test` の export 未定義による fail を確認。
- [ ] Green: types と定数を実装し `npm test`, `npm run typecheck`。T5 まで entry 未作成は許容。Commit 承認がある場合だけ局所 Commit、ない場合は working tree に保持。

## Task 2 — Session Scope / bounded membership

**Files:** src/scope.ts, src/native-read.ts, test/scope.test.ts, test/native-read.test.ts。
**Consumes:** ReadPort, Membership, SessionRecord, LIMITS。
**Produces:** `resolveMembership(port:Pick<ReadPort,"get"|"children">, sessionID:SessionId, generation:number, signal:AbortSignal, clock:Clock):Promise<Membership>`、`projectSession(value:unknown):SessionRecord|undefined`、`createScopePort(context:Context):Pick<ReadPort,"get"|"children">`。

- [ ] Red fixture tests:
  - child C -> R、R -> C,S、C -> G: 取得 IDs R,C,S,G、別 Root X は混入なし。
  - 50 child + next cursor: 次ページ取得、parentID/limit/cursor の正確な呼出を spy で確認。
  - cursor repeat、251 node、depth17、 GET 301回目、総20s 経過: 上限を超える前に Partial で停止。
  - requested ID mismatch、親鎖欠損/cycle/Project 違い: unavailable、前 Root records は無し。
  - 不正 child parentID、重複/cycle、別 Project: partial、当該 edge/node 除外。
  - fork あり parentID なし: 自身が root。別 location の同 Project child は明示親経路のみ許可、同 directory の別 Root は除外。
  - page error/not found/abort: partial（scope 未確認なら unavailable）、raw error 不表示。
  - adapter: get/list 以外呼ばず signal を渡す。title/permissions/path を表示用に保持しない。
- [ ] `npm test` で未実装による fail を確認。
- [ ] Green: 親鎖検証→BFS、cursor set/visited set/budget、case ごとの reason。初回 list は parentID + limit=50、以後は公開 cursor に従う。unknown input を coercion せず、page/error/abort を分類。deadline 後の完了は無視する。
- [ ] `npm test`, `npm run typecheck`。局所 Commit は承認時のみ。

## Task 3 — Activity projection / shared Controller

**Files:** src/activity.ts, src/controller.ts, src/native-read.ts, test/activity.test.ts, test/controller.test.ts, test/native-read.test.ts。
**Consumes:** Task 2 の membership と ScopePort。
**Produces:**
- `projectGraph(membership:Membership, activity:ReadonlyMap<SessionId,Status>, freshness:Freshness, observations:ReadonlyMap<SessionId,SessionMessages>, now:number, observedAt?:number):GraphSnapshot`
- `createReadPort(context:Context):ReadPort`
- `createController(port:ReadPort,clock:Clock):Controller`
- Controller = `{acquire(sessionID:SessionId):()=>void; snapshot():GraphSnapshot; subscribe(listener:(snapshot:GraphSnapshot)=>void):()=>void; observe(sessionID:SessionId):void; canNavigate(id:SessionId):Promise<boolean>; refresh():void; dispose():void}`。acquire は visible view lease、release は冪等、subscribe は現在値を1回＋更新時発行。observe は選択ノードの補完優先。

- [ ] Red:
  - active未取得/stale/失敗は unknown、fresh snapshot に R,C があれば running/他 idle。idle と last succeeded は別、running と過去 outcome も別。
  - busyAt=1000 now=4000 => elapsedMs=3000、欠損/未来/逆転は undefined。last run の時刻と current を混同しない。
  - childの busyAt 以降 assistant.model は current-observed、過去だけ last-observed、revert 未確認は selected/unknown、selected を actual としない。過去の running tool や他 Session の Tool を current にしない。時刻不明は current と断言しない。
  - active request中 started 到達、古い empty set が resolve しても running を上書きしない。terminal と古い active set も同様。shutdown/時刻矛盾は unknown で再読込。TTL15000ms で unknown。
  - R1 待ちから R2 acquire、旧 generation resolve は publish 不可。最後の lease release / unload => unsubscribe/clear timer/abort、cache sync の遅延結果は無視。複数 view 同 Root の poll は1。
  - known parent の child create => dirty debounce250ms、known delete/change => 即不確実化。別 Root イベントは表示更新なし。取得中の構造変化は complete として発行しない。server.connected は新世代/active unknown。複数 tick で同一種類の request が重複しない。
  - navigation guard: scope 外/削除/再取得 fail/世代変更/親 mismatch => false、valid selected => true。
  - native adapter: session.created/deleted/変更、execution lifecycle、step/tool observation、server.connected の型と ID を厳密に確認。unknown envelope は無視。active は Object.keys を set 化。messages は assistant model、time、tool name/id/state/time のみ。revert 境界確認。running Job owner は scope 内のみ。job API 欠損/throw => undefined。
  - spy: get/list/active、message cache/read sync、job read、event subscribe 以外呼ばない。prompt/content/args/result/Reasoning/description 生値なし。
- [ ] `npm test` で未実装テスト fail。
- [ ] Green: projector は純粋、active結果を scoped ID に限定、fresh snapshot の後に受けた lifecycle を適用。未確定・矛盾 ID は unknown の map entry。shutdown は success にしない。取得中に受けた event を古い snapshot が上書きしない。job は補助集計で本人 running と同義にしない。
- [ ] Controller は subscribe を初回取得より先に開始。membership30s、active5s、TTL15s、debounce250ms、各 in-flight1、Clock は fake で検証。世代・lease・現在 route の対応を publish 前に確認。Client signal/deadline を活用。cache sync は abort 非対応のため期限後も新規同期を重ねず、表示を劣化。再試行は定期 tick/明示 refresh。
- [ ] message sync は選択ノード優先、最大1。同時の選択要求は最新1件のみ待機。未同期の他ノードは cache 射影か unknown。全履歴の一括 fetch は禁止。取得済みメッセージは生値を独自保存しない。
- [ ] canNavigate は現在の scope に存在する対象を get し親 chain/Project/ID を現世代で再確認、5秒個別/20秒総 deadline、世代変更や欠損で false。UI 遷移自体は T5。
- [ ] `npm test`, `npm run typecheck`。局所 Commit は承認時のみ。

## Task 4 — Tree layout / presentation

**Files:** src/tree.ts, src/presentation.ts, test/tree.test.ts, test/presentation.test.ts。
**Consumes:** GraphSnapshot, GraphNode, TreeRow。
**Produces:** `flattenTree(snapshot:GraphSnapshot):readonly TreeRow[]`、`summarize(snapshot:GraphSnapshot):{running:number;idle:number;unknown:number}`、`resolveSelection(rows:readonly TreeRow[],selectedID?:SessionId):SessionId|undefined`、`moveSelection(rows:readonly TreeRow[],selectedID:SessionId|undefined,delta:-1|1):SessionId|undefined`、`sanitizeLabel(value:string):string`、`formatRow(row:TreeRow,width:number,ascii:boolean):{primary:string;detail?:string}`、`canHandlePanelKey(focused:boolean,targetFocused:boolean,ownPanel:boolean,interactive:boolean):boolean`。

- [ ] Red: R -> A -> G、R -> B の depth=[0,1,2,1]、ancestorContinues/isLast を assert。createdAt同値 ID昇順、時刻不明末尾、duplicate/cycle で無限再帰なし、孤児は除外。empty rows/0 counts。
- [ ] Red: update/reorder でも selected ID 維持、delete A -> Root/先頭、上下端 clamp、空は undefined。消失 ID で遷移不可。
- [ ] Red: ANSI/ESC/Bidi/control除去、CJK/emoji/結合文字/長い model ID で cell overflow 無し。24未満 summaryのみ、24〜39 は Agent+Status、40以上 detail。Tool 最大3、current/last/selected/unknown ラベルを区別。
- [ ] Red: key guard は全trueのみ true、他 Panel/入力/Dialog は false。
- [ ] `npm test` で Redを確認。Green: 純粋 DFS・接続線/ASCII fallback、grapheme幅の保守的計算（公開 Host cell幅 API が使える場合はそれを優先）、長い表示の切詰め。外部 DAG layout library なし。狭幅 summary はViewで個別行を描画しない。
- [ ] `npm test`, `npm run typecheck`。局所 Commit は承認時のみ。

## Task 5 — Native UI 統合

**Files:** src/tui.tsx, src/sidebar.tsx, src/panel.tsx, test/plugin-contract.test.ts, README.md。
**Consumes:** createController/createReadPort/Tree helpers。
**Produces:** `Plugin.define({id:"opencode-agent-graph",setup(context)})`、SidebarSummary、AgentGraphPanel、公開 ./tui entry。

- [ ] Red: pure registration descriptor / guard fixture: non-target host は register/read 無し、own panel name のみ render、home command disabled、panel.open false で failure toast。slot は append sidebar.content/session.panel、replace 不使用。必要なら純粋な registration descriptor を src/registration.ts に抽出。TSX runtime の load は T6 で検証し、fixture で実機 PASS としない。
- [ ] `npm test` で Red確認。Green: `@opencode/plugin/tui` import、setup version gate → context ごと Controller1件。Slot disposer を保持。Keymap.layer は void を返すので disposer扱いしない。Host/component lifecycle を利用。
- [ ] command: id opencode-agent-graph.open, slash {name:"agent-graph"}, palette:true。Session Route のみ enabled。run 内で route を再確認し ui.panel.open("opencode-agent-graph.session-tree",{presentation:"panel"})。false なら toast。自動openなし。
- [ ] Sidebar: reactive subscription/acquire と cleanup、Root/Route変化、新世代では Loading/Unknown。非表示で取得しない。起動案内と summary、既存 slotを残す。
- [ ] Panel: own name guard、PanelInput.sessionID/width/focused/presentation、Host theme、scrollbox。上下/Enter/f は own target focus に限定。Host の close/fullscreen/focus と Escape を尊重。公開APIのみでは scope を安全に制御できないと判明した場合は当該キーを無効化して Owner に報告（該当受入 BLOCKED）。Renderer内部操作なし。
- [ ] Enter: selected ID/世代を capture、await canNavigate、同じ選択/lease/route を確認した場合だけ router.navigate({type:"session",sessionID:id})。失敗時は固定分類表示、実行系 API禁止。
- [ ] cleanup: 自 Plugin の panel のみ ui.panel.current で所有確認して必要時 close、他 Plugin を閉じない。release/dispose/slot unregister/Host keymap ownership。No route mutation on unload。
- [ ] `npm test`, `npm run typecheck`, `npm pack --dry-run --ignore-scripts` で entry/source/license を確認。実際の公開設定を確認した README と状態の意味/制約を記載。publishは禁止。局所 Commit は承認時のみ。
- [ ] 成果: 静的検証済みMVP。実機未確認を残す。

## Task 6 — 隔離 Host での受入（別途実行許可の範囲内）

**Files:** docs/compatibility.md, 必要時 README.md。
**Gate:** 2.5.1 actual executable、隔離 config/data/workspace、既存 production root への影響なし、実機起動/導入の明示承認。実行を伴う fixture は承認済み local/free モデル・非機密データ・予算のみ。不成立は BLOCKED/NOT_RUN、課金・設定変更・再実行は無断で行わない。

- [ ] AC-01/02: Herdr無しのisolated 2.5.1で load、Sidebar、/agent-graph、Panel 開閉。非対応版は unit で確認、別版インストール不要。
- [ ] AC-03/04: 許可済み Root/Child/Grandchild、Native Subagents表示/API と照合、観測model/time/tool/outcome/背景job。IdleとCompleted を混同しない。
- [ ] AC-05: 再表示/再接続で loading/unknown、実機エラー誘発が未承認なら unit のみ、runtime行はNOT_RUN。snapshot race/TTL等は fake clock fixture。
- [ ] AC-06/07: 選択→Native Route、別Root切替、他Projectの混入なし、合法cross-location。複数Worktreeが未承認ならunitのみ/該当runtimeはNOT_RUN。
- [ ] AC-08: 24/40 columns、resize、fullscreen、閉じる、入力/Dialog、Composer既存操作、unload cleanup。本来のNative Agentを停止しない。
- [ ] AC-09: Vanilla必須。既存Justice/Freedom/compact/外部ペインpluginの許可済み隔離環境が利用できる場合のみ最小の共存確認。未導入なら無断追加せずNOT_RUN。Herdrは必須にしない。
- [ ] AC-10: read-only spy/静的allowlist、no prompt/create/update/remove/tool、no FS/外部HTTP/proc。許可された観測で追加LLMリクエスト無し。実データ・機密・生トレースは収集せず件数/分類のみ。観測手段がないruntime行はNOT_RUN。
- [ ] AC別に unit/static/runtime PASS/FAIL/BLOCKED/NOT_RUN、Host/package/commit identity、残余リスク。人間の入力破壊、重大誤帰属、機密漏えい、実行API呼出は対象機能を停止しOwnerへ戻す。
- [ ] 最終 `npm test`, `npm run typecheck`, `npm pack --dry-run --ignore-scripts` の結果を記録。許可された操作だけ行う。追加独立レビューを起動しない。

## Completion matrix

| Spec/AC | Task | Evidence |
|---|---|---|
| AC-01 | 0,1,5,6 | gate + typecheck + live |
| AC-02 | 5,6 | additive slots + live |
| AC-03,07 | 2,3,4,6 | scoped fixtures + live |
| AC-04,05 | 3,4,6 | fake clock/events + live |
| AC-06 | 3,4,5,6 | guard + live |
| AC-08 | 4,5,6 | width/key + live |
| AC-09 | 5,6 | additive + permitted coexistence |
| AC-10 | 2,3,5,6 | spy/allowlist + runtime observation |
| Future DAG | 1,4 | session-parent の意味保持。DAG未実装 |

## 完了と停止

本計画作成時は全Task NOT_STARTED。今回の完了条件は設計書と計画書の作成・相互整合確認のみ。次工程を開始しない。

承認後も実機許可無しならTask5の静的結果までで停止しTask6はNOT_RUN。受入結果の非実施・失敗・未知を混同しない。重大でない未確認は限定前進またはBacklog、独立レビュー/是正循環を自動実行しない。Release/公開/Rollout/Issue操作は別承認。実装段階の結果は達成事項、検証、残余リスク、未承認事項、最小の次の選択肢を記録して停止。

```yaml
overall_result: PLAN_READY
checkpoint: HUMAN_OWNER_IMPLEMENTATION_DECISION
stop_here: true
next_task_started: false
```
