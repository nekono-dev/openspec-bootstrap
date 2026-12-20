import assert from 'node:assert/strict';
import test from 'node:test';
import { WORK_RULE, addAgents, addCodexConfig, applyPatches, PatchError, renderClaudeAgent, renderCodexAgent, rewriteCli, WRAPPER_COMMAND } from '../lib/overlay.mjs';
import { DEFAULT_MODELS, ROLE_NAMES } from '../lib/roles.mjs';

const BOTH = { agents: ['claude', 'codex'] };
const file = (skill) => `.agents/skills/${skill}/SKILL.md`;
const files = (obj) => new Map(Object.entries(obj).map(([k, v]) => [k, Buffer.from(v)]));

test('差し込み: after / before / replace の位置と、両 vendor の呼び名・委任コマンドの併記', () => {
  const f = files({ [file('s')]: 'AAA\nBBB\nCCC\n' });
  applyPatches(f, [
    { skill: 's', find: 'AAA\n', where: 'after', text: '[after {implement}]\n' },
    { skill: 's', find: 'BBB\n', where: 'before', text: '[before {review}]\n' },
    { skill: 's', find: 'CCC\n', where: 'replace', text: '[{delegate}]\n' },
  ], BOTH);
  const text = f.get(file('s')).toString();
  assert.match(text, /AAA\n\[after `openspec-implement` \(Claude Code\) \/ `openspec_implement` \(Codex\)\]\n\[before `openspec-review` \(Claude Code\) \/ `openspec_review` \(Codex\)\]\nBBB\n/);
  // Claude が指揮なら Codex の review のモデルへ、Codex が指揮なら Claude の review のモデルへ
  assert.match(text, /if you are Claude Code: `node \.openspec-bootstrap\/delegate\.mjs --to codex --model gpt-6\.2-sol --effort medium --instructions <file>`; /);
  assert.match(text, /if you are Codex: `node \.openspec-bootstrap\/delegate\.mjs --to claude --model sonnet --effort medium --instructions <file>`\]/);
  assert.doesNotMatch(text, /\{(implement|review|delegate)\}/);
});

test('差し込み: 導入する vendor だけの呼び名になる', () => {
  const f = files({ [file('s')]: 'AAA\n' });
  applyPatches(f, [{ skill: 's', find: 'AAA', where: 'after', text: ' {author}' }], { agents: ['claude'] });
  assert.equal(f.get(file('s')).toString(), 'AAA `openspec-author` (Claude Code)\n');
});

test('差し込み: 設定で上書きしたモデルが委任コマンドに入る', () => {
  const models = structuredClone(DEFAULT_MODELS);
  models.codex.review = { model: 'gpt-6.2-astra', effort: 'high' };
  const f = files({ [file('s')]: 'AAA' });
  applyPatches(f, [{ skill: 's', find: 'AAA', where: 'after', text: '{delegate}' }], { ...BOTH, models });
  assert.match(f.get(file('s')).toString(), /--to codex --model gpt-6\.2-astra --effort high/);
});

test('目印が見つからない・対象ファイルが無い・2 回見つかる場合は PatchError', () => {
  const patch = [{ skill: 's', find: 'AAA', where: 'after', text: 'x' }];
  assert.throws(() => applyPatches(files({ [file('s')]: '何もない' }), patch, BOTH), /found it 0 time/);
  assert.throws(() => applyPatches(files({ [file('s')]: 'AAA AAA' }), patch, BOTH), /found it 2 time/);
  assert.throws(() => applyPatches(files({}), patch, BOTH), PatchError);
  assert.doesNotThrow(() => applyPatches(files({ [file('s')]: 'AAA AAA' }), [{ ...patch[0], expect: 2 }], BOTH));
  assert.throws(() => applyPatches(files({ [file('s')]: 'AAA' }), [{ ...patch[0], where: 'x' }], BOTH), /Unknown where/);
});

test('rewriteCli: コードの openspec だけがラッパーに変わり、引用・パス・大文字は変わらない', () => {
  const src = [
    'Run `openspec status --change "a"` first.',
    '```bash',
    'openspec instructions apply --change "a" --json',
    '  openspec list --json',
    '```',
    'PowerShell: if (Get-Command x) { openspec --version }',
    'When the user says "openspec sync" or names OpenSpec, see openspec/config.yaml and `openspec-propose`.',
  ].join('\n');
  const f = files({ [file('openspec-x')]: src });
  rewriteCli(f, { 'openspec-x/SKILL.md': 4 });
  const out = f.get(file('openspec-x')).toString();
  assert.match(out, new RegExp(`\`${WRAPPER_COMMAND} status --change "a"\``));
  assert.match(out, new RegExp(`^${WRAPPER_COMMAND} instructions apply`, 'm'));
  assert.match(out, new RegExp(`^  ${WRAPPER_COMMAND} list --json`, 'm'));
  assert.match(out, new RegExp(`\\{ ${WRAPPER_COMMAND} --version \\}`));
  assert.match(out, /"openspec sync"/);
  assert.match(out, /openspec\/config\.yaml and `openspec-propose`/);
});

test('rewriteCli: 件数のずれ・期待のファイルが無い場合は PatchError（版が変わったときに黙って漏れない）', () => {
  const f = () => files({ [file('openspec-x')]: 'Run `openspec status`.' });
  assert.throws(() => rewriteCli(f(), { 'openspec-x/SKILL.md': 2 }), /expected 2 openspec command\(s\) to rewrite but found 1/);
  assert.throws(() => rewriteCli(f(), {}), /expected 0 openspec command\(s\) to rewrite but found 1/);
  assert.throws(() => rewriteCli(f(), { 'openspec-x/SKILL.md': 1, 'openspec-y/SKILL.md': 1 }), /openspec-y\/SKILL\.md is missing from the OpenSpec output/);
  assert.doesNotThrow(() => rewriteCli(f(), { 'openspec-x/SKILL.md': 1 }));
});

test('子の定義: Claude は frontmatter にモデルと思考量、道具の制限が入る', () => {
  const md = renderClaudeAgent('review', DEFAULT_MODELS.claude.review);
  assert.match(md, /^---\nname: openspec-review\n/);
  assert.match(md, /\nmodel: sonnet\neffort: medium\ntools: Read, Grep, Glob, Bash\n---\n/);
  const impl = renderClaudeAgent('implement', DEFAULT_MODELS.claude.implement);
  assert.doesNotMatch(impl, /\ntools:/); // 制限なし
});

test('子の定義: Codex は name・model・model_reasoning_effort を持つ TOML', () => {
  const toml = renderCodexAgent('review', DEFAULT_MODELS.codex.review);
  assert.match(toml, /^name = "openspec_review"\n/);
  assert.match(toml, /\nmodel = "gpt-6\.2-sol"\nmodel_reasoning_effort = "medium"\n/);
  assert.match(toml, /developer_instructions = """\n[\s\S]+\n"""\n$/);
});

test('addAgents: 5 役割ぶんの定義が追加される', () => {
  const f = new Map();
  addAgents(f, 'claude', DEFAULT_MODELS.claude);
  addAgents(f, 'codex', DEFAULT_MODELS.codex);
  for (const role of ROLE_NAMES) {
    assert.ok(f.has(`.claude/agents/openspec-${role}.md`));
    assert.ok(f.has(`.codex/agents/openspec_${role}.toml`));
  }
});

test('Codex の権限設定: 通信は許し、書き込みは作業ツリーに限る', () => {
  const f = new Map();
  addCodexConfig(f);
  const text = f.get('.codex/config.toml').toString();
  assert.match(text, /^sandbox_mode = "workspace-write"$/m);
  assert.match(text, /^\[sandbox_workspace_write\]\nnetwork_access = true$/m);
  assert.doesNotMatch(text, /danger-full-access|writable_roots/);
});

test('すべての子の定義に、作業場所の決まりが入る', () => {
  for (const role of ROLE_NAMES) {
    assert.ok(renderClaudeAgent(role, DEFAULT_MODELS.claude[role]).includes(WORK_RULE));
    assert.ok(renderCodexAgent(role, DEFAULT_MODELS.codex[role]).includes(WORK_RULE));
  }
});

test('実物の期待件数表 patches/cli-rewrite.json は、全ファイルが openspec/ または openspec-*/ 配下', async () => {
  const { readFile } = await import('node:fs/promises');
  const table = JSON.parse(await readFile(new URL('../patches/cli-rewrite.json', import.meta.url), 'utf8'));
  assert.ok(Object.keys(table).length > 0);
  for (const [rel, n] of Object.entries(table)) {
    assert.match(rel, /^openspec(-[a-z-]+)?\/.+\.md$/);
    assert.ok(Number.isInteger(n) && n > 0);
  }
});
