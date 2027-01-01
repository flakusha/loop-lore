<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

[![EN](https://img.shields.io/badge/EN-blue)](../../README.md)
[![中文](https://img.shields.io/badge/中文-blue)](README.zh.md)
[![Español](https://img.shields.io/badge/Español-blue)](README.es.md)
[![日本語](https://img.shields.io/badge/日本語-blue)](README.ja.md)
[![한국어](https://img.shields.io/badge/한국어-blue)](README.ko.md)
[![Русский](https://img.shields.io/badge/Русский-blue)](README.ru.md)
[![Français](https://img.shields.io/badge/Français-blue)](README.fr.md)

# loop-lore

**LLM RPG チャット & もっと。**

インスパイア:

- [SillyTavern](https://github.com/SillyTavern/SillyTavern)
- [Odysseus](https://github.com/pewdiepie-archdaemon/odysseus)
- [Open WebUI](https://github.com/open-webui/open-webui)

loop-lore は中核機能 — キャラクター、チャット、ワールドブック、マルチバックエンド
LLM — を健全な基盤の上に再構築します:

- **TypeScript + Bun** — フロントエンドとサーバーは Bun がトランスパイル
  （事前コンパイルなし）。ネイティブ Rust/WASM ステージは任意かつオプトイン
- **データベース駆動** — `bun:sqlite` ローカルを Kysely で利用
  （`src/db/index.ts` `createSqliteDialect`）。PostgreSQL は `DbType`
  列挙値のみで、方言の配線は未実装
- **TUI モード** — pi-tui ベースのターミナル UI（ブラウザ不要）
- **Web UI** — htmx + Alpine.js（軽量。`bun run dev`/`build` が
  `scripts/build-frontend.mjs` でフロントエンドをビルド）
- **アセット** — 画像/音声/動画をあらゆるエンティティに多態的にリンク
- **アシスタント** — ユーザー支援（提案、ヒント、トラブルシューティング）
- **クリーンなコード** — 小ファイル、厳格な型、サイズゲート
  （`scripts/check-file-size.ts --strict`）

システムレイヤー、設計原則、主要な決定事項は
[`docs/spec/architecture.md`](../../docs/spec/architecture.md) を参照して
ください。プロジェクト構造の信頼できる情報源は `src/` と
[`AGENTS.md`](../../AGENTS.md) です — この README のディレクトリ一覧は数日で
古くなります。

機能ステータスは `.plan/epics-index.md`、進行中の作業は
`.plan/priority-matrix.md` にあります
（いずれも生成アーティファクトで未追跡、`bun run plan:artifacts` で再生成）—
ここでは重複させません。新しいクローンでは存在しない場合があります。

## ブランチ

- `dev` — デフォルトの統合ブランチ。すべての作業は `giwt finalize` 経由で
  ここに着地します。
- `stg` — `dev` 上の安定チェックポイント。パッチ修正のみ（リモート参照）。
- `master` — 確定済みリリースのみ。タグ昇格のみで、直接コミットしません。

完全なポリシー: [`docs/meta/workflow.md`](../../docs/meta/workflow.md) — ブランチ階層は
リンクのみで重複させません。

---

## クイックスタート

```bash
# 前提条件: Bun (https://bun.sh)
bun install
bun run db:migrate

# Web サーバーを起動
bun run dev

# TUI を起動 (別のターミナルで)
bun run tui

# すべてのチェックを実行 (チェックゲートスイート)
bun run check

# テストを実行
bun run test:unit
```

完全版ガイド: [`docs/guide/getting-started.md`](../../docs/guide/getting-started.md)。

## 状態とインスタンス

実行時データは XDG 状態ディレクトリ（`~/.local/state/loop-lore`）にインスタンス
ごとのサブディレクトリとして置かれ、リポジトリ内には置きません。
`bun run start --instance demo`（または `LOOP_LORE_INSTANCE=demo`）で 2 つ目の
コピーを分離できます。明示パス（`LOOP_LORE_DB_PATH` など）がすべてを上書きします。
詳細: [`docs/guide/state-and-instances.md`](../../docs/guide/state-and-instances.md)。

---

## ドキュメント

- [`docs/README.md`](../../docs/README.md) — ドキュメントハブ (方針、全体索引)
- [`docs/spec/`](../../docs/spec/) — 中核仕様 (アーキテクチャ、キャラクター、チャット、RPG、暗号化、テレメトリ、…)
- [`docs/frontend/`](../../docs/frontend/) — UX 仕様 (コンポーネント、チャット、ギャラリー、キャラクター、…)
- [`docs/guide/`](../../docs/guide/) — ユーザーガイド (インストール、初めてのチャット、ギャラリー、キャラクター、ワールド、ペルソナ、設定)
- [`docs/reference/`](../../docs/reference/) — リファレンス (API 仕様)
- [`docs/ideas/`](../../docs/ideas/) — 設計アイデアと提案
- [`docs/meta/`](../../docs/meta/) — リサーチ、評価、レビュー、ワークフロー
- [`docs/i18n/`](../i18n/) — README の翻訳
- [`.plan/`](../../.plan/) — タスク管理 (アクティブな作業の信頼できる情報源)
- [`.agents/references/`](../../.agents/references/) — コーディング規約 (禁止パターン、推奨事項)
- [`AGENTS.md`](../../AGENTS.md) — エージェント指示とプロジェクト概要

---

## ライセンス

LGPL-3.0-or-later (コアコード)、MIT (ドキュメント)、Apache-2.0 OR MIT (プラグイン)\
全文は [LICENSE](../../LICENSE) と [LICENSES/](../../LICENSES/) を参照してください。
