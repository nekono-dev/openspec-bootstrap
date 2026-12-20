import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, lstat, mkdir, mkdtemp, readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseArgs, run, UsageError } from '../lib/cli.mjs';

const ALL_CODEX_MODELS = ['gpt-6-luna', 'gpt-6.2-sol'];
const SKILLS = ['openspec-apply-change', 'openspec-verify-change'];
// 偽の OpenSpec の出力に含める、書き換え対象のコマンドの件数（ファイルごと）
const CLI_EXPECTED = { 'openspec-apply-change/SKILL.md': 2, 'openspec-verify-change/SKILL.md': 2 };

async function put(root, rel, text) {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
}

// OpenSpec の代わりに、実物と同じ形（実体は .agents/skills、.claude/skills はリンク）の最小の生成物を作る偽の実行役
async function fakeRunner({ cwd, tools }) {
  for (const skill of SKILLS) {
    await put(cwd, `.agents/skills/${skill}/SKILL.md`, `# ${skill}\n\nRun \`openspec status --change "x"\`.\n\n  openspec list --json\n`);
  }
  await put(cwd, '.agents/skills/.openspec-target', tools.join('\n'));
  await put(cwd, 'openspec/config.yaml', 'schema: spec-driven\n');
  await put(cwd, 'openspec/specs/.gitkeep', '');
  if (tools.includes('claude')) {
    await mkdir(path.join(cwd, '.claude/skills'), { recursive: true });
    for (const skill of SKILLS) await symlink(`../../.agents/skills/${skill}`, path.join(cwd, '.claude/skills', skill));
  }
}

async function newRepo() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'osb-cli-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

const REF = 'a'.repeat(40);
const deps = (runner = fakeRunner, extra = {}) => ({
  runner, listModels: async () => ALL_CODEX_MODELS, log: () => {}, selfRef: REF, cliExpected: CLI_EXPECTED, env: {}, ...extra,
});
const exists = (dir, rel) => access(path.join(dir, rel)).then(() => true, () => false);
const status = (dir) => execFileSync('git', ['status', '--short', '-uall'], { cwd: dir, encoding: 'utf8' }).trim().split('\n').filter(Boolean).sort();

test('導入: 配置・除外・設定が揃い、git status にコミット対象だけが出る', async () => {
  const dir = await newRepo();
  assert.equal(await run(['--dir', dir, '--patch-set', 'b1', '--agent-guard'], deps(fakeRunner, { patchSets: { b1: [] } })), 0);
  assert.ok(await exists(dir, '.claude/agents/openspec-review.md'));
  assert.ok(await exists(dir, '.codex/agents/openspec_review.toml'));
  assert.ok(await exists(dir, '.openspec-bootstrap/delegate.mjs'), '委任の実行ファイルを配置する');
  assert.ok(await exists(dir, '.openspec-bootstrap/openspec.mjs'), 'openspec ラッパーを配置する');
  assert.match(await readFile(path.join(dir, '.codex/config.toml'), 'utf8'), /network_access = true/);
  assert.match(await readFile(path.join(dir, '.gitignore'), 'utf8'), /^\/\.openspec-bootstrap\/\*$/m);
  // 成果物 openspec/ はコミット対象。スキル・リンク・子の定義・ラッパーは出ない
  assert.deepEqual(status(dir), [
    '?? .claude/settings.json',
    '?? .codex/hooks.json',
    '?? .gitignore',
    '?? .openspec-bootstrap/install.mjs',
    '?? .openspec-bootstrap/require-openspec-agent.mjs',
    '?? .openspec-bootstrap/settings.json',
    '?? AGENTS.md',
    '?? CLAUDE.md',
    '?? openspec/config.yaml',
    '?? openspec/specs/.gitkeep',
  ]);
  const config = JSON.parse(await readFile(path.join(dir, '.openspec-bootstrap/settings.json'), 'utf8'));
  assert.deepEqual(config, {
    format: 1,
    openspec: { version: '2.4.1' },
    agents: ['claude', 'codex'],
    patchSet: 'b1',
    agentDocs: ['claude', 'agents'],
    bootstrap: { source: 'github:nekono-dev/openspec-bootstrap', ref: REF },
    hooks: { agentGuard: true },
  });
  assert.ok(await exists(dir, '.openspec-bootstrap/installed.json'), '導入済みの印を書く');
});

test('スキルの実体は .agents/skills、.claude/skills はリンク。リンクも git の除外に効く', async () => {
  const dir = await newRepo();
  await run(['--dir', dir], deps());
  const link = path.join(dir, '.claude/skills/openspec-apply-change');
  assert.ok((await lstat(link)).isSymbolicLink());
  assert.equal(await readlink(link), '../../.agents/skills/openspec-apply-change');
  // リンク越しに同じ文面が読める
  assert.equal(await readFile(path.join(link, 'SKILL.md'), 'utf8'), await readFile(path.join(dir, '.agents/skills/openspec-apply-change/SKILL.md'), 'utf8'));
  const ignored = execFileSync('git', ['check-ignore', '.claude/skills/openspec-apply-change', '.agents/skills/openspec-apply-change/SKILL.md'], { cwd: dir, encoding: 'utf8' });
  assert.match(ignored, /\.claude\/skills\/openspec-apply-change[\s\S]*\.agents\/skills\/openspec-apply-change/);
});

test('スキル内の openspec コマンドは、固定版のラッパー経由に書き換わる', async () => {
  const dir = await newRepo();
  await run(['--dir', dir], deps());
  const text = await readFile(path.join(dir, '.agents/skills/openspec-apply-change/SKILL.md'), 'utf8');
  assert.match(text, /`node \.openspec-bootstrap\/openspec\.mjs status --change "x"`/);
  assert.match(text, /^ {2}node \.openspec-bootstrap\/openspec\.mjs list --json$/m);
});

test('openspec コマンドの書き換え件数がずれたら、何も書かずに止まる', async () => {
  const dir = await newRepo();
  await assert.rejects(run(['--dir', dir], deps(fakeRunner, { cliExpected: { 'openspec-apply-change/SKILL.md': 3 } })), /expected 3 openspec command\(s\) to rewrite but found 2/);
  assert.deepEqual(status(dir), []);
});

test('既存の openspec/config.yaml（利用者の成果物）は上書きしない', async () => {
  const dir = await newRepo();
  await put(dir, 'openspec/config.yaml', 'schema: mine\n');
  await run(['--dir', dir], deps());
  assert.equal(await readFile(path.join(dir, 'openspec/config.yaml'), 'utf8'), 'schema: mine\n');
});

test('--agents claude: Codex 側は作られない。2 回目の実行で設定が引き継がれる', async () => {
  const dir = await newRepo();
  await run(['--dir', dir, '--agents', 'claude', '--patch-set', 'b1'], deps(fakeRunner, { patchSets: { b1: [] } }));
  assert.ok(!(await exists(dir, '.codex')) && (await exists(dir, '.claude/agents/openspec-review.md')));
  await run(['--dir', dir], deps(fakeRunner, { patchSets: { b1: [] } }));
  const config = JSON.parse(await readFile(path.join(dir, '.openspec-bootstrap/settings.json'), 'utf8'));
  assert.deepEqual(config.agents, ['claude']);
});

test('--agents codex: .claude/skills のリンクは作らない', async () => {
  const dir = await newRepo();
  await run(['--dir', dir, '--agents', 'codex'], deps());
  assert.ok(!(await exists(dir, '.claude')));
  assert.ok(await exists(dir, '.agents/skills/openspec-apply-change/SKILL.md'));
});

test('既に追跡されている導入物があれば警告する（openspec/ は対象外）', async () => {
  const dir = await newRepo();
  await put(dir, '.codex/config.toml', '利用者の設定');
  execFileSync('git', ['add', '-f', '.codex/config.toml', ], { cwd: dir });
  const lines = [];
  await run(['--dir', dir], deps(fakeRunner, { log: (l) => lines.push(l) }));
  assert.ok(lines.some((l) => l.includes('already tracked by git') && l.includes('.codex/config.toml')));
  assert.ok(!lines.some((l) => l.includes('already tracked by git') && l.includes('openspec/config.yaml')));
});

test('設定の models 上書きが子の定義に反映される', async () => {
  const dir = await newRepo();
  await put(dir, '.openspec-bootstrap/settings.json', JSON.stringify({ format: 1, models: { claude: { review: { model: 'opus', effort: 'high' } } } }));
  await run(['--dir', dir, '--patch-set', 'b1'], deps(fakeRunner, { patchSets: { b1: [] } }));
  assert.match(await readFile(path.join(dir, '.claude/agents/openspec-review.md'), 'utf8'), /model: opus\neffort: high/);
});

test('差し込みセット: patchSet に応じて、委任の文言が両 vendor の呼び名つきで入る', async () => {
  const dir = await newRepo();
  const patchSets = {
    b1: [{ skill: 'openspec-apply-change', find: '# openspec-apply-change\n', where: 'after', text: '\nDelegate to {implement}. Review: {delegate}\n' }],
  };
  await run(['--dir', dir, '--patch-set', 'b1'], deps(fakeRunner, { patchSets }));
  const text = await readFile(path.join(dir, '.agents/skills/openspec-apply-change/SKILL.md'), 'utf8');
  assert.match(text, /`openspec-implement` \(Claude Code\) \/ `openspec_implement` \(Codex\)/);
  assert.match(text, /if you are Claude Code: `node \.openspec-bootstrap\/delegate\.mjs --to codex --model gpt-6\.2-sol/);
  assert.match(text, /if you are Codex: `node \.openspec-bootstrap\/delegate\.mjs --to claude --model sonnet/);
  assert.equal(JSON.parse(await readFile(path.join(dir, '.openspec-bootstrap/settings.json'), 'utf8')).patchSet, 'b1');
});

test('patchSet が none のときは、子の定義（Claude / Codex）を置かない', async () => {
  const dir = await newRepo();
  await run(['--dir', dir], deps());
  assert.ok(!(await exists(dir, '.claude/agents')), 'Claude の子の定義は置かない');
  assert.ok(!(await exists(dir, '.codex/agents')), 'Codex の子の定義は置かない');
  assert.ok(await exists(dir, '.agents/skills/openspec-apply-change/SKILL.md'), 'スキルは置く');
});

test('子の起動を止めるフックの既定: patchSet が none なら入れず、差し込むときだけ入れる', async () => {
  const none = await newRepo();
  await run(['--dir', none], deps());
  assert.ok(!(await exists(none, '.openspec-bootstrap/require-openspec-agent.mjs')));
  assert.equal(JSON.parse(await readFile(path.join(none, '.claude/settings.json'), 'utf8')).hooks.PreToolUse, undefined);
  const b1 = await newRepo();
  await run(['--dir', b1, '--patch-set', 'b1'], deps(fakeRunner, { patchSets: { b1: [] } }));
  assert.ok(await exists(b1, '.openspec-bootstrap/require-openspec-agent.mjs'));
});

test('不正な patchSet は ConfigError', async () => {
  const dir = await newRepo();
  await assert.rejects(run(['--dir', dir, '--patch-set', 'zzz'], deps()), /patchSet/);
});

test('失敗時は導入先に何も書かない（生成物が欠けている場合）', async () => {
  const dir = await newRepo();
  const broken = async (args) => {
    await fakeRunner(args);
    await put(args.cwd, '.agents/skills/openspec-apply-change/SKILL.md', '# 空\n');
  };
  await assert.rejects(run(['--dir', dir], deps(broken)), /expected 2 openspec command\(s\) to rewrite but found 0/);
  assert.deepEqual(status(dir), []);
});

test('Codex のモデルが実在しなければ、OpenSpec を実行する前に止まる', async () => {
  const dir = await newRepo();
  let called = false;
  const d = { ...deps(async () => { called = true; }), listModels: async () => ['other'] };
  await assert.rejects(run(['--dir', dir], d), /Cannot resolve Codex model names/);
  assert.equal(called, false);
});

test('--dry-run: 何も書かない', async () => {
  const dir = await newRepo();
  await run(['--dir', dir, '--dry-run'], deps());
  assert.deepEqual(status(dir), []);
});

test('git リポジトリでない・ルートでない場所では UsageError', async () => {
  const plain = await mkdtemp(path.join(os.tmpdir(), 'osb-plain-'));
  await assert.rejects(run(['--dir', plain], deps()), UsageError);
  const repo = await newRepo();
  await mkdir(path.join(repo, 'sub'));
  await assert.rejects(run(['--dir', path.join(repo, 'sub')], deps()), /git repository root/);
});

test('parseArgs: 未知のオプションと値の欠落', () => {
  assert.throws(() => parseArgs(['--nope']), UsageError);
  assert.throws(() => parseArgs(['--patch-set']), UsageError);
  assert.deepEqual(parseArgs(['--agents', 'claude, codex']).agents, ['claude', 'codex']);
});

test('フック: 既存のフックを残し、SessionStart の先頭へ 1 件だけ入れる。再実行しても増えない', async () => {
  const dir = await newRepo();
  const mine = { hooks: [{ type: 'command', command: 'echo mine' }] };
  await put(dir, '.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, hooks: { SessionStart: [mine], PreToolUse: [{ matcher: 'Bash', hooks: [] }] } }));
  await run(['--dir', dir, '--agent-guard'], deps());
  await run(['--dir', dir], deps());
  const claude = JSON.parse(await readFile(path.join(dir, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(claude.permissions, { allow: ['Bash(ls)'] });
  assert.equal(claude.hooks.PreToolUse.length, 2); // 利用者の 1 件 + 子の起動を止めるフック
  assert.equal(claude.hooks.PreToolUse[0].matcher, 'Agent|Task');
  assert.equal(claude.hooks.PreToolUse[1].matcher, 'Bash');
  assert.equal(claude.hooks.SessionStart.length, 2);
  assert.match(claude.hooks.SessionStart[0].hooks[0].command, /\.openspec-bootstrap\/install\.mjs" session-start --tool claude/);
  assert.deepEqual(claude.hooks.SessionStart[1], mine);
  const codex = JSON.parse(await readFile(path.join(dir, '.codex/hooks.json'), 'utf8'));
  assert.equal(codex.hooks.SessionStart.length, 1);
});

test('フック: 既存の設定が壊れていれば、何も書かずに止まる', async () => {
  const dir = await newRepo();
  await put(dir, '.claude/settings.json', '{ 壊れた');
  await assert.rejects(run(['--dir', dir], deps()), /is not valid JSON/);
  assert.ok(!(await exists(dir, '.openspec-bootstrap/delegate.mjs')));
  assert.equal(await readFile(path.join(dir, '.claude/settings.json'), 'utf8'), '{ 壊れた');
});

test('--no-agent-guard: 子の起動を止めるフックとスクリプトを入れない。選択は設定に残り、再導入でも引き継がれる', async () => {
  const dir = await newRepo();
  await run(['--dir', dir, '--no-agent-guard'], deps());
  assert.ok(!(await exists(dir, '.openspec-bootstrap/require-openspec-agent.mjs')));
  const claude = JSON.parse(await readFile(path.join(dir, '.claude/settings.json'), 'utf8'));
  assert.equal(claude.hooks.PreToolUse, undefined);
  assert.ok(claude.hooks.SessionStart); // インストーラのフックは入る
  await run(['--dir', dir], deps());
  assert.equal(JSON.parse(await readFile(path.join(dir, '.openspec-bootstrap/settings.json'), 'utf8')).hooks.agentGuard, false);
  assert.ok(!(await exists(dir, '.openspec-bootstrap/require-openspec-agent.mjs')));
  await run(['--dir', dir, '--agent-guard'], deps());
  assert.ok(await exists(dir, '.openspec-bootstrap/require-openspec-agent.mjs'));
});

test('--no-agent-guard にしても、以前に入れたものは取り除かない', async () => {
  const dir = await newRepo();
  await run(['--dir', dir, '--agent-guard'], deps());
  await run(['--dir', dir, '--no-agent-guard'], deps());
  assert.ok(await exists(dir, '.openspec-bootstrap/require-openspec-agent.mjs'));
  assert.ok(JSON.parse(await readFile(path.join(dir, '.claude/settings.json'), 'utf8')).hooks.PreToolUse);
});

// CLAUDE.md / AGENTS.md の雛形
const TEMPLATE = new URL('../templates/agent-docs.md', import.meta.url);

test('agentDocs: 既定で CLAUDE.md と AGENTS.md を雛形で丸ごと置き換える', async () => {
  const dir = await newRepo();
  await put(dir, 'CLAUDE.md', '# 既存の指示\n');
  await put(dir, 'AGENTS.md', '# 既存の指示\n');
  await run(['--dir', dir], deps());
  const template = await readFile(TEMPLATE, 'utf8');
  assert.match(template, /openspec-propose/);
  assert.equal(await readFile(path.join(dir, 'CLAUDE.md'), 'utf8'), template);
  assert.equal(await readFile(path.join(dir, 'AGENTS.md'), 'utf8'), template);
});

test('agentDocs: 既定は導入する対象に合わせる（claude だけなら CLAUDE.md だけ）', async () => {
  const dir = await newRepo();
  await run(['--dir', dir, '--agents', 'claude'], deps());
  assert.ok(await exists(dir, 'CLAUDE.md'));
  assert.ok(!(await exists(dir, 'AGENTS.md')));
  const dir2 = await newRepo();
  await run(['--dir', dir2, '--agents', 'codex'], deps());
  assert.ok(!(await exists(dir2, 'CLAUDE.md')));
  assert.ok(await exists(dir2, 'AGENTS.md'));
});

test('--agent-docs claude: CLAUDE.md だけを置き換える', async () => {
  const dir = await newRepo();
  await put(dir, 'AGENTS.md', 'keep\n');
  await run(['--dir', dir, '--agent-docs', 'claude'], deps());
  assert.ok(await exists(dir, 'CLAUDE.md'));
  assert.equal(await readFile(path.join(dir, 'AGENTS.md'), 'utf8'), 'keep\n');
});

test('--no-agent-docs: 触らない。選択は設定に残り、再導入でも引き継がれる', async () => {
  const dir = await newRepo();
  await put(dir, 'CLAUDE.md', 'keep\n');
  await run(['--dir', dir, '--no-agent-docs'], deps());
  assert.equal(await readFile(path.join(dir, 'CLAUDE.md'), 'utf8'), 'keep\n');
  assert.ok(!(await exists(dir, 'AGENTS.md')));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, '.openspec-bootstrap/settings.json'), 'utf8')).agentDocs, []);
  await run(['--dir', dir], deps());
  assert.equal(await readFile(path.join(dir, 'CLAUDE.md'), 'utf8'), 'keep\n');
  await run(['--dir', dir, '--agent-docs', 'claude,agents'], deps());
  assert.notEqual(await readFile(path.join(dir, 'CLAUDE.md'), 'utf8'), 'keep\n');
});

test('agentDocs: セッション開始のインストーラ経由（OPENSPEC_BOOTSTRAP_INSTALLER=1）では書かない', async () => {
  const dir = await newRepo();
  await put(dir, 'CLAUDE.md', 'keep\n');
  await run(['--dir', dir], deps(fakeRunner, { env: { OPENSPEC_BOOTSTRAP_INSTALLER: '1' } }));
  assert.equal(await readFile(path.join(dir, 'CLAUDE.md'), 'utf8'), 'keep\n');
  assert.ok(!(await exists(dir, 'AGENTS.md')));
});

test('agentDocs: --dry-run では書かない。不正な値は ConfigError', async () => {
  const dir = await newRepo();
  await run(['--dir', dir, '--dry-run'], deps());
  assert.ok(!(await exists(dir, 'CLAUDE.md')));
  await assert.rejects(run(['--dir', dir, '--agent-docs', 'gemini'], deps()), /agentDocs/);
});
