# 互換性と受入結果

本書は `opencode-agent-graph` の受入結果を、AC-01〜AC-10 ごとに
「単体・静的検証」と「実機（runtime）検証」を分けて記録します。

> **結論**: 2026-12-23 に Owner 承認のもと、隔離環境で実機確認を実施しました。runtime の
> 受入は**部分的**です（section 4）。未確認の項目は PASS にしていません。
> 単体・静的検証の PASS を runtime verified と読み替えないでください。

## 1. 識別情報

| 項目 | 値 |
|---|---|
| 対象 Host | OpenCode 2.5.1（commit `d98c6c183c72d0f9aa66108721b2a27c04936df2`） |
| 型定義 | `@opencode/plugin` / `@opencode/client` / `@opencode/theme` 2.5.1 |
| UI 基盤 | OpenTUI 0.9.13（`@opentui/core`, `@opentui/solid`） |
| solid-js | 1.9.17 |
| 本リポジトリ | `@yohi/opencode-agent-graph` 0.3.0、branch `feature/hybrid-graph-rendering`、検証起点 HEAD `db11cfc5eb0f918a9acb2f0b922c382488835e7a` |
| 実機 Host | `@opencode/cli` 2.5.1 の実行ファイル（SHA-256 `68a16c6e3c1ee6d1872bfdc8d5f42aeedfed863cfff3fc4a69e895678d9e025b`）。CLI とサーバーはともに 2.5.1 |
| 接続形態 | `--standalone`（同じ実行ファイルの `serve --stdio`） |
| 隔離条件 | ネットワーク遮断、専用の HOME / XDG、合成 Session のみ。通常環境はマウントしない |
| 読み込んだ package | ローカルで `npm pack --ignore-scripts` した tarball を展開して指定（SHA-256 `e15c6886e220423cdead5b78f468743b6b5ec34e08458689990ea90ff6302e94`）。公開版ではない |
| 同定できていないもの | 実行ファイルと上記 Host commit の一致、実行ファイル内蔵の OpenTUI の版数（Host ソースの指定は 0.9.13） |

上記 tarball は、次の限定是正より**前**のビルドです。section 4 の runtime の結果はこのビルド
以前に対するもので、是正後の実機確認は **NOT_RUN** です。

- 枠付き Node と文字の Tree で、Tool の不明（`tools: ?`）と確認済み 0 件を区別する
- 枠が入らない深い階層の行で、状態、location、Tool の状態、model の取得根拠を保持する
- `context.renderer` の focus 用 surface を必須の Capability gate に加える
- 長い Provider 名の `via` 行を、切り詰めずに折り返す

## 2. 実行したコマンドと結果

| コマンド | 結果 |
|---|---|
| `npm test` | tests 226 / pass 226 / fail 0 / skipped 0 |
| `npm run typecheck` | `tsc --noEmit` がエラー無しで終了 |
| `git diff --check` | エラー無しで終了 |
| `npm pack --dry-run --ignore-scripts` | total files 17 |

## 3. 静的 read-only allowlist 検査

`src/` を grep し、Host への呼び出しが許可された読み取り系と UI 登録系のみであることを確認しました。

### 3.1 許可された呼び出し（検出結果）

```sh
grep -nE "context\.(client|data|ui|keymap|app|renderer)[.a-zA-Z]*" src/*.ts src/*.tsx
```

| 区分 | 検出箇所 |
|---|---|
| SDK 読み取り | `client.session.get` / `client.session.list` / `client.session.active`（`src/native-read.ts`） |
| Data 同期・読み取り | `data.session.message.list` / `data.session.message.sync`、`data.listen`（イベント購読）。Job cache は取得しません |
| UI 登録 | `ui.router.navigate`、`ui.slot`（Sidebar / Panel）、`ui.toast.show`、`keymap.layer`、`app.version` 参照 |
| UI 読み取り・Panel 制御 | `ui.panel.open` / `ui.panel.close` / `ui.panel.current`（`src/registration.ts`、自 Panel のみ）、`ui.router.current`（`src/registration.ts`、`src/panel.tsx` の遷移前再確認） |
| Host 提供の入力・テーマ | `PanelInput.toggleFullscreen`（`src/panel.tsx`、`f` キー）、`context.theme`（`src/panel.tsx`、`src/sidebar.tsx`、読み取りのみ） |
| Panel の focus | `context.renderer`（`src/panel.tsx`。詳細は section 3.3） |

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
| fs / child_process / http(s) / fetch / process.env / WebSocket / spawn / exec | 該当は正規表現の `.exec(` 1 件のみ（`src/presentation.ts`）。process の実行ではない |
| prompt / create / update / remove / execute / fork / revert / command / shell / send / write | 該当なし |
| `.delete(` と `.abort(` の検出 | `Map` / `Set` の `delete` と `AbortController.abort` のみ（controller.ts, native-read.ts, scope.ts）。Host API ではない |
| 外部 import | `@opencode/plugin/tui`、`@opentui/core`（`CliRenderEvents` は実行時 import、`ScrollBoxRenderable` は型）、`@opentui/solid`（型）、`solid-js` のみ |

**判定**: allowlist 違反なし（PASS）。ただし静的検査は呼び出し経路の網羅証明ではなく、
`unknown` 経由の動的呼び出しは単体テストの read port spy で補完しています。

### 3.3 Panel focus の実行時契約

Host 2.5.1 は Panel を focus するとき、Plugin の slot を包む枠を focus します。Plugin のキーは
自分の ScrollBox が focus されている時だけ有効なため、次の公開 API で focus を内側へ移します
（`src/registration.ts` の `keepPanelFocus`、`src/panel.tsx`）。

| API | 用途 |
|---|---|
| `Context.renderer`（`CliRenderer`） | 公開 Context 型のメンバー。Host は `packages/tui/src/plugin/api.tsx` で提供する |
| `renderer.on` / `renderer.off` と `CliRenderEvents.FOCUSED_RENDERABLE` | focus 変化の購読と解除。component の cleanup で解除する |
| `renderer.currentFocusedRenderable` | 現在の focus 先の取得 |
| `Renderable.parent` / `Renderable.isDestroyed` | 自分の ScrollBox を包む枠かどうかの判定 |
| `Renderable.focus()` | 自分の ScrollBox にのみ実行する |

focus を移すのは、次のすべてが成り立つ場合だけです。

- Host が `PanelInput.focused` で Panel を focus 中と通知している
- 対象の Panel が本 Plugin のものである
- 現在の focus 先が、自分の ScrollBox を包む祖先の枠である（2.5.1 の実機で観測したのは直接の親）

判定は focus の変化、または `focused` と対象の変化のたびに 1 回だけ行います。Composer、Dialog、
他の Panel など、祖先でない要素が focus されている場合は何もしません。Host の構造が変わって
条件が成立しない場合も focus は移さず、キーが効かない状態になるだけです。キーの有効条件
（Host の focus と ScrollBox の focus の両方）は変えていません。

**Capability gate との関係**: 必須の gate は 16 項目です。従来の 13 項目（`client.session.get` /
`list` / `active`、`data.listen`、`data.session.message.list` / `sync`、`ui.slot`、
`ui.panel.open` / `close` / `current`、`ui.router.current` / `navigate`、`keymap.layer`）に、
`renderer.on`、`renderer.off`、`renderer.currentFocusedRenderable` を加えています。
`currentFocusedRenderable` は `null`（focus なし）を正常とし、欠落または読み取り時の例外では
何も登録せず no-op になります。非対応版は Host Version gate により従来どおり no-op です。

## 4. AC 別の受入状況

状態は PASS / PARTIAL / FAIL / BLOCKED / NOT_RUN のいずれかです。
「単体・静的」は上記コマンドと検査で確認済みのもの、「runtime」は実機で確認すべきものです。

runtime 列は section 1 の限定是正より前のビルドでの結果です。是正後のビルド（16 項目の
Capability gate を含む）の load と登録は **NOT_RUN** です。

| AC | 内容 | 単体・静的 | 根拠 | runtime（是正前ビルド） |
|---|---|---|---|---|
| AC-01 | 2.5.1 で load、非対応版は no-op | PASS | `test/types.test.ts`（`supportsHost` は厳密に 2.5.1 のみ）、`test/plugin-contract.test.ts`、`npm run typecheck` | PARTIAL: 2.5.1 で load と Plugin 一覧の有効表示を確認。非対応版の no-op は NOT_RUN |
| AC-02 | Herdr 無しで `/agent-graph` が Panel を開く、Sidebar 追加 | PASS（契約のみ） | `test/plugin-contract.test.ts`（登録記述子・command・slot 追加） | PASS: Herdr の無い隔離環境で、slash と palette から Panel を表示。Sidebar に Summary を追加。Home では候補に出ない |
| AC-03 | Root/Child/Grandchild、空、複数ページ、循環/欠損、上限 Partial | PASS | `test/tree.test.ts`、`test/native-read.test.ts`、`test/scope.test.ts` | PARTIAL: Root 単体、Child、Grandchild、多数の Child を表示。空、複数ページ、循環/欠損、上限は NOT_RUN |
| AC-04 | Running/Idle/Unknown、Last outcome、証拠に帰属する current model/Tool/elapsed。40列でも長い model 名より Tool 件数または Unknown を優先 | PASS | `test/activity.test.ts`、`test/graph-layout.test.ts`、`test/presentation.test.ts`（40列の長い model 名、Tool 件数/Unknown、幅上限、既存の location 三値）、`test/controller.test.ts`。Tool/Job 根拠が不十分な表示は unknown/非表示 | PARTIAL: Idle と選択モデルを表示。観測した Running / Unknown、current model、Tool、elapsed は NOT_RUN |
| AC-05 | 未取得・切断・失敗・TTL・race・shutdown、A→B、revert staged/cleared/committed（公開eventの `data.to`）で旧 current を戻さない。Commit後は公開境界とordered transcriptの整合が取れない間 Unknown | PASS | `test/controller.test.ts`、`test/native-read.test.ts`（未切詰め・旧cache再到着・証拠上限のUnknown、境界直前への切詰め確認後の通常追記、先頭から空になった後の追記）、`test/activity.test.ts` | NOT_RUN |
| AC-06 | 選択ノードへの遷移、構造変更・競合更新・focus/route/selection 変更時に遷移しない | PASS | `test/controller.test.ts`、`test/plugin-contract.test.ts`（proof revision と最終同期確認） | PARTIAL: Enter で選択した Session へ遷移。選択の移動だけでは遷移しない。構造変更・競合更新は NOT_RUN |
| AC-07 | 別 Root/Project の混入なし、cross-location と location unknown を区別しパス非開示 | PASS | `test/scope.test.ts`、`test/native-read.test.ts`、`test/activity.test.ts`、`test/presentation.test.ts` | PARTIAL: 同じ Project の別 Root が混入しないことを表示上で確認。別 Project と cross-location は NOT_RUN |
| AC-08 | 24/40 columns、resize、fullscreen、フォーカス、閉じる、unload cleanup | PASS（幅計算・配置・focus 移譲・cleanup の契約のみ） | `test/graph-layout.test.ts`、`test/presentation.test.ts`、`test/plugin-contract.test.ts` | PARTIAL: section 4.1 を参照。unload cleanup と Terminal 選択の保存状態は NOT_RUN |
| AC-09 | Vanilla / Justice / Freedom / compact / 外部 Plugin との共存 | PASS（additive な slot 契約のみ） | `test/plugin-contract.test.ts`。既存 Sidebar を置き換えない設計 | PARTIAL: Vanilla のみ確認。他 Plugin との共存は NOT_RUN |
| AC-10 | LLM・実行系 API・外部通信・機密保存なし | PASS | section 3 の静的検査、`test/native-read.test.ts` の read port spy | PARTIAL: ネットワーク遮断下で LLM / 外部 Provider の利用なし。遮断しない環境での観測は NOT_RUN |

注意:

- 個々のテストが AC のどの断片を担うかは上表の対応付けであり、1 ファイルが 1 AC を単独で証明するものではありません。
- AC-09 の共存は未確認の組合せを無条件に保証しません。Herdr は必須ではありません。
- FAIL / BLOCKED は現時点で 0 件です。

### 4.1 描画と focus の実機確認（2026-12-23）

本書の更新時には実機を再実行していません。以下は同日の隔離環境での確認記録で、section 1 の
限定是正より前のビルドに対するものです。

| 項目 | 結果 |
|---|---|
| 枠付き Node、世代別の横配置、接続線、Details の分離、選択 Node だけの背景強調 | PASS |
| Panel 幅による Wide / Vertical / Compact / Summary の切り替え（39〜200 列と 23 列）と選択の保持 | PASS |
| Composer から戻った後のキー操作（クリック、`<leader>` + 右） | PASS |
| `f` による全画面の開始と解除、全幅表示になる resize の後のキー操作 | PASS |
| Composer、Command Palette、Host の Terminal pane の入力に干渉しない | PASS |
| Dark / Light の枠線と見出しの視認性、モデル名と Provider の表示、ASCII 設定 | PASS |
| Running と Unknown の色と記号 | 合成した状態を実機の theme で描画して確認。実際の状態の観測は NOT_RUN |
| Root 単体、Panel 幅 24 / 160 列、多数の Agent での wheel スクロール | 描画と focus を調整する前のビルド（tarball SHA-256 `e9c5f180cf4d1dfb269f747dd1bd55639adb2235c221201cc3b28ca4bed1cafe`）で PASS。調整後のビルドでは未再確認 |

Composer の入力中に全幅表示になる幅まで狭めると、Host が focus を Panel へ移します。

## 5. 同梱確認

`npm pack --dry-run --ignore-scripts`: total files 17。`README.md`、`README.ja.md`、
`docs/compatibility.md`、`src/graph-layout.ts` を含みます。test と `docs/superpowers/` は含みません。

## 6. 残余リスクと実機でのみ確認できる項目

| 項目 | 内容 |
|---|---|
| Running / Unknown の実状態 | 実機では観測していない。Host の `session.active` は shell 実行を含まないため、確認には LLM の実行が必要 |
| cross-location | 作成した Child Session は親の Location を引き継ぎ、実機で状況を作れなかった |
| 非対応 Host と他 Plugin | 非対応版での no-op、他 Plugin との共存は未確認 |
| 通常環境の Sidebar 欠落 | 隔離環境では表示されたが、原因は未特定で解決済みではない |
| Light theme の低コントラスト | Unknown の警告色は背景比 2.46、Idle などの灰色は 3.53。記号と文字で識別する |
| 独自 theme | 未確認。Running に使う `diff.text.added` が緑とは限らない |
| 長いモデル ID | 中央を省略するため、中央だけが異なる ID は Node 上で同じに見える可能性がある。Details には全体を表示する |
| 多数の Agent | Details は Graph の下にあり、画面外になる。wheel や End でスクロールする |
| Host の構造変化 | Host が Panel の focus 先を変えると focus の移譲が働かず、キーが効かなくなる可能性がある |
| Sidebar の unmount | Sidebar が非表示のとき slot が unmount され、購読が解放されるか（README の「非表示の間は取得を停止」はこの前提に依存。実機未確認） |
| `model.selected` / `agent.selected` の頻度 | イベント頻度。これらは `attributes` に写像され、debounce 再取得のみで unknown / partial にはしない。`revert.*` は専用の revert blocking path を通り、Commit後の境界と transcript が整合するまで派生表示を unknown にする |
| Host の message cache と listener の順序 | revert 後は境界読み取りと後続 sync の同一 revision が揃うまで派生表示を隠す。実機上の cache 順序と鮮度は未確認 |
| `session.list` の挙動 | archived / default の扱いがサーバ側でどうなるか |
| 選択の表示 | 選択 Node は背景色と枠線色で示すため、色覚・低コントラスト端末での判別性 |
| CJK ambiguous width | 曖昧幅文字の端末依存の幅ずれと、狭い幅での崩れ |
| peerDependencies | 宣言していないため、Host 側型との整合は導入先で確認が必要 |

## 7. 実機受入の手順（Owner 向け）

以下は未確認項目を追加で確認する場合の手順です。section 4 の記録は、このうち隔離環境で
実施できた範囲だけです。実行には Owner の明示承認が必要です。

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
5. AC-08: 24 / 40 columns、resize、fullscreen、閉じる操作、入力・Dialog・Composer の既存操作、unload 後の cleanup を確認する。Terminal を選択した状態で Graph を開き、Host がその選択を解除して保存すること、Graph を閉じて再度開いても自動復元されないこと、ユーザーが Terminal を再選択した後の状態を記録する。承認済み隔離環境でこの選択状態を確認できない場合、当該サブ項目は **NOT_RUN** または **BLOCKED** とし、AC-08 runtime を PASS にしない。
6. AC-09: Vanilla を必須とし、許可された隔離環境に既存 Plugin がある場合のみ最小の共存確認を行う。未導入なら追加せず NOT_RUN。
7. AC-10: 追加の LLM リクエストが発生しないことを許可された観測手段で確認する。収集するのは件数と分類のみで、実データ・機密・生トレースは収集しない。

### 7.3 停止条件

人間の入力の破壊、重大な誤帰属、機密の漏えい、実行系 API の呼び出しを観測した場合は、
対象機能を停止して Owner に戻します。課金・設定変更・再実行は無断で行いません。
