# コントリビューション

[English](CONTRIBUTING.md)

> [!NOTE]
> この文書は [CONTRIBUTING.md](CONTRIBUTING.md) の日本語訳です。内容に差異がある場合は英語版を正とします。

この Plugin の読み取り専用の動作と、OpenCode 2.5.1 のサポート範囲を保ってください。
技術上の正本はMVP設計仕様、検証状態の正本は[互換性と受入の記録](docs/compatibility.md)です。

## 必要なもの

- Node.js 24
- npm
- Git

## ローカル検証

lockfile に従って依存を入れ、以下を実行してください。

```sh
npm ci
npm test
npm run typecheck
npm pack --dry-run --ignore-scripts
```

package dry run は package の内容を調べるだけで、公開はしません。この package は private です。

Markdown を変更した場合は、見出し、相対 link、言語間の整合、適用される
`markdownlint-cli2` ルールを確認してください。GitHub Actions workflow を変更した場合は、
`actionlint` が使える環境で変更した workflow を検証してください。差分全体も確認し、
`git diff --check` を実行してください。

## 検証の範囲

単体テスト、型検査、package 内容の確認、workflow lint はローカルまたは静的な検証です。
OpenCode 実機で Plugin が読み込まれ、期待どおり動くことの証明にはなりません。
この文書に記載された隔離 Host の証拠なしに
[`docs/compatibility.md`](docs/compatibility.md)を実機受入済みに更新しないでください。

検証のために package を公開したり、release workflow を実行したりしないでください。
Release 設定と CI workflow の変更には、それぞれ定めた承認手順が必要です。

## 文書の正本

- [README](README.md) — English の project entry
- [互換性と受入の記録](docs/compatibility.md) — 検証記録
- [MVP設計仕様](docs/superpowers/specs/2026-12-21-opencode-agent-graph-mvp-design.md) — 技術上の正本

## License

Contribution は project の MIT License に従います。
