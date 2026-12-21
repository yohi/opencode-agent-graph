# 互換性と受入結果

本書は `opencode-agent-graph` の受入結果を、AC-01〜AC-10 ごとに
「単体・静的検証」と「実機（runtime）検証」を分けて記録します。

> **結論**: 実機での起動・導入は承認されていないため、すべての runtime 検証は
> **NOT_RUN** です。単体・静的検証の PASS を runtime verified と読み替えないでください。

## 1. 識別情報

| 項目 | 値 |
|---|---|
| 対象 Host | OpenCode 2.5.1（commit `d98c6c183c72d0f9aa66108721b2a27c04936df2`） |
| 型定義 | `@opencode/plugin` / `@opencode/client` / `@opencode/theme` 2.5.1 |
| UI 基盤 | OpenTUI 0.9.13（`@opentui/core`, `@opentui/solid`） |
| solid-js | 1.9.17 |
| 本リポジトリ | `@yohi/opencode-agent-graph` 0.1.0、branch `feature/native-panel-mvp`、今回の検証起点 HEAD `9e4ed9d833180cd4217ee96bd31811d8859cb010` |
| 実機 Host の起動 | なし（未承認） |

## 2. 実行したコマンドと結果

| コマンド | 結果 |
|---|---|
| `npm test` | tests 167 / pass 167 / fail 0 / skipped 0 |
| `npm run typecheck` | `tsc --noEmit` がエラー無しで終了 |
| `git diff --check` | エラー無しで終了 |
| `npm pack --dry-run --ignore-scripts` | NOT_RUN（今回の差分では未実行） |

この差分では package archive の内容とサイズを再確認していません。

## 3. 静的 read-only allowlist 検査

`src/` を grep し、Host への呼び出しが許可された読み取り系と UI 登録系のみであることを確認しました。

### 3.1 許可された呼び出し（検出結果）

```sh
grep -nE "context\.(client|data|ui|keymap|app)[.a-zA-Z]*" src/*.ts src/*.tsx
```

| 区分 | 検出箇所 |
|---|---|
| SDK 読み取り | `client.session.get` / `client.session.list` / `client.session.active`（`src/native-read.ts`） |
| Data 同期・読み取り | `data.session.message.list` / `data.session.message.sync`、`data.listen`（イベント購読）。Job cache は取得しません |
| UI 登録 | `ui.router.navigate`、`ui.slot`（Sidebar / Panel）、`ui.toast.show`、`keymap.layer`、`app.version` 参照 |
| UI 読み取り・Panel 制御 | `ui.panel.open` / `ui.panel.close` / `ui.panel.current`（`src/registration.ts`、自 Panel のみ）、`ui.router.current`（`src/registration.ts`、`src/panel.tsx` の遷移前再確認） |
| Host 提供の入力・テーマ | `PanelInput.toggleFullscreen`（`src/panel.tsx`、`f` キー）、`context.theme`（`src/panel.tsx`、`src/sidebar.tsx`、読み取りのみ） |

注: 上記 grep は `const ui = context.ui` や `props.context.ui.router` を変数経由で使う呼び出し
（例: `ui.panel.open`、`router.current()`）を検出できません。この表の「UI 読み取り・Panel 制御」と
「Host 提供の入力・テーマ」の行は、ソースを読んで確認した結果です。

### 3.2 禁止要素の不在

```sh
grep -nEi "node:fs|child_process|\bfetch\b|https?:|process\.env|XMLHttpRequest|WebSocket|\bspawn\b|\bexec\b|Bun\." src/*
grep -nE "\.(prompt|create|update|remove|execute|delete|abort|fork|revert|command|shell|send|write)\b *\(" src/*
grep -nE "from ['\"]|import\(|require\(" src/*.ts src/*.tsx | grep -v "from \"\./"
```

| 検査 | 結果 |
|---|---|
| fs / child_process / http(s) / fetch / process.env / WebSocket / spawn / exec | 該当なし |
| prompt / create / update / remove / execute / fork / revert / command / shell / send / write | 該当なし |
| `.delete(` と `.abort(` の検出 | `Map` / `Set` の `delete` と `AbortController.abort` のみ（controller.ts, native-read.ts, scope.ts）。Host API ではない |
| 外部 import | `@opencode/plugin/tui`、`@opentui/core`（型）、`@opentui/solid`（型）、`solid-js` のみ |

**判定**: allowlist 違反なし（PASS）。ただし静的検査は呼び出し経路の網羅証明ではなく、
`unknown` 経由の動的呼び出しは単体テストの read port spy で補完しています。

## 4. AC 別の受入状況

状態は PASS / FAIL / BLOCKED / NOT_RUN のいずれかです。
「単体・静的」は上記コマンドと検査で確認済みのもの、「runtime」は実機で確認すべきものです。

| AC | 内容 | 単体・静的 | 根拠 | runtime |
|---|---|---|---|---|
| AC-01 | 2.5.1 で load、非対応版は no-op | PASS | `test/types.test.ts`（`supportsHost` は厳密に 2.5.1 のみ）、`test/plugin-contract.test.ts`、`npm run typecheck` | NOT_RUN |
| AC-02 | Herdr 無しで `/agent-graph` が Panel を開く、Sidebar 追加 | PASS（契約のみ） | `test/plugin-contract.test.ts`（登録記述子・command・slot 追加） | NOT_RUN |
| AC-03 | Root/Child/Grandchild、空、複数ページ、循環/欠損、上限 Partial | PASS | `test/tree.test.ts`、`test/native-read.test.ts`、`test/scope.test.ts` | NOT_RUN |
| AC-04 | Running/Idle/Unknown、Last outcome、証拠に帰属する current model/Tool/elapsed。40列でも長い model 名より Tool 件数または Unknown を優先 | PASS | `test/activity.test.ts`、`test/presentation.test.ts`（40列の長い model 名、Tool 件数/Unknown、幅上限、既存の location 三値）、`test/controller.test.ts`。Tool/Job 根拠が不十分な表示は unknown/非表示 | NOT_RUN |
| AC-05 | 未取得・切断・失敗・TTL・race・shutdown、A→B、revert staged/cleared/committed（公開eventの `data.to`）で旧 current を戻さない。Commit後は公開境界とordered transcriptの整合が取れない間 Unknown | PASS | `test/controller.test.ts`、`test/native-read.test.ts`（未切詰め・旧cache再到着・証拠上限のUnknown、境界直前への切詰め確認後の通常追記、先頭から空になった後の追記）、`test/activity.test.ts` | NOT_RUN |
| AC-06 | 選択ノードへの遷移、構造変更・競合更新・focus/route/selection 変更時に遷移しない | PASS | `test/controller.test.ts`、`test/plugin-contract.test.ts`（proof revision と最終同期確認） | NOT_RUN |
| AC-07 | 別 Root/Project の混入なし、cross-location と location unknown を区別しパス非開示 | PASS | `test/scope.test.ts`、`test/native-read.test.ts`、`test/activity.test.ts`、`test/presentation.test.ts` | NOT_RUN |
| AC-08 | 24/40 columns、resize、fullscreen、フォーカス、閉じる、unload cleanup | PASS（幅計算・cleanup の契約のみ） | `test/presentation.test.ts`、`test/plugin-contract.test.ts` | NOT_RUN |
| AC-09 | Vanilla / Justice / Freedom / compact / 外部 Plugin との共存 | PASS（additive な slot 契約のみ） | `test/plugin-contract.test.ts`。既存 Sidebar を置き換えない設計 | NOT_RUN |
| AC-10 | LLM・実行系 API・外部通信・機密保存なし | PASS | section 3 の静的検査、`test/native-read.test.ts` の read port spy | NOT_RUN |

注意:

- 個々のテストが AC のどの断片を担うかは上表の対応付けであり、1 ファイルが 1 AC を単独で証明するものではありません。
- AC-09 の共存は未確認の組合せを無条件に保証しません。Herdr は必須ではありません。
- FAIL / BLOCKED は現時点で 0 件です。

## 5. 同梱確認（過去の検証記録）

以前の検証では `npm pack --dry-run --ignore-scripts` を実行し、`docs/compatibility.md` の
同梱を確認しています。今回の差分に対する再実行は NOT_RUN です。

`npm pack --dry-run --ignore-scripts`: total files 15（`docs/compatibility.md` 約 10.8 kB を含む。本書の更新により値は僅かに変わり得る）。

## 6. 残余リスクと実機でのみ確認できる項目

| 項目 | 内容 |
|---|---|
| default export の load | `./tui` の default export を Host が期待どおり読み込むか |
| bind 文字列 | `up` / `down` / `return` / `f` が Host の keymap で意図どおり解釈されるか |
| scrollbox のフォーカス | Panel の scrollbox フォーカスと Host 組み込みの矢印キー処理の競合 |
| Sidebar の unmount | Sidebar が非表示のとき slot が unmount され、購読が解放されるか（README の「非表示の間は取得を停止」はこの前提に依存。実機未確認） |
| `model.selected` / `agent.selected` の頻度 | イベント頻度。これらは `attributes` に写像され、debounce 再取得のみで unknown / partial にはしない。`revert.*` は専用の revert blocking path を通り、Commit後の境界と transcript が整合するまで派生表示を unknown にする |
| Host の message cache と listener の順序 | revert 後は境界読み取りと後続 sync の同一 revision が揃うまで派生表示を隠す。実機上の cache 順序と鮮度は未確認 |
| `session.list` の挙動 | archived / default の扱いがサーバ側でどうなるか |
| 選択の表示 | 選択行が色のみで示されるため、色覚・低コントラスト端末での判別性 |
| CJK ambiguous width | 曖昧幅文字の端末依存の幅ずれと、24/40 columns での崩れ |
| peerDependencies | 宣言していないため、Host 側型との整合は導入先で確認が必要 |

## 7. 実機受入を後で実施する手順（Owner 向け・未実行）

以下は手順の記述であり、本書の作成時には実行していません。実行には Owner の明示承認が必要です。

### 7.1 事前条件

- 隔離した config / data / workspace（例: `$HOME/tmp/oc-accept/{config,data,work}`）を新規に用意し、既存の本番環境を使わない。
- OpenCode **2.5.1 TypeScript TUI** の実行ファイルを使い、版数を `--version` 相当で記録する。
  版数だけでは Rust TUI など別の carrier と区別できないため、実行ファイルの実体・入手元
  （配布物・パッケージ等）・起動経路を照合できる証拠も保存する。
- Host が起動・利用する接続先が **同じ版数のローカル OpenCode 2.5.1 サーバー**であることを、
  Host とは別に確認する。実際に使った起動コマンドと隔離 config / data の指定、サーバーの
  種類・版数・識別子、および接続先の根拠を記録する。URL に認証情報が含まれる場合は秘密部分を除き、
  資格情報や token は記録しない。
- TypeScript TUI の実行ファイル、または同一版ローカルサーバーとの接続を識別する証拠が
  取得できない場合、AC-01 runtime は PASS にせず **BLOCKED** とする。
- モデルは承認済みの無料またはローカルのものに限定し、非機密データのみ、予算上限を決める。
- Plugin は隔離 config にのみローカル checkout として指定する。

### 7.2 AC 別の確認

1. AC-01 / AC-02: 起動して Plugin が load され、Sidebar に Summary が追加され、`/agent-graph` で Panel が開閉する。
2. AC-03 / AC-04: 許可済みの Root / Child / Grandchild を作り、Native の Subagents 表示と状態・モデル・経過時間を照合する。Idle と Completed を混同しない。
3. AC-05: 再表示・再接続で loading / unknown になる。エラー誘発が未承認なら NOT_RUN のままとする。
4. AC-06 / AC-07: 選択して Native Route に遷移する。別 Root へ切替え、他 Project の混入がないことを確認する。複数 Worktree が未承認なら NOT_RUN。
5. AC-08: 24 / 40 columns、resize、fullscreen、閉じる操作、入力・Dialog・Composer の既存操作、unload 後の cleanup を確認する。Terminal を選択した状態で Graph を開き、Host がその選択を解除して保存すること、Graph を閉じて再度開いても自動復元されないこと、ユーザーが Terminal を再選択した後の状態を記録する。承認済み隔離環境でこの選択状態を確認できない場合、AC-08 runtime は **NOT_RUN** または **BLOCKED** とし、推測で PASS にしない。
6. AC-09: Vanilla を必須とし、許可された隔離環境に既存 Plugin がある場合のみ最小の共存確認を行う。未導入なら追加せず NOT_RUN。
7. AC-10: 追加の LLM リクエストが発生しないことを許可された観測手段で確認する。収集するのは件数と分類のみで、実データ・機密・生トレースは収集しない。

### 7.3 停止条件

人間の入力の破壊、重大な誤帰属、機密の漏えい、実行系 API の呼び出しを観測した場合は、
対象機能を停止して Owner に戻します。課金・設定変更・再実行は無断で行いません。
