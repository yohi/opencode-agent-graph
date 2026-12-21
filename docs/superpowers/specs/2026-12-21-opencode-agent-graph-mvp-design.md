# OpenCode Native Agent Graph — MVP 基本設計書

- 策定日: 2026-12-21 (JST)
- Repository: `yohi/opencode-agent-graph`
- 策定時 master: `84f0887737efc8f79b32d164ca7fd121902b26d4` (Initial commit、LICENSE のみ)
- 対象 Host: OpenCode **2.5.1** / `d98c6c183c72d0f9aa66108721b2a27c04936df2`
- 対象リリース: 0.1.0（目標。公開承認とは別）
- 状態: PROPOSED_FOR_IMPLEMENTATION / Native Panel 中心案採択済み、実装未承認
- 配置予定: `docs/superpowers/specs/2026-12-21-opencode-agent-graph-mvp-design.md`
- 対応計画: `docs/superpowers/plans/2026-12-21-opencode-agent-graph-mvp.md`

## 1. 目的・成功基準

OpenCode の会話画面を離れず、同じ Root Session に属する Agent 群の親子関係、稼働状態、観測済みモデル、経過時間、Tool 活動を把握できる読み取り専用 TUI Plugin を提供する。Herdr の外部ペイン管理や既存の Native Subagents Tab の置換ではなく、観測のための同時表示を実現する。

第一段階の成果物は Session Graph（明示された親子関係の木）である。Task 間の実行依存関係を保持する正式な情報源が存在する場合のみ、後続リリースで Task DAG を描く。Session Tree の Edge を Task Dependency と呼ばない。

### 範囲

- `/agent-graph` と Sidebar Summary（追加スロット）から開ける Native Panel。
- Root / Child / Grandchild の階層、選択、スクロール、Child への Native Route 遷移、Host によるリサイズ・全画面表示。
- Agent、モデル（選択と観測の区別）、Running / Idle / Unknown、最後の実行結果、時間、Tool 名・状態。
- 初期同期、Root 切替、再接続、削除、未取得、読み取り失敗での正確な劣化。
- MIT の独立 OSS。Vanilla OpenCode で動作。Herdr、Justice、Freedom、tui-compact は必須でない。

### 非目標

Server Plugin、外部プロセス、外部 DB、独自ネットワークサービス、外部送信、独自状態永続化、LLM 追加呼び出し、Agent を起動・停止・再実行する機能、権限・設定変更、非公開 Renderer Tree 操作、Session/Task の書き込み、Task Scheduler、推測による DAG、ストール確定判定、別 Route、独自 Dialog は MVP 対象外。別 Route と Dialog は公開 API 上可能だが Native Panel で足りるため延期。

## 2. 固定した技術根拠

OpenCode の固定 SHA に基づく静的調査であり、稼働実証とは区別する。

| 根拠 | 確認事項 |
|---|---|
| [公開 TUI Context](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/plugin/src/tui/context.ts) | data.on/listen, session.list/get/root/family/status/sync, message.list/get/sync, job.list（experimental）, ui.slot/panel/router/dialog, keymap.layer |
| [Plugin 定義](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/plugin/src/tui/plugin.ts) | Plugin.define の setup/cleanup |
| [Host API 実装](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/plugin/api.tsx) | Panel の open/close/current、Slot 登録解除、Keymap のライフサイクル |
| [SessionFrame](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/component/session-frame.tsx) / [PanelHost](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/component/panel-host.tsx) | Panel/Terminal/Sidebar が右領域を共有、Host のフォーカス/サイズ/全画面制御 |
| [Sidebar](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/routes/session/sidebar.tsx) | sidebar.content/footer の実際の描画 |
| [Session schema](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/session.ts) | id/parentID/fork/projectID/location/agent/model/outcome/time |
| [Message schema](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/session-message.ts) | assistant.agent/model/content/time、Tool 名・状態・時刻 |
| [Session Events](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/session-event.ts) | 実行・Step/First token・Reasoning/Text・Tool・Retry イベント |
| [Job schema](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/schema/src/job.ts) | subagent の sessionID/childSessionID/status、更新は experimental |
| [Client](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/client/src/promise/generated/client.ts) | session.get/list({parentID,limit,cursor}) / active() は GET、list はページと cursor を返す |
| [Solid Data Store](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/client/src/solid/data.ts) | family は読み込み済み Index。status の既定値は idle。active() のキーから稼働中集合を構成。イベントによる同期競合対処 |
| [Native SubagentsTab](https://github.com/anomalyco/opencode/blob/d98c6c183c72d0f9aa66108721b2a27c04936df2/packages/tui/src/routes/session/composer/subagents-tab.tsx) | sessionFamily、status、子孫 Job、選択・遷移の既存機能 |
| [公開ドキュメント](https://opencode.ai/docs/build/plugins/cli/) | TUI Plugin の公式入口。更新され得るため固定 SHA を優先 |

参考 OSS（依存ライブラリにしない）:

- [opencode-tui-compact/tui.tsx](https://github.com/yohi/opencode-tui-compact/blob/fd7e48d0ab20dc57b2b456932dd286ac855f56bf/tui.tsx): 公開 Slot と状態表示の先例。2.5.1 の型検査記録あり、実機受入未実施。内部 Renderer 改変は採用しない。
- [herdr-opencode-child-panes/v2-events.ts](https://github.com/yohi/herdr-opencode-child-panes/blob/e5a1aa0a509456078ab692d55d03f0f65bedf3cc/src/v2-events.ts): V2 イベント識別。Pane 用の idle 正規化は実行結果を失うため移植しない。
- [Justice/dependency-analyzer.ts](https://github.com/yohi/justice/blob/ea9b66a637aba9c641333ebb982be0c7ce51544b/src/core/dependency-analyzer.ts): 明示依存の解析例。公開実行時 DAG 契約は未確認。
- [Freedom/native.ts](https://github.com/yohi/freedom/blob/b4c7e636ab68d4365fb3e23d8eda27a4f22533f7/src/native.ts): Native Agent/Session。固有登録・権限機能は不要。
- [omo-herdr-dag/model.mjs](https://github.com/jc01rho/omo-herdr-dag/blob/69f90a23bd3e01c39fbf092d56fa7ce984bd478a/src/model.mjs) / [render.mjs](https://github.com/jc01rho/omo-herdr-dag/blob/69f90a23bd3e01c39fbf092d56fa7ce984bd478a/src/render.mjs): DAG 階層計算・文字幅処理の参考。MIT。Senpi monkey patch、Herdr CLI、JSON snapshot は不採用。MVP は独自の小さな Tree flatten を実装しコードコピーしない。後日コピーするなら著作権・ライセンス保持。

## 3. UI と操作契約

### 3.1 Sidebar

`ui.slot` の `append: "sidebar.content"` に小さな Summary を追加。既存 Slot/Composer を replace しない。Root Family の Running / Idle / Unknown の人数、取得状態（Loading / Partial / Stale）、Graph を開く案内を表示。Panel を非表示でも Sidebar がマウントされている間だけ軽量な観測を継続する。Graph ボタン相当の Mouse 操作は任意、起動手段は slash/Palette を必須にする。Sidebar 非表示・狭幅の場合でもコマンドが使える。

### 3.2 Native Panel

`ui.slot({ append: "session.panel", render })` と `ui.panel.open("opencode-agent-graph.session-tree", { presentation: "panel" })` を組み合わせる。固有の Panel 名だけ描画し、他 Plugin の Panel 名には何も描画しない。開くコマンド ID は `opencode-agent-graph.open`、slash 名は `agent-graph`。登録は `keymap.layer`（mode/target/enable の公開契約）で行う。Home/非 Session Route では無効、Root/Child Session では現在の明示 Root を対象とする。起動は人間の明示操作のみ。Panel open が false なら通知して停止。

```text
OpenCode session                     │ Agent Graph / Session Tree
                                     │ 2 running · 1 idle · 1 unknown
  [会話・入力領域]                   │ Snapshot: partial
                                     │ ● Root  Kimi K2.7 Code [observed]
                                     │ ├─ ● Child A  GLM 5.3 Flash
                                     │ │    Running 42s · tool: edit
                                     │ ├─ ○ Child B [selected model]
                                     │ │    Idle · last: succeeded
                                     │ └─ ? Child C  model unknown
                                     │      └─ ● Grandchild
                                     │ ↑↓ select · Enter session · f full
```

（例示。実データ・画面キャプチャではない。）

- デフォルトは縦方向の Tree（Unicode 接続線 + ASCII fallback）。階層が深くても折返しや切詰めで隣の列へ侵入しない。Node の表示順は created 昇順、同値は ID 昇順、ID は内部キーとして使う。
- 選択は session ID で保持し、更新時に別 Agent へ誤移動しない。消失時は Root または先頭の利用可能ノードに戻り、同じキーイベントで遷移しない。
- Panel focus 中のみ上下移動、Enter による `ui.router.navigate({type:"session",sessionID})`、f による `toggleFullscreen()` を有効にする。Host の Escape/close を尊重し衝突しない。PanelInput.focused と target の両方でキーを限定し、Dialog や入力欄で奪わない。遷移前に対象の現在の検証済み Family 帰属・存在を再確認し、読取失敗時は遷移を拒否する。
- Host の幅・presentation に追従する。狭い時（40 columns 未満）は Agent と状態を優先し、24 未満はサマリーのみ。Unicode/Japanese/結合文字/全角幅を安全に処理。Host の scrollbar/resize を使い、直接 Renderable の内部ツリーを書き換えない。
- Host の右領域は Sidebar/Terminal/Panel の排他的切替である。三者の同時独立表示や自動的な復元を保証しない。他 Plugin の Panel を自動的に開閉しない。
- 独自 Dialog は不要。パネル内のステータス・明示的な toast で失敗を通知する。

## 4. アーキテクチャ

```mermaid
flowchart TD
  H[OpenCode 2.5.1 Host] --> A[Public TUI / Client Read Adapter]
  A --> G[Scoped Session Graph Controller]
  G --> P[Pure projection / tree layout]
  P --> S[Sidebar Summary]
  P --> V[Native Panel]
  V --> N[Host UI navigation]
  D[Future explicit DAG provider] -. future .-> G
```

- Adapter: 公開 SDK 型を直接利用し、Host から取得した情報を必要最小限に射影。Runtime private API、SQLite、ログ・環境変数探索、直 HTTP は不要。
- Controller: TUI Host ごとの単一メモリ状態。所有世代、 Root、読み取りの調停、イベント処理、発行。Sidebar と Panel は同一 Root の Controller を共有し、同時に二重収集しない。
- Projection: 副作用のない Tree 構築・状態・モデル・時間の意味づけ。
- View: SolidJS/OpenTUI、Host theme、公開 slot/keymap/panel/router のみ。
- UI Plugin 単体で動作。パッケージの公開入口は `./tui`。Plugin ID `opencode-agent-graph`、候補 npm 名 `@yohi/opencode-agent-graph`（配布 Registry はリリース時に Owner 判断）。

### 4.1 Scope と完全性

現在 Route の sessionID を `client.session.get` で取得し親を辿る。ID 一致、親経路の存在、同じ projectID、循環なしを検証する。Root は parentID の無い Session。fork は別関係であり parentID の代わりに使わない。Root が確定できなければ Unknown/Scope unavailable を表示して停止し、以前の Root を流用しない。

Root から `client.session.list({ parentID, limit:50 })`、続きは `cursor` を用いて BFS。返された各 child の parentID と projectID を検証する。重複 ID、循環、矛盾、失敗したページは Partial。親の不明な子を Root の直下へ勝手に結ばない。異なる Worktree のノードは明示された同一 Project の親経路が確認された正当な Child の場合のみ含め、cross-location と表示する（同一 directory という理由だけでは所属認定しない）。Root 外/別 project のノードを表示しない。

取得済み ID を再確認できる範囲で Native `data.session.get/family/list` を補助として利用可能だが、キャッシュだけを完全な Family と見なさない。ページ完了後にだけ Complete とする。Complete はその取得世代の範囲であり、一貫した全サーバースナップショットを保証しない。途中で既知の構造変更イベントが到達したら Partial とし再取得する。取得結果として membership と状態の整合性を分けて管理する。

### 4.2 実行状態

| 表示 | 根拠・条件 |
|---|---|
| Running | 新鮮な `client.session.active()` のキーに本人 ID がある、または同じ世代のより新しい execution.started |
| Idle | 新鮮に取得できた active 集合に本人 ID がない、または整合した terminal event |
| Unknown | active 取得未完了/失敗/期限切れ、帰属未確定、shutdown 等で状態に矛盾 |
| Last succeeded/failed/interrupted | SessionInfo.outcome と time.idle、または対応する terminal event。現在の Running と独立 |
| elapsed | Running なら確認済み time.busy または開始イベント時刻から現在まで。Idle の前回時間は busy/idle が整合するときだけ差分 |
| background activity | `data.job.list(rootID)` の running job、scope 内の owner/child に限り補助表示（experimental）。親本人が Running とは限らない |

`data.session.status` は未登録でも idle を返すため単独の確定根拠にしない。unknown を completed/idle に変換しない。Idle と Completed を同義にしない。Running/Idle は現在の Session loop の状態であり、子孫の稼働は別集計。Background Job が未知でも稼働していないと断言しない。

Active API の生結果は保存せず、現在の検証済み Scope だけに交差させる。イベントは Session ID と現 Scope の照合後に適用。初回/再接続で購読を先に開始し、snapshot の取得中に来た lifecycle event が古い snapshot に上書きされないようにする。イベントの順序・時刻が不明なときは Unknown にして再取得。shutdown interruption は完了の証拠としない。job API は利用不能なら unknown/非表示にする。

### 4.3 モデル・Tool

- 選択モデル: SessionInfo.model（設定/選択された値）。観測モデル: 同一 Session の現在実行の assistant.model または step.started.model。Root のモデルを Child に継承表示しない。直近の過去 Message は last observed と区別する。model/provider ID の実測値を表示し、推薦や推測はしない。
- Tool: 同一 Session の assistant.content 中 type=tool の name/id/state/time、または一致する tool event。状態は streaming/running/completed/error。現在実行に属するものだけ current Tool とし、過去の running を持ち越さない。複数 Tool は running 数と代表名（最大3件）で表示。Tool 本文、input/output、reasoning/text は保持しない。
- Message は `data.session.message.list(id)` / `sync(id)` を使用。Cache が空/evicted の場合は必要な現在選択ノードから補完し、なお不明なら明示する。公開 API で完全な過去履歴を保証しないため Tool 総数は MVP 対象外。
- Native events の Step 開始・First token・Text/Reasoning・Tool・Retry は将来の活動分類に利用可能。MVP では Tool 状態と Running を必須とし、細かな Thinking/Responding/Waiting は後続拡張とする。
- Agent 名は Native agent フィールドを優先。タイトル正規表現による推定はしない。

## 5. データモデルと将来の DAG

論理型（実装は計画に沿う）。すべてメモリ内。表示用文字列を制御文字・ANSI/Bidi control から正規化。機密性のある title/description/location path は MVP では表示しない。

| 型 | 主なフィールド |
|---|---|
| Scope | generation, rootID, projectID, rootLocationKey（内部照合のみ） |
| SessionNode | id, parentID?, agent?, selectedModel?, observedModel?, modelProvenance, currentStatus, lastOutcome?, createdAt?, busyAt?, idleAt?, toolSummary, crossLocation |
| GraphEdge | kind = session-parent, from, to |
| GraphSnapshot | scope?, nodes, edges, completeness, activityFreshness, observedAt?, reason? |
| TreeRow | id, depth, ancestorContinues, isLast, node |

状態は membership と freshness の直積。completeness = loading/complete/partial/unavailable、activityFreshness = fresh/stale/unknown。表示は Unknown と Partial を隠さない。DAG 将来拡張はノードの namespace を session/task に分離し、別 kind=task-dependency と明示 origin/runID、計画と実行の correlation を持つ。明示的依存データが無ければ DAG tab を出さない。その時点で循環/未解決参照/ID 重複を検証し、invalid DAG は描画不可にする。MVP で Provider framework や DAG algorithm を先回り実装しない。

## 6. 取得上限・ライフサイクル・セキュリティ

次の数値は初期 MVP の設計値であり、実機測定に基づかない。安全に動作するための固定予算。

- 最大 250 nodes（Root 含む）、depth 16（Root=0）、1 page 50、1 構造取得あたり最大 300 GET（root 祖先探索含む）、総時間上限 20秒、個別 read deadline 5秒。
- Membership の定期更新 30秒、active poll 5秒、最後の成功から 15秒以上で stale。構造変更イベントは 250ms debounce。同期の同時実行は membership と active の各1、message sync は最大1。構造取得失敗の無限ループは禁止、次の定期 tick か人間の操作で再試行する。ページ cursor のループは終了して partial。
- UI が非表示（Sidebar と Panel ともに unmounted）なら購読/タイマー停止。再表示で新世代を取得。Host の server.connected イベントで世代を更新し再同期。公開 TUI Context に接続状態 API が存在するとは仮定しない。切断を即時観測できない場合も read failure/TTL により stale にする。
- Root/Route の変化・Plugin unload で旧世代の request を abort（Client API が signal を受ける箇所）、公開 cache sync は abort 非対応なので遅延完了を無視する。構造結果/active/Message 発行前に generation+rootID を確認。未完了の cache sync は並行実行せず、期限後は表示を Unknown にする。
- エラー理由は固定の分類（READ_FAILED, TIMEOUT, SCOPE_UNAVAILABLE, LIMIT, CURSOR_LOOP, INCONSISTENT, UNSUPPORTED_HOST）。生レスポンス、prompt、Tool 引数、出力、URL、秘密情報をログ製品・ファイルへ記録しない。テスト証拠も合成 fixture/要約のみ。
- Host の version は exact 2.5.1。未対応版は slot/keymap/read を開始せず no-op + 一度の短い通知（toast API が利用可能な場合）。同版でも公開境界の必要機能が無いなら登録しないか、任意機能だけ劣化。Fail-closed は表示・遷移の制限であり本来の OpenCode 実行は妨げない。
- 依存: TypeScript / SolidJS / OpenTUI / OpenCode plugin/client。Host の runtime module resolution を利用、Solid/OpenTUI の別コピーを bundle しない。2.5.1 の刊行 package 型との整合は実装前に確認。前例の compact の 2.5.1 metadata は OpenTUI 0.9.13 / Solid 1.9.17 だが、それは本 Plugin の実機受入の証拠ではない。

## 7. 受入条件（AC）

| ID | 必須確認 | 方法 |
|---|---|---|
| AC-01 | OpenCode 2.5.1 で Plugin load、非対応版は no-op | exact published typecheck、隔離 Host |
| AC-02 | Herdr 無しで /agent-graph が Panel を開く。Sidebar 追加を確認 | 実機 |
| AC-03 | Root/Child/Grandchild、空 Tree、複数ページ、循環/欠損、上限時 Partial | Unit + 実機 |
| AC-04 | Running/Idle/Unknown、Last outcome、選択/観測モデル、経過時間、Tool 状態・背景 Job 補助 | Fixture + 実行を伴う許可済み観測 |
| AC-05 | 未取得、切断、失敗、TTL、snapshot/event 競合、shutdown で誤 Idle/Completed を出さない | Unit + 実機 |
| AC-06 | 選択ノードへの遷移、削除/切替/旧選択時の拒否 | Unit + 実機 |
| AC-07 | 別 Root/Project/Worktree の混入なし、明示された正当な cross-location は識別 | Unit + 実機（可能な範囲） |
| AC-08 | Host resize/fullscreen、24/40 columns、フォーカス、閉じる、unload 後 cleanup | Unit + 実機 |
| AC-09 | Vanilla / Justice / Freedom / compact / Herdr 外部 Plugin の共存を破壊しない | 公開 Slot の additive contract、許可済み隔離組合せの実機。未実施は NOT_RUN |
| AC-10 | LLM・実行系 API・外部通信・機密保存なし | Read port spy、静的確認、隔離 Host の観測 |

**判定**: PASS/FAIL/BLOCKED/NOT_RUN を区別。Core AC-01〜08,10 の実機未確認部分は runtime verified と呼ばない。AC-09 の組合せは未確認を明記し、互換性を無条件に保証しない。最小の受入が満たされない場合は修正可能な範囲と影響を明示し Owner に戻す。未実施項目があるだけで追加の独立レビューを起動しない。

## 8. 残余リスク・判断

静的 API 契約は成立。published package の loader、OpenTUI の実描画、Native Model の取得タイミング、イベント配信/キャッシュ同期、Terminal 幅でのフォーカス共存は実機未検証。Tree + Native Panel を最小の成果にし、DAG/詳細活動/永続化は追加の前提が揃った時点で判断する。

現在の許可範囲は文書作成のみ。GitHub 反映、Issue、ソース実装、依存インストール、実機起動、Commit/Push/Release、追加レビューは未承認。計画と設計の作成で終了し、HUMAN_OWNER_IMPLEMENTATION_DECISION に停止する。
