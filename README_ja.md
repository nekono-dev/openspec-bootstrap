# openspec-bootstrap

[English](README.md) | 日本語

`openspec init` の代わりに [OpenSpec](https://github.com/Fission-AI/OpenSpec) を導入するツールです。次の状態になります。

1. OpenSpec が作るファイルを git に載せない（`.gitignore` に除外行を追記）。
2. Claude Code と Codex の両方で使える。
3. clone 直後でも自動で整う（セッション開始のフックが導入し直す）。
4. 子のエージェントを、安いモデルや別の提供元で動かせる（任意）。

OpenSpec は 2.4.1 に固定し、拡張ワークフローをすべて入れます。

## 使い方

導入先の git リポジトリのルートで実行します。

```bash
npx github:nekono-dev/openspec-bootstrap                  # Claude Code と Codex
npx github:nekono-dev/openspec-bootstrap --agents claude
```

| オプション | 内容 |
|---|---|
| `--agents <一覧>` | `claude` / `codex` をカンマ区切り。既定は設定の値、なければ両方 |
| `--patch-set <名前>` | 委任の文言: `none`（既定）/ `b1` / `b2` / `b3` |
| `--dir <パス>` | 導入先（既定はカレントディレクトリ） |
| `--agent-guard` / `--no-agent-guard` | 役割別以外の子の起動を止めるフック。既定は、差し込みセットが `none` 以外のときだけ入れる |
| `--agent-docs <一覧>` | `CLAUDE.md` / `AGENTS.md`（`claude` / `agents`）を雛形で置き換える。既定は `--agents` に合わせる |
| `--no-agent-docs` | `CLAUDE.md` / `AGENTS.md` に触らない |
| `--dry-run` | 検査だけ行い、何も書かない |

導入後は、セッションを開き直してください。

## 導入されるもの

コミット対象: `.gitignore`、`CLAUDE.md` / `AGENTS.md`（雛形）、`.openspec-bootstrap/{settings.json,install.mjs}`、`.claude/settings.json` と `.codex/hooks.json` のフック設定、`openspec/`（仕様と変更案）。
git に載らないもの: スキル（`.agents/skills/`。`.claude/skills/` はそこへのリンク）、役割別の子（`.claude/agents/`、`.codex/agents/`）、`.codex/config.toml`、`.openspec-bootstrap/` の残り。

スキルは `node .openspec-bootstrap/openspec.mjs` 経由で OpenSpec を呼ぶため、別途インストールは不要です。OpenSpec の版が変わって書き換えがずれたときは、黙って飛ばさず導入を止めます。

## clone 先での自動導入

clone 直後にセッションを開くと自動で導入し直します。スキルを読み込むため、その後に一度開き直してください。
Codex では、フックの承認とプロジェクトの信頼が必要です。設定の `bootstrap.ref`（本ツールの版）は `npx github:...` で導入すると自動で書かれます。

## 子への委任

| セット | 内容 |
|---|---|
| `none`（既定） | 差し込まない。子の定義も置かない |
| `b1` | 各スキルに「任せてよい」という任意の段落を足す |
| `b2` | `b1` に加え、apply の実装と explore の調査を子に任せる |
| `b3` | 子への委任を必須にし、verify は別の提供元のレビューを必須にする |

既定が `none` なのは、比較実験で安くも速くもならなかったためです（[docs/experiments.md](docs/experiments.md)）。Codex はプロジェクトを信頼済みにしないと子の定義を読まないため、実際の起動はセッション記録で確かめてください。

既定のモデル（`settings.json` の `models` で上書き可）:

| 役割 | Claude | Codex |
|---|---|---|
| implement / investigate | haiku（high） | gpt-6-luna（high） |
| review / debug | sonnet（medium） | gpt-6.2-sol（medium） |
| author | sonnet（high） | gpt-6.2-sol（high） |

## 開発

```bash
npm test    # 単体テスト（ネットワーク不要）
```
