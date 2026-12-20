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

const HELP = `openspec-bootstrap — installs OpenSpec with git-ignored artifacts and per-role subagent models

Usage (run at the root of the target git repository):
  npx openspec-bootstrap [--agents claude,codex] [--patch-set none|b1|b2|b3] [--agent-docs claude,agents | --no-agent-docs] [--dry-run]

Options:
  --agents <list>   Targets to install (claude / codex, comma-separated). Default: the settings file value, else both
  --patch-set <name> Delegation wording patch set (${PATCH_SETS.join(' / ')}). Default: the settings file value, else none
  --dir <path>      Target directory (default: current directory; must be a git repository root)
  --agent-guard     Install the hook that blocks non-role subagents (default: only when patch-set is not none; saved as hooks.agentGuard)
  --no-agent-guard  Do not install that hook (a previously installed one is not removed)
  --agent-docs <list> Replace CLAUDE.md / AGENTS.md entirely with the OpenSpec development template (claude / agents, comma-separated).
                    Default: the settings file value, else follows the targets (claude → CLAUDE.md, codex → AGENTS.md). Existing content is not backed up
  --no-agent-docs   Leave CLAUDE.md / AGENTS.md alone (saved as agentDocs)
  --dry-run         Stage and check only; write nothing to the target
  -h, --help        Show this help

Uses the pinned OpenSpec ${OPENSPEC_VERSION} (all expanded workflows are installed). Settings are saved in .openspec-bootstrap/settings.json in the target.
A session-start hook and a re-installer (.openspec-bootstrap/install.mjs) are also placed in the target.`;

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
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${name} requires a value.`);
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
    else throw new UsageError(`Unknown option: ${arg}\n\n${HELP}`);
  }
  return flags;
}

// 導入先が git リポジトリのルートかを確かめる（.gitignore の行はルート基準の書き方のため）。
async function assertRepoRoot(dir) {
  const top = await new Promise((resolve, reject) => {
    execFile('git', ['rev-parse', '--show-toplevel'], { cwd: dir }, (err, stdout) => {
      if (err) reject(new UsageError(`${dir} is not a git repository.`));
      else resolve(stdout.trim());
    });
  });
  if ((await realpath(top)) !== (await realpath(dir))) {
    throw new UsageError(`Run this at the git repository root (${top}).`);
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
  if (warning) log(`warning: ${warning}`);

  // 2 ステージング（空の一時ディレクトリ・隔離した HOME で OpenSpec を実行）
  log(`Running @fission-ai/openspec@${OPENSPEC_VERSION} (${settings.agents.join(', ')})…`);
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
    log(`dry-run: would place ${merged.size} files. Nothing was written to the target.`);
    if (docs.length > 0) log(`dry-run: would replace ${docs.join(', ')} with the template.`);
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

  log(`Installed: placed ${merged.size - keptFiles.length} files and ${links.size} links.`);
  if (keptFiles.length > 0) log(`Existing user artifacts were not overwritten: ${keptFiles.slice(0, 3).join(', ')}${keptFiles.length > 3 ? ' and more' : ''}`);
  if (added.length > 0) log(`Appended ${added.length} lines to .gitignore.`);
  if (writtenDocs.length > 0) log(`Replaced ${writtenDocs.join(' and ')} with the OpenSpec development template (previous content was not kept; check git diff).`);
  // 追跡済みかの確認は、導入物だけが対象（openspec/ は利用者の成果物で、コミットしてよい）
  const tracked = await trackedAmong(dir, [...merged.keys(), ...links.keys()].filter((p) => p !== INSTALLER_PATH && p !== GUARD_PATH && !p.startsWith('openspec/')));
  if (tracked.length > 0) {
    // .gitignore は追跡済みのファイルを外せない。上書きした内容が git の変更として現れる。
    log(`warning: these files are already tracked by git, so they are not ignored and show up as changes: ${tracked.join(', ')}`);
    log('         To keep them out of git, untrack them with `git rm --cached -- <path>`.');
  }
  if (settings.agents.includes('codex')) {
    log('Wrote the Codex permission settings .codex/config.toml (network allowed; existing content was replaced). Codex does not load these settings or the subagent definitions until the project is trusted.');
  }
  log(`Registered the session-start hook: ${hookPlans.map((p) => p.file).join(', ')} (existing hooks were kept; ours was inserted first).`);
  if (!config.bootstrap.ref) log('warning: could not determine this tool\'s version (commit), so bootstrap.ref was not written to the settings. Auto-install in other environments needs it.');
  if (settings.agents.includes('codex')) log('Codex also requires you to approve the hook (allow it in the interactive screen).');
  if (settings.agentGuard) log('Also registered the hook that blocks subagents other than the role definitions (exceptions: hooks.allowAgents in settings.json; use --no-agent-guard to skip).');
  log('Files to commit: .gitignore, .openspec-bootstrap/settings.json, .openspec-bootstrap/install.mjs, ' + (settings.agentGuard ? '.openspec-bootstrap/require-openspec-agent.mjs, ' : '') + hookPlans.map((p) => p.file).join(', ') + ', ' + writtenDocs.map((p) => `${p}, `).join('') + 'openspec/ (config.yaml, specs and changes are deliverables). Installed artifacts such as skills and subagent definitions stay out of git.');
  log('If a session is already running, reopen it to load the skills and subagent definitions.');
  return 0;
}

export async function main(argv) {
  try {
    process.exitCode = await run(argv);
  } catch (e) {
    const known = [UsageError, ConfigError, ModelError, StageError, PatchError, PlaceError].some((c) => e instanceof c);
    console.error(known ? `error: ${e.message}` : `unexpected error: ${e.stack ?? e}`);
    process.exitCode = 1;
  }
}
