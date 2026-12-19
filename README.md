# openspec-bootstrap

[OpenSpec](https://github.com/Fission-AI/OpenSpec) を、次の状態で導入するツールです。OpenSpec の `init` の代わりに、こちらを実行します。

1. **OpenSpec が置くファイルを git に載せない**（`.gitignore` に除外行を追記する）
2. **Claude Code と Codex の両方で使える**
3. **clone した先でも、セッションを開くだけで同じ環境になる**（セッション開始のフックが導入し直す）
4. **子のエージェントを、指揮役と違う安いモデル・別の提供元で動かせる**（任意。後述）

OpenSpec 本体は固定版（2.4.1）を使い、拡張ワークフロー（propose / explore / new / continue / apply / update / ff / sync / archive / bulk-archive / verify / onboard）をすべて入れます。

## 使い方

導入先のリポジトリのルート（git リポジトリのルート）で実行します。

```bash
npx github:nekono-dev/openspec-bootstrap                       # Claude Code と Codex の両方
npx github:nekono-dev/openspec-bootstrap --agents claude
```

| オプション | 内容 |
|---|---|
| `--agents <一覧>` | 導入する対象（`claude` / `codex` をカンマ区切り）。既定は設定ファイルの値、なければ両方 |
| `--patch-set <名前>` | 子への委任の文言の差し込みセット（`none` / `b1` / `b2` / `b3`）。既定は `none`（差し込みなし） |
| `--dir <パス>` | 導入先（既定はカレントディレクトリ） |
| `--agent-guard` / `--no-agent-guard` | 役割別以外の子の起動を止めるフックを入れるか。既定は、差し込みを使うときだけ入れる |
| `--agent-docs <一覧>` | `CLAUDE.md` / `AGENTS.md` を、OpenSpec で開発するための雛形で**丸ごと置き換える**（`claude` / `agents` をカンマ区切り）。既定は設定ファイルの値、なければ導入する対象に合わせる（claude → `CLAUDE.md`、codex → `AGENTS.md`） |
| `--no-agent-docs` | `CLAUDE.md` / `AGENTS.md` に触らない |
| `--dry-run` | 検査まで行い、導入先には何も書かない |

導入後は、新しくセッションを開き直してください。

## clone した先での自動導入（確認済みの挙動）

clone 直後にセッションを開くと、セッション開始のフックが導入し直します。導入したそのセッションではスキルが見えないため、**一度終了して開き直す**とスキルが使えます。

- Claude Code: フックが導入し、画面にも「開き直してください」と通知が出ます。
- Codex: フックの承認（対話画面で許可）が済むと、次のセッションから導入されます。導入の成功は**画面には出ません**（モデルへの指示として渡されます）。承認後の最初のセッションは、開き直してください。
- 設定の `bootstrap.ref`（本ツールの版）が必要です。`npx github:...` で導入すると自動で書かれます。

## 導入先にできるもの

**[git]** はコミット対象、**[除外]** は `.gitignore` により git に載りません。

```
<アプリ>/
├─ .gitignore                          [git]  除外行が追記される
├─ CLAUDE.md / AGENTS.md               [git]  OpenSpec で開発するための雛形（既存の内容は退避せずに置き換える。--no-agent-docs で触らない）
├─ .openspec-bootstrap/settings.json   [git]  共有設定（版・対象・差し込みセット・モデルの上書き）
├─ .openspec-bootstrap/install.mjs     [git]  インストーラ（フックから呼ばれ、導入し直す）
├─ .openspec-bootstrap/require-openspec-agent.mjs [git] 役割別以外の子の起動を止めるフック
├─ .claude/settings.json               [git]  セッション開始などのフックが差し込まれる（既存の内容は残る）
├─ .codex/hooks.json                   [git]  同上（Codex）
├─ .agents/skills/openspec*/           [除外] スキルの実体（Codex が読む）
├─ .claude/skills/openspec*            [除外] 上へのリンク（Claude Code が読む）
├─ .claude/agents/openspec-*.md        [除外] 役割別の子（Claude。差し込みセットが none 以外のときだけ）
├─ .codex/agents/openspec_*.toml       [除外] 役割別の子（Codex。同上）
├─ .codex/config.toml                  [除外] Codex の権限設定
├─ .openspec-bootstrap/ の残り         [除外] openspec.mjs（OpenSpec を呼ぶ入口）、delegate.mjs、installed.json
└─ openspec/                           [git]  config.yaml・specs/・changes/（利用中に作られる成果物。既存は上書きしない）
```

スキルの中の `openspec <コマンド>` は、固定版を `npx` で呼ぶ入口 `node .openspec-bootstrap/openspec.mjs <コマンド>` に書き換えます。
そのため、導入先に OpenSpec を別途入れる必要はありません。OpenSpec の版が変わって文面がずれた場合は、黙って漏らさず導入を止めます。

## CLAUDE.md / AGENTS.md の雛形

導入時に、`CLAUDE.md`（Claude Code が読む）と `AGENTS.md`（Codex が読む）を、同じ本文の雛形 `templates/agent-docs.md` で置き換えます。
雛形の方針は「OpenSpec に縛られず、ただし無視しない」です。

- 依頼が仕様（振る舞い・コマンドや API・データ形式・要件）に関わるかを先に判断させる。関わるなら `openspec-propose` から始め、提案の前にコードを書かない。
- 仕様に関わらない小さな変更（誤字・コメント・整形・振る舞いを変えない整理など）は、OpenSpec を使わずに直接直す。
- OpenSpec のスキルの手順と停止点に従う。OpenSpec 2.4.1 の `openspec-propose` は「依頼が実装まで求めていても、提案を示したら止まり、apply の依頼を待つ」と定めているため、雛形でもこれを上書きしない。

プロジェクト固有の指示は、末尾の欄に書き足してください。セッション開始のフックによる再導入では書き換えません（利用者の追記を消さないため）。

比較実験の条件と結果は [docs/experiments.md](docs/experiments.md#claudemd--agentsmd-の文面) にあります。

## 子への委任（差し込みセット）

OpenSpec 2.4.1 のスキルには、子のエージェントを呼ぶ記述がありません。
そこで、本ツールが委任の文言を差し込めます。差し込みの強さは 4 段階です。

| セット | 内容 |
|---|---|
| `none`（既定） | 差し込まない。子の定義（`.claude/agents`・`.codex/agents`）も置かない |
| `b1` | 各スキルに「任せてよい」という任意の 1 段落を足す |
| `b2` | `b1` に加えて、apply の実装と explore の調査を子に任せる文に置き換える |
| `b3` | apply・explore で「必ず子に任せる」と強く書き、verify に別の提供元によるレビューを必須にする |

既定が `none` なのは、比較実験で、差し込んでも安くも速くもならなかったためです（[docs/experiments.md](docs/experiments.md#子への委任の差し込み)）。使う場合は、費用と所要時間を見ながら試してください。

### 設計上の制約

- Claude と Codex は同じスキル文を読むため、差し込む文には両方の呼び名（`openspec-implement` と `openspec_implement` など）を併記します。
- Codex は、子の指名を文章で頼む方式で、Claude ほど強制力がありません。
- Codex は、**プロジェクトを信頼済みにしないと、プロジェクト内の子の定義（`.codex/agents`）を読みません**。
  読んでいないのに「子を起動した」と答えることがあるため、実際の起動はセッション記録で確かめてください。
  信頼とフックの承認は、利用者が行います（本ツールは書き込みません）。
- 別の提供元によるレビューは、`.openspec-bootstrap/delegate.mjs` が `codex exec` / `claude -p` を読み取り専用で呼びます。
  相手が使えない（利用上限など）ときは、指揮役が自分で確認します。

## モデルの既定表

役割ごとの既定は次のとおりです。`settings.json` の `models` で上書きできます。

| 役割 | Claude | Codex |
|---|---|---|
| implement / investigate | haiku（思考量 high） | gpt-6-luna（high） |
| review / debug | sonnet（medium） | gpt-6.2-sol（medium） |
| author | sonnet（high） | gpt-6.2-sol（high） |

## 開発

```bash
npm test      # 単体テスト（ネットワーク不要）
```

導入先で何を足したかは、`npx ... --dry-run` で、書き込まずに確かめられます。
