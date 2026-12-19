// コマンドライン入口。導入の流れ: 前提検査 → ステージング → 差分 → 検査 → 配置。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConfig, ConfigError, PATCH_SETS, readConfig, resolveSettings, writeConfig } from './config.mjs';
import { docPaths, loadTemplate, writeAgentDocs } from './agent-docs.mjs';
import { appendExcludes } from './gitignore.mjs';
import { GUARD_PATH, planHooks, writeHooks } from './hooks.mjs';
import { DEFAULT_SOURCE, currentRef } from './self.mjs';
import { checkCodexModels, listCodexModels, ModelError } from './models.mjs';
import { addAgents, addCodexConfig, addDelegate, addWrapper, applyPatches, PatchError, rewriteCli } from './overlay.mjs';
import { placeFiles, PlaceError } from './place.mjs';
import { OPENSPEC_VERSION, collectFiles, stageAll, StageError } from './stage.mjs';

const HELP = `openspec-bootstrap — OpenSpec を、導入物の git 除外と役割別のモデル指定つきで導入する

使い方（導入先のリポジトリのルートで実行）:
  npx openspec-bootstrap [--agents claude,codex] [--patch-set none|b1|b2|b3] [--agent-docs claude,agents | --no-agent-docs] [--dry-run]

オプション:
  --agents <一覧>   導入する対象（claude / codex をカンマ区切り）。既定は設定ファイルの値、なければ両方
  --patch-set <名前> 委任の文言の差し込みセット（${PATCH_SETS.join(' / ')}）。既定は設定ファイルの値、なければ none
  --dir <パス>      導入先（既定はカレントディレクトリ。git リポジトリのルートであること）
  --agent-guard     子の起動を止めるフックを入れる（既定は patch-set が none 以外のときだけ。設定 hooks.agentGuard に残る）
  --no-agent-guard  子の起動を止めるフックを入れない（以前に入れたものは取り除かない）
  --agent-docs <一覧> CLAUDE.md / AGENTS.md を OpenSpec で開発するための雛形で丸ごと置き換える（claude / agents をカンマ区切り）。
                    既定は設定ファイルの値、なければ導入する対象に合わせる（claude → CLAUDE.md、codex → AGENTS.md）。既存の内容は退避しない
  --no-agent-docs   CLAUDE.md / AGENTS.md に触らない（選択は設定 agentDocs に残る）
  --dry-run         ステージングと検査まで行い、導入先には何も書かない
  -h, --help        このヘルプ

OpenSpec は固定版 ${OPENSPEC_VERSION} を使う（拡張ワークフローをすべて導入）。設定は導入先の .openspec-bootstrap/settings.json に残る。
導入先には、セッション開始のフックと、導入し直すインストーラ（.openspec-bootstrap/install.mjs）も置かれる。`;

export class UsageError extends Error {}

const INSTALLER_PATH = '.openspec-bootstrap/install.mjs';

// 導入済みの印（git 除外）。インストーラが、設定の変更を見分けるために読む。
async function writeMarker(dir, configText) {
  const digest = createHash('sha256').update(configText).digest('hex');
  await writeFile(path.join(dir, '.openspec-bootstrap', 'installed.json'), `${JSON.stringify({ digest, at: new Date().toISOString() }, null, 2)}\n`);
}

export function parseArgs(argv) {
  const flags = { dir: '.', dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (name) => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${name} には値が必要です。`);
      return v;
    };
    if (arg === '-h' || arg === '--help') flags.help = true;
    else if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--agent-guard') flags.agentGuard = true;
    else if (arg === '--no-agent-guard') flags.agentGuard = false;
    else if (arg === '--agents') flags.agents = value(arg).split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--patch-set') flags.patchSet = value(arg);
    else if (arg === '--agent-docs') flags.agentDocs = value(arg).split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--no-agent-docs') flags.agentDocs = [];
    else if (arg === '--dir') flags.dir = value(arg);
    else throw new UsageError(`未知のオプションです: ${arg}\n\n${HELP}`);
  }
  return flags;
}

// 導入先が git リポジトリのルートかを確かめる（.gitignore の行はルート基準の書き方のため）。
async function assertRepoRoot(dir) {
  const top = await new Promise((resolve, reject) => {
    execFile('git', ['rev-parse', '--show-toplevel'], { cwd: dir }, (err, stdout) => {
      if (err) reject(new UsageError(`${dir} は git リポジトリではありません。`));
      else resolve(stdout.trim());
    });
  });
  if ((await realpath(top)) !== (await realpath(dir))) {
    throw new UsageError(`git リポジトリのルート（${top}）で実行してください。`);
  }
}

// 配置したパスのうち、既に git で追跡されているものを返す（確認用。最大 5 件）。
async function trackedAmong(dir, paths) {
  const out = await new Promise((resolve) => {
    execFile('git', ['ls-files', '-z'], { cwd: dir, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
  });
  const tracked = new Set(out.split('\0'));
  return paths.filter((p) => tracked.has(p)).sort().slice(0, 5);
}

// 書き換え表（patches/）を読む
const packageRoot = () => path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadJson(dirName, file) {
  return JSON.parse(await readFile(path.join(packageRoot(), dirName, file), 'utf8'));
}

// 差し込みセット。none は何も差し込まない。
async function loadPatchSet(name) {
  return name === 'none' ? [] : loadJson('patches', `${name}.json`);
}

// 依存（OpenSpec の実行・codex の一覧取得・出力・書き換え表）は差し替えられる（テスト用）。
export async function run(argv, deps = {}) {
  const { runner, listModels = listCodexModels, log = console.log, selfRef = currentRef(packageRoot()), cliExpected, patchSets, env = process.env } = deps;
  const flags = parseArgs(argv);
  if (flags.help) {
    log(HELP);
    return 0;
  }
  const dir = path.resolve(flags.dir);

  // 1 前提検査
  await assertRepoRoot(dir);
  const existing = await readConfig(dir);
  const settings = resolveSettings({ flags, existing });
  // Claude が指揮のときは Codex にレビューを任せるため、Codex のモデル名は常に確かめる
  const { warning, models: codexModels } = checkCodexModels(settings.models.codex, await listModels());
  settings.models.codex = codexModels; // 短い名前は正式名に解決済み
  if (warning) log(`注意: ${warning}`);

  // 2 ステージング（空の一時ディレクトリ・隔離した HOME で OpenSpec を実行）
  log(`@fission-ai/openspec@${OPENSPEC_VERSION} を実行します（${settings.agents.join(', ')}）…`);
  const stage = await stageAll({ agents: settings.agents, runner });
  let merged;
  let links;
  try {
    // 3 差分を重ねる / 4 検査（期待回数で見つからなければここで止まる）
    ({ files: merged, links } = await collectFiles(stage.dir));
  } finally {
    await stage.cleanup();
  }
  // Claude を導入しないなら、.claude/skills へのリンクは置かない
  if (!settings.agents.includes('claude')) for (const rel of [...links.keys()]) if (rel.startsWith('.claude/')) links.delete(rel);
  rewriteCli(merged, cliExpected ?? (await loadJson('patches', 'cli-rewrite.json')));
  applyPatches(merged, patchSets ? (patchSets[settings.patchSet] ?? []) : await loadPatchSet(settings.patchSet), { agents: settings.agents, models: settings.models });
  // 子の定義は、委任の文言を差し込むとき（patchSet が none 以外）だけ置く。none のときに置くと、使われない子の設定が混乱のもとになる。
  if (settings.patchSet !== 'none') for (const vendor of settings.agents) addAgents(merged, vendor, settings.models[vendor]);
  if (settings.agents.includes('codex')) addCodexConfig(merged);
  addDelegate(merged, await readFile(path.join(packageRoot(), 'templates', 'delegate.mjs'), 'utf8'));
  addWrapper(merged, await readFile(path.join(packageRoot(), 'templates', 'openspec.mjs'), 'utf8'));
  merged.set(INSTALLER_PATH, Buffer.from(await readFile(path.join(packageRoot(), 'templates', 'install.mjs'), 'utf8'), 'utf8'));
  // フックの差し込み内容を先に計算する（既存の設定が壊れていれば、ここで止まり、何も書かない）
  const hookPlans = await planHooks(dir, settings.agents, { agentGuard: settings.agentGuard });
  if (settings.agentGuard) merged.set(GUARD_PATH, Buffer.from(await readFile(path.join(packageRoot(), 'templates', 'require-openspec-agent.mjs'), 'utf8'), 'utf8'));

  // CLAUDE.md / AGENTS.md はコミット対象で、clone 先には既にある。セッション開始のインストーラ経由の再導入では、
  // 利用者の追記を消さないよう書かない（書くのは利用者が直接実行したときだけ）。
  const viaInstaller = env.OPENSPEC_BOOTSTRAP_INSTALLER === '1';
  const docs = viaInstaller ? [] : docPaths(settings.agentDocs);
  const docText = docs.length > 0 ? await loadTemplate() : '';

  if (flags.dryRun) {
    log(`dry-run: ${merged.size} 個のファイルを配置する予定です。導入先には何も書いていません。`);
    if (docs.length > 0) log(`dry-run: ${docs.join(', ')} を雛形で置き換える予定です。`);
    return 0;
  }

  // 5 配置（.gitignore を先に書いてから配置する）
  const added = await appendExcludes(dir, settings.agents);
  const keptFiles = await placeFiles(dir, merged, links);
  await writeHooks(dir, hookPlans);
  const writtenDocs = await writeAgentDocs(dir, docs, docText);
  const config = buildConfig({ settings, openspecVersion: OPENSPEC_VERSION, existing, source: DEFAULT_SOURCE, ref: selfRef });
  const configText = await writeConfig(dir, config);
  await writeMarker(dir, configText);

  log(`導入しました: ${merged.size - keptFiles.length} 個のファイルと ${links.size} 個のリンクを配置しました。`);
  if (keptFiles.length > 0) log(`既存の利用者の成果物は上書きしませんでした: ${keptFiles.slice(0, 3).join(', ')}${keptFiles.length > 3 ? ' ほか' : ''}`);
  if (added.length > 0) log(`.gitignore に ${added.length} 行を追記しました。`);
  if (writtenDocs.length > 0) log(`${writtenDocs.join(' と ')} を、OpenSpec で開発するための雛形で置き換えました（既存の内容は残していません。git diff で確かめてください）。`);
  // 追跡済みかの確認は、導入物だけが対象（openspec/ は利用者の成果物で、コミットしてよい）
  const tracked = await trackedAmong(dir, [...merged.keys(), ...links.keys()].filter((p) => p !== INSTALLER_PATH && p !== GUARD_PATH && !p.startsWith('openspec/')));
  if (tracked.length > 0) {
    // .gitignore は追跡済みのファイルを外せない。上書きした内容が git の変更として現れる。
    log(`注意: 次のファイルは既に git で追跡されているため、除外されず変更として現れます: ${tracked.join(', ')}`);
    log('      git に載せたくない場合は `git rm --cached -- <パス>` で追跡を外してください。');
  }
  if (settings.agents.includes('codex')) {
    log('Codex の権限設定 .codex/config.toml を書き込みました（通信を許可。既存の内容は置き換えました）。Codex は、プロジェクトを信頼するまで、この設定と子の定義を読み込みません。');
  }
  log(`セッション開始のフックを登録しました: ${hookPlans.map((p) => p.file).join(', ')}（既存のフックは残し、先頭に差し込みました）。`);
  if (!config.bootstrap.ref) log('注意: 本ツールの版（コミット）を特定できず、設定に bootstrap.ref を書けませんでした。他の環境での自動導入には、ref が必要です。');
  if (settings.agents.includes('codex')) log('Codex は、フックの承認（対話画面で許可）も必要です。');
  if (settings.agentGuard) log('子の起動を止めるフックも登録しました（役割別の定義以外の子は拒否されます。例外は settings.json の hooks.allowAgents。入れたくなければ --no-agent-guard）。');
  log('次のファイルはコミット対象です: .gitignore、.openspec-bootstrap/settings.json、.openspec-bootstrap/install.mjs、' + (settings.agentGuard ? '.openspec-bootstrap/require-openspec-agent.mjs、' : '') + hookPlans.map((p) => p.file).join('、') + '、' + writtenDocs.map((p) => `${p}、`).join('') + 'openspec/（config.yaml・specs・changes は成果物）。スキルや子の定義などの導入物は git に載りません。');
  log('起動中のセッションがあれば、新しく開き直すとスキルと子の定義が読み込まれます。');
  return 0;
}

export async function main(argv) {
  try {
    process.exitCode = await run(argv);
  } catch (e) {
    const known = [UsageError, ConfigError, ModelError, StageError, PatchError, PlaceError].some((c) => e instanceof c);
    console.error(known ? `エラー: ${e.message}` : `予期しないエラー: ${e.stack ?? e}`);
    process.exitCode = 1;
  }
}
