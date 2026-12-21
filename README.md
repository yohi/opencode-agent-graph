# opencode-agent-graph

OpenCode **2.5.1** の会話画面に、同じ Root Session に属する Agent 群の親子関係と
稼働状態を表示する、読み取り専用の TUI Plugin です。

> **状態: 実機未確認 (MVP)**
> 型検査・単体テストのみ実施済みです。OpenCode 実機での読み込み・描画・キー操作は
> 未確認であり、runtime verified ではありません。

## 概要

- Sidebar に小さな Summary（Running / Idle / Unknown の人数、取得状態）を**追加**します。
  既存の Sidebar 内容は置き換えません。
- `/agent-graph`（またはコマンドパレットの `Agent Graph: open session tree`）で
  Native Panel に Session Tree を表示します。
- Tree は Session の明示的な親子関係（`parentID`）のみです。Task 間の依存関係（DAG）ではありません。
- Herdr / Justice / Freedom / tui-compact などには依存しません。

## 導入

npm への公開は行っていません（`package.json` は `private: true`）。
ローカルの checkout を OpenCode の TUI Plugin として指定してください。
公開入口は `./tui`（`src/tui.tsx`、TypeScript/TSX のまま配布）です。

具体的な Plugin 指定方法は OpenCode 2.5.1 の TUI Plugin ドキュメントに従ってください。
Plugin ID は `opencode-agent-graph` です。

### オプション

| キー | 値 | 意味 |
|---|---|---|
| `ascii` | `true` | Tree の接続線や記号を ASCII のみで表示します |

## 使い方

1. Session を開きます（Home 画面ではコマンドは無効です）。
2. `/agent-graph` を実行するか、パレットから `Agent Graph: open session tree` を選びます。
3. Panel にフォーカスがある間だけ、次のキーが有効です。

| キー | 動作 |
|---|---|
| `↑` / `↓` | 選択を移動 |
| `Enter` | 選択した Session に移動（移動前に所属を再確認） |
| `f` | 全画面表示の切替（Host 機能） |

Panel を閉じる・Escape・リサイズは OpenCode Host の操作に従います。
自動で Panel を開くことはありません。
Terminal の選択状態に対する Host の挙動は実機未確認です。受入時は Terminal を選択して
Graph を開き、選択が解除・保存されるか、閉じて再度開いた後に自動復元されないかを確認してください。
自動復元を前提にせず、Terminal が必要な場合はユーザーが再選択してください。

## 表示の意味

| 表示 | 意味 |
|---|---|
| `running` | 最新の稼働中一覧、または同じ取得世代の開始イベントで稼働中と確認できた |
| `idle` | 最新の稼働中一覧に含まれない、または整合した終了イベントを確認した |
| `unknown` | 未取得・取得失敗・期限切れ・矛盾などで判定できない（idle とはみなしません） |
| `idle (succeeded / failed / interrupted)` | 現在は idle で、最後の実行結果が分かっている |
| `[current]` / `[last]` | 現在の実行 / 直近の過去の実行で観測したモデル |
| `[selected]` | Session に設定されたモデル（観測値ではありません） |
| `[unknown] model ?` | モデルを確認できない |
| `cross-location` / `location unknown` | Root とは異なる公開 directory / 比較根拠なし。パス自体は表示しません |
| `tools: N running` / `tools: ?` | 現在の実行に帰属できる稼働 Tool 数 / 根拠不足 |
| `Loading…` | 取得中 |
| `Snapshot: partial` | 上限・失敗・途中の構造変更などで一部のみ取得 |
| `Activity: stale` | 稼働状態の最後の取得成功から 15 秒以上経過、または直近の取得失敗 |
| `Unknown · <理由>` | Root を確定できない等。理由は固定の分類のみ表示 |

Panel の幅（Host が渡す列数）が 40 列未満ではモデル等の詳細行を省略して Agent と状態を優先し、24 列未満では Summary のみを表示します。選択中の行は背景色で強調します。

## 制約

- 対象は OpenCode **2.5.1** のみです。それ以外のバージョンでは何も登録・取得せず、
  短い通知を 1 回表示するだけです。
- 読み取りと人間による画面遷移のみ行います。Agent の起動・停止・再実行、
  Session の作成・更新・削除、プロンプト送信、権限・設定の変更は行いません。
- 外部通信・外部プロセス・独自の永続化・追加の LLM 呼び出しはありません。
- プロンプト、Reasoning/Text、Tool の入出力、タイトル、description、パスは表示・保存しません。
- 取得上限: 250 nodes、深さ 16、1 ページ 50 件、1 回の構造取得あたり最大 300 リクエスト。
  上限に達した場合は `Snapshot: partial` と表示します。
- Sidebar と Panel が両方とも非表示の間は取得を停止します（Host が非表示時に unmount する前提。実機未確認）。

## 開発

```sh
npm test
npm run typecheck
npm pack --dry-run --ignore-scripts
```

## License

MIT
