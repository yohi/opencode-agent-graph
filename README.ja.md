# OpenCode Agent Graph

[English](README.md)

> [!NOTE]
> この文書は [README.md](README.md) の日本語訳です。内容に差異がある場合は英語版を正とします。

OpenCode 2.5.1 の TUI Plugin として、同じ Root Session に属する Agent の親子関係の
Graph と稼働状態の概要を表示する、読み取り専用の Plugin です。

> **MVP — 実機確認は一部のみです。** 隔離した OpenCode 2.5.1 TypeScript TUI で、
> 合成 Session とローカルで作成した package を使い、Panel の描画、キー操作の focus、
> 画面遷移を確認しました。観測した Running と Unknown の状態、その後に変更した Tool の行、
> 深い階層の行、Capability の確認など、一部は実機では未確認です。
> [互換性と受入の記録](docs/compatibility.md)を参照してください。

## まず試す

次に作成される GitHub Release に合わせて、この package を
`@yohi/opencode-agent-graph` として GitHub Packages に private で公開します。
公開後は、
`@yohi` scope の registry を `https://npm.pkg.github.com` に設定し、
package を読む権限のある token で認証して npm install するか、
ローカル checkout を使ってください。どちらの場合も
[OpenCode TUI Plugin の説明](https://opencode.ai/docs/build/plugins/cli/)に従い、
OpenCode 2.5.1 の TUI Plugin として設定してください。Plugin ID は
`opencode-agent-graph`、package entry は `./tui` です。

Session を開いて `/agent-graph` を実行するか、command palette から
**Agent Graph: open session tree** を選んでください。

## 使い方

Native Panel は、Agent の Node を並べた Graph と、その下の独立した
**Selected Agent**（詳細）の枠で構成されます。選択中の Node は強調表示されます。

```text
Agent Graph / Wide
0 running · 4 idle · 0 unknown
┌──────────────────────┐    ┌──────────────────────┐    ┌──────────────────────┐
│ build                │─┬──│ explore              │────│ grand                │
│ ○ idle               │ │  │ ○ idle               │    │ ○ idle               │
│ sel: synthetic-model │ │  │ sel: synthetic-model │    │ sel: synthetic-model │
│ tools: ?             │ │  │ tools: ?             │    │ tools: ?             │
└──────────────────────┘ │  └──────────────────────┘    └──────────────────────┘
                         │  ┌──────────────────────┐
                         └──│ review               │
                            │ ○ idle               │
                            │ model ?              │
                            │ tools: ?             │
                            └──────────────────────┘
┌─Selected Agent──────────────────────────────────────────────────────────────────┐
│ Agent: build · idle                                                             │
│ Model: [selected] acceptance/synthetic-model                                    │
│ Parent: root                                                                    │
│ Location: same directory                                                        │
│ Elapsed: unknown                                                                │
│ tools: ?                                                                        │
└─────────────────────────────────────────────────────────────────────────────────┘
↑↓/←→ select · Enter session · f full
```

*合成 Session を描画した例です。*

Panel に focus がある間、次の操作ができます。

| キー | 操作 |
| --- | --- |
| 上 / 下 | 前または次の Agent を選択 |
| 左 / 右 | 親または子を選択 |
| `Enter` | 選択した Session を検証して移動 |
| `f` | 全画面表示を切り替え |

閉じる操作、Escape、resize は Host の操作に従います。

Layout は terminal ではなく Panel の幅に応じて切り替わります。

| Panel の幅（列） | Layout |
| --- | --- |
| 80 以上 | Wide: 世代を左から右の列に配置。収まらない場合は縦配置 |
| 40〜79 | Vertical: 字下げした Node と接続線 |
| 24〜39 | Compact: 縮小した縦配置の Node |
| 24 未満 | 件数の Summary のみ |

深い階層などで枠付きの Node が収まらない場合は、コンパクトな文字の Tree を表示します。各行は状態、
モデル、Location の関係、Tool の状態を保持し、字下げできないほど深い階層は世代の番号で示します。

各 Node には Agent 名、状態（`●` running、`○` idle、`?` unknown）、短いモデル名を表示します。
モデル名の前の記号は根拠を示します。`sel:` は Session に選択されたモデル、`cur:` は現在の実行で観測、
`last:` は最後に観測、`model ?` は不明です。選択されたモデルは、実際に使われたモデルの根拠では
ありません。同じモデル ID が異なる Provider にある場合は、`via` の行で Provider を示します。
長い Provider 名は省略せず折り返します。長いモデル ID は中央を省略しますが、グラフ内の異なる ID が
同じ表示になる場合は、省略せず折り返します。
詳細の枠には Provider、モデル ID、取得根拠を省略せず表示します。
すべての Node は実行中の Tool 数を示します。`tools: ?` は不明であり、0 件ではありません。記録がある
経過時間と、同一ディレクトリ以外の Location の関係も、モデルの下に表示します。

## 主な機能

- 既存の Sidebar を置き換えず、Running / Idle / Unknown の概要を追加します。
- 明示された Session の親子関係を表示します。Task の依存関係を示す DAG ではありません。
- 各 Agent を枠付きの Node で描き、検証できた直接の親子だけを線で結びます。
- 世代ごとに横へ並べる Wide の Graph から、縦、Compact、Summary の表示へ切り替えます。
- データや Panel の大きさが変わっても、Session 単位で選択を保持します。
- 選択中の Agent について、取得できた Model、状態、最後の実行結果、経過時間、親、Location の関係、
  Tool 情報を表示します。Location の関係は同一・異なる・不明を区別します。
- 観測した稼働状態と、Unknown または stale な状態を区別します。
- Herdr、Justice、Freedom、tui-compact への依存はありません。

## 設定

`ascii` を `true` にすると、枠線、接続線、記号を ASCII のみで表示します。

## 制約と状態

- 対象は OpenCode 2.5.1 のみです。それ以外の版はサポート対象外です。
- 読み取りと人が行う画面操作のみです。Agent の起動・停止、Session や設定の変更、
  prompt の送信、追加の LLM 呼び出しは行いません。
- 外部通信・外部 process・Plugin 独自の永続化はありません。
- Prompt、Reasoning / Text、Tool の入出力、title、description、path は表示・保存しません。
- 実機での受入は一部のみで、未検証の Plugin 組合せは未確認です。単体・静的検証は実機受入を意味しません。

詳しい挙動と受入状況は[互換性と受入の記録](docs/compatibility.md)、
技術上の正本は[規範的なMVP設計仕様](docs/superpowers/specs/2026-12-21-opencode-agent-graph-mvp-design.md)を参照してください。

## Release

Release Please が Conventional Commits に基づき、CHANGELOG、version 更新、tag、
GitHub Release を管理します。対象 branch は `master` です。root manifest の初期 version は
`0.1.0` です。新しい GitHub Release の作成時に、その version を
GitHub Packages に公開します。
package は private のため、取得には `read:packages` 権限のある token が必要です。
既存 Release は再公開しません。この変更の準備中に Release は作成していません。

## 開発

```sh
npm ci
npm test
npm run typecheck
npm pack --dry-run --ignore-scripts
```

作業の進め方は[コントリビューションガイド](CONTRIBUTING.md)を参照してください。

## License

MIT
