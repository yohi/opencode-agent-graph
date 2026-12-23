# OpenCode Agent Graph

[English](README.md)

> [!NOTE]
> この文書は [README.md](README.md) の日本語訳です。内容に差異がある場合は英語版を正とします。

OpenCode 2.5.1 の TUI Plugin として、同じ Root Session に属する Agent の親子関係と
稼働状態の概要を表示する、読み取り専用の Plugin です。

> **MVP — 実機では未確認です。** 単体テストと型検査は実行済みです。
> OpenCode 実機での読み込み、描画、キー操作は未確認です。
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
**Agent Graph: open session tree** を選んでください。Native Panel には Session Graph が表示されます。
幅が十分ある場合は世代を横方向に並べ、狭い場合は縦方向のコンパクトな Tree に切り替えます。
選択中の Agent の詳細は Graph の下に表示されます。Panel に focus がある間、矢印キーで Session を選び、
`Enter` で移動し、`f` で全画面表示を切り替えます。閉じる操作、Escape、resize は Host の操作に従います。

## 主な機能

- 既存の Sidebar を置き換えず、Running / Idle / Unknown の概要を追加します。
- 明示された Session の親子関係を表示します。Task の依存関係を示す DAG ではありません。
- 広い Panel では親から子の世代を横方向に並べ、狭い場合はコンパクトな縦 Tree にします。
- 広い Graph でも各 Agent の状態、Model の取得根拠、Location の関係を保持し、選択詳細では同一・異なる・不明を区別します。
- 選択中の Agent について、取得できた Model、状態、経過時間、親、Tool 情報を表示します。
- 観測した稼働状態と、Unknown または stale な状態を区別します。
- Herdr、Justice、Freedom、tui-compact への依存はありません。

## 設定

`ascii` を `true` にすると、Tree の接続線と記号を ASCII のみで表示します。

## 制約と状態

- 対象は OpenCode 2.5.1 のみです。それ以外の版はサポート対象外です。
- 読み取りと人が行う画面操作のみです。Agent の起動・停止、Session や設定の変更、
  prompt の送信、追加の LLM 呼び出しは行いません。
- 外部通信・外部 process・Plugin 独自の永続化はありません。
- Prompt、Reasoning / Text、Tool の入出力、title、description、path は表示・保存しません。
- 実機での受入と未検証の Plugin 組合せは未確認です。単体・静的検証は実機受入を意味しません。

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
